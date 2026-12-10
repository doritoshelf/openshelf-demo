// The simulated OpenShelf, running in the browser. A port of server.py's MockCabinet, used by the static build
// (`npm run build:static`), which has no Python server behind it: each visitor gets their own cabinet.
// It answers the same paths, statuses and shapes as server.py's /mock routes; keep the two in step.

type Side = "front_module" | "back_module";
type Dims3 = [number, number, number]; // width, length, height (mm)
type LocRec = { side: Side; shelf_idx: number; cell_idx: number };
type ItemRec = {
  barcode: string; upca: string; name: string;
  dimensions: { width: number; length: number; height: number };
  weight: number | null; locations: LocRec[]; created_at: string;
};
type CmdRec = {
  id: string; command_id: string; request_id: unknown; message: string; command: string;
  status: string; phase: string; stage: string;
  item: { barcode: string; name: string } | null; location: LocRec | null;
  result: Record<string, unknown> | null; error: null;
  created_at: string; updated_at: string; progress: number;
};

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

// (shelf_idx, cell width, length, height in mm, number of cells). Shelf 0 is the bottom one.
const LAYOUT: Record<Side, [number, number, number, number, number][]> = {
  front_module: [[0, 145, 145, 235, 3], [1, 115, 145, 185, 4], [2, 85, 145, 185, 6],
                 [3, 85, 145, 135, 6], [4, 85, 145, 85, 6], [5, 85, 145, 85, 6]],
  back_module: [[0, 145, 145, 235, 3], [1, 85, 145, 185, 6], [2, 85, 145, 135, 6],
                [3, 85, 145, 85, 6], [4, 85, 145, 85, 6], [5, 85, 145, 85, 6]],
};
// Cells out of use on the real cabinet (light-curtain trips / boxes stuck), mirrored here.
const DISABLED = ["front_module/5/4", "back_module/0/0"];
const BOX: Record<string, Dims3> = { plate: [85, 145, 85], deep: [85, 145, 135], tips: [85, 145, 185], bottle: [90, 90, 160] };
const SEED: [string, string, [Side, number, number] | null, number][] = [
  ["opentrons_flex_96_tiprack_1000ul 1", "tips", ["front_module", 2, 0], 412],
  ["opentrons_flex_96_tiprack_1000ul 2", "tips", ["front_module", 2, 1], 409],
  ["opentrons_flex_96_filtertiprack_200ul 1", "tips", ["front_module", 2, 2], 377],
  ["opentrons_flex_96_tiprack_50ul 1", "tips", ["back_module", 1, 3], 361],
  ["vwr_96_wellplate_2000ul 1", "deep", ["front_module", 3, 0], 118],
  ["thermoscientificnunc_96_wellplate_2000ul 1", "deep", ["back_module", 2, 1], 121],
  ["biorad_96_wellplate_200ul_pcr 1", "plate", ["front_module", 4, 0], 38],
  ["biorad_96_wellplate_200ul_pcr 2", "plate", ["front_module", 4, 1], 38],
  ["biorad_96_wellplate_200ul_pcr 3", "plate", ["front_module", 5, 0], 38],
  ["corning_96_wellplate_360ul_flat 1", "plate", ["back_module", 3, 2], 54],
  ["nest_12_reservoir_22ml 1", "plate", ["back_module", 4, 1], 66],
  ["pcr_plate_spare", "plate", null, 38],
  // so every shelf is stocked
  ["vwr_96_wellplate_2000ul 2", "deep", ["front_module", 0, 0], 118],
  ["buffer_bottle_1", "bottle", ["front_module", 0, 2], 640],
  ["opentrons_flex_96_tiprack_200ul 1", "tips", ["front_module", 1, 1], 372],
  ["opentrons_flex_96_filtertiprack_1000ul 1", "tips", ["back_module", 0, 1], 418],
  ["biorad_96_wellplate_200ul_pcr 4", "plate", ["back_module", 5, 3], 38],
];
const MAX_ITEMS = 1000;

/** A valid 12-digit UPC-A (11 digits + check digit), the same codes server.py seeds. */
function upca(seed: number): string {
  const body = String((seed * 7919 + 40000000000) % 100000000000).padStart(11, "0");
  let odd = 0, even = 0;
  for (let i = 0; i < 11; i++) (i % 2 === 0 ? (odd += +body[i]) : (even += +body[i]));
  return body + String((10 - ((odd * 3 + even) % 10)) % 10);
}

function nowIso(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const key = (side: unknown, shelf: unknown, cell: unknown) => `${side}/${shelf}/${cell}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lexLess = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};

class MockCabinet {
  speed = 1;
  items = new Map<string, ItemRec>();
  io: string | null = null; // barcode of what sits in the input box
  ioUnknownGrams = 0; // something placed that has no record yet
  commands = new Map<string, CmdRec>();
  current: string | null = null;
  ids = 1;
  epoch = 0; // bumped on reset, so commands still running from before stop
  layout: Record<Side, [number, [number, Dims3][]][]> = { front_module: [], back_module: [] };
  disabled = new Set<string>();
  source = "built-in";

  constructor() {
    this.reset();
  }

  // ---- state ---------------------------------------------------------------------------------
  reset() {
    this.epoch++;
    this.items = new Map();
    this.io = null;
    this.ioUnknownGrams = 0;
    this.commands = new Map();
    this.current = null;
    this.ids = 1;
    for (const side of Object.keys(LAYOUT) as Side[]) {
      this.layout[side] = LAYOUT[side].map(([shelf, w, l, h, n]) => [shelf, Array.from({ length: n }, (_, c) => [c, [w, l, h] as Dims3])]);
    }
    this.disabled = new Set(DISABLED);
    SEED.forEach(([name, box, loc, grams], i) => {
      const [w, l, h] = BOX[box];
      const code = upca(i + 1);
      this.items.set(code, {
        barcode: code, upca: code, name, dimensions: { width: w, length: l, height: h }, weight: grams,
        locations: loc ? [{ side: loc[0], shelf_idx: loc[1], cell_idx: loc[2] }] : [], created_at: nowIso(),
      });
    });
  }

  *cells(): Generator<[Side, number, number, Dims3]> {
    for (const side of Object.keys(this.layout) as Side[]) {
      for (const [shelf, cells] of this.layout[side]) for (const [c, dims] of cells) yield [side, shelf, c, dims];
    }
  }

  occupant(side: unknown, shelf: unknown, cell: unknown): ItemRec | null {
    for (const it of this.items.values()) {
      for (const l of it.locations) if (l.side === side && l.shelf_idx === shelf && l.cell_idx === cell) return it;
    }
    return null;
  }

  cellDims(side: unknown, shelf: unknown, cell: unknown): Dims3 | null {
    for (const [s, sh, c, dims] of this.cells()) if (s === side && sh === shelf && c === cell) return dims;
    return null;
  }

  grid() {
    const out: Record<string, unknown[]> = {};
    for (const side of Object.keys(this.layout) as Side[]) {
      out[side] = this.layout[side].map(([shelf, cells]) => ({
        shelf_idx: shelf,
        cells: cells.map(([c, [w, l, h]]) => {
          const occ = this.occupant(side, shelf, c);
          const status = this.disabled.has(key(side, shelf, c)) ? "disabled" : occ ? "occupied" : "available";
          return { cell_idx: c, status, dimensions: { width: w, length: l, height: h }, item_barcode: occ ? occ.barcode : null };
        }),
      }));
    }
    return out;
  }

  listItems() {
    return [...this.items.values()].map(clone);
  }

  scale() {
    let g = this.ioUnknownGrams;
    if (this.io && this.items.has(this.io)) g = Number(this.items.get(this.io)!.weight || 75);
    const jitter = g ? Math.random() * 0.8 - 0.4 : Math.random() * 0.4 - 0.2;
    return { weight_grams: Math.round((g + jitter) * 10) / 10, status: { stable: true, zero: g === 0 }, occupied: g > 5 };
  }

  // ---- records -------------------------------------------------------------------------------
  createItem(body: any): ItemRec {
    const code = String(body?.barcode || body?.upca || "").trim();
    const name = String(body?.name || "").trim();
    if (!/^\d{6,14}$/.test(code)) throw new HttpError(422, "invalid_barcode", "barcode must be 6-14 digits");
    if (!name) throw new HttpError(422, "invalid_name", "name is required");
    const d = body?.dimensions || {};
    const raw = [d.width, d.length, d.height];
    const dims = { width: Number(raw[0]), length: Number(raw[1]), height: Number(raw[2]) };
    if (!raw.every((v) => v !== null && v !== undefined && v !== "" && isFinite(Number(v)))) {
      throw new HttpError(422, "invalid_dimensions", "dimensions {width, length, height} in mm are required");
    }
    if (this.items.has(code)) throw new HttpError(409, "item_exists", `an item with barcode ${code} exists`);
    if (this.items.size >= MAX_ITEMS) throw new HttpError(409, "too_many_items", "the simulator is full of records: press Reset");
    const it: ItemRec = { barcode: code, upca: code, name, dimensions: dims, weight: Number(body?.weight || 0) || null, locations: [], created_at: nowIso() };
    this.items.set(code, it);
    return clone(it);
  }

  updateItem(code: string, body: any) {
    const it = this.items.get(code);
    if (!it) throw new HttpError(404, "item_not_found", `no item with barcode ${code}`);
    if (body && "name" in body) {
      const name = String(body.name || "").trim();
      if (!name) throw new HttpError(422, "invalid_name", "name can't be empty");
      it.name = name;
    }
    return clone(it);
  }

  deleteItem(code: string) {
    const it = this.items.get(code);
    if (!it) throw new HttpError(404, "item_not_found", `no item with barcode ${code}`);
    if (it.locations.length) throw new HttpError(409, "item_stored", "the item is stored: retrieve it first");
    if (this.io === code) throw new HttpError(409, "item_in_io_box", "the item is in the input box");
    this.items.delete(code);
  }

  // ---- the person at the input box -----------------------------------------------------------
  ioPlace(body: any) {
    if (this.io || this.ioUnknownGrams) throw new HttpError(409, "io_box_occupied", "something is already in the input box");
    const code = String(body?.barcode || "");
    if (code && this.items.has(code)) this.io = code;
    else this.ioUnknownGrams = Number(body?.weight || 50);
  }

  ioClear() {
    this.io = null;
    this.ioUnknownGrams = 0;
  }

  // ---- robot commands ------------------------------------------------------------------------
  fits(dims: ItemRec["dimensions"], cd: Dims3) {
    return dims.width <= cd[0] + 0.01 && dims.length <= cd[1] + 0.01 && dims.height <= cd[2] + 0.01;
  }

  pickCell(dims: ItemRec["dimensions"]): LocRec | null {
    let best: { k: number[]; loc: LocRec } | null = null;
    for (const [side, shelf, c, cd] of this.cells()) {
      if (this.disabled.has(key(side, shelf, c)) || this.occupant(side, shelf, c) || !this.fits(dims, cd)) continue;
      // smallest cell first, then front before back, then lowest shelf, then lowest cell (Python's tuple order)
      const k = [cd[0] * cd[1] * cd[2], side === "front_module" ? 0 : 1, shelf, c];
      if (!best || lexLess(k, best.k)) best = { k, loc: { side, shelf_idx: shelf, cell_idx: c } };
    }
    return best ? best.loc : null;
  }

  find(item: any): ItemRec | null {
    const code = String(item?.barcode || item?.upca || "");
    if (code) return this.items.get(code) ?? null;
    const name = String(item?.name || "").toLowerCase();
    const m = [...this.items.values()].filter((i) => i.name.toLowerCase() === name);
    return m.length === 1 ? m[0] : null;
  }

  command(body: any) {
    const cmd = body?.command;
    if (!["store_item", "retrieve_item", "home"].includes(cmd)) throw new HttpError(422, "unknown_command", `unknown command '${cmd}'`);
    if (this.current && ["queued", "running", "awaiting_ack"].includes(this.commands.get(this.current)!.status)) {
      throw new HttpError(409, "robot_busy", "the robot is running another command");
    }
    let item: ItemRec | null = null;
    let loc: any = body?.location || null;
    if (cmd === "store_item") {
      item = this.find(body?.item);
      const itIn = body?.item || {};
      if (item === null && itIn.barcode && itIn.name && itIn.dimensions) {
        this.createItem(itIn); // enrolment inside the store command, as the real API allows
        item = this.find(itIn);
      }
      if (item === null) throw new HttpError(404, "item_not_found", "no item record: create it first (POST /api/storage/items)");
      if (item.locations.length) throw new HttpError(409, "item_already_stored", `${item.name} is already stored`);
      if (this.io !== item.barcode && !this.ioUnknownGrams) throw new HttpError(409, "io_box_empty", "the input box is empty: put the item in first");
      if (loc) {
        const k: [unknown, unknown, unknown] = [loc.side, loc.shelf_idx, loc.cell_idx];
        const cd = this.cellDims(...k);
        if (cd === null) throw new HttpError(404, "cell_not_found", `no cell ${k.join(", ")}`);
        if (this.disabled.has(key(...k))) throw new HttpError(409, "cell_disabled", "that cell is out of use");
        if (this.occupant(...k)) throw new HttpError(409, "cell_occupied", "that cell is occupied");
        if (!this.fits(item.dimensions, cd)) throw new HttpError(409, "cell_too_small", "the item doesn't fit that cell");
        loc = { side: k[0] as Side, shelf_idx: k[1] as number, cell_idx: k[2] as number };
      } else {
        loc = this.pickCell(item.dimensions);
        if (loc === null) throw new HttpError(409, "no_free_cell", "no free cell fits this item");
      }
      if (this.ioUnknownGrams) {
        this.io = item.barcode; // what was put in becomes this item
        this.ioUnknownGrams = 0;
      }
    } else if (cmd === "retrieve_item") {
      item = this.find(body?.item || { barcode: body?.barcode });
      if (item === null) throw new HttpError(404, "item_not_found", "no such item");
      if (!item.locations.length) throw new HttpError(409, "item_not_stored", `${item.name} is not stored`);
      if (this.io || this.ioUnknownGrams) throw new HttpError(409, "io_box_occupied", "the input box is occupied: empty it first");
      loc = item.locations[0];
    }
    const cid = `cmd-${String(this.ids++).padStart(4, "0")}`;
    const rec: CmdRec = {
      id: cid, command_id: cid, request_id: body?.request_id, message: "success", command: cmd,
      status: "queued", phase: "Queued", stage: "home",
      item: item ? { barcode: item.barcode, name: item.name } : null, location: loc, result: null, error: null,
      created_at: nowIso(), updated_at: nowIso(), progress: 0,
    };
    this.commands.set(cid, rec);
    this.current = cid;
    void this.run(cid, this.epoch);
    return clone(rec);
  }

  phases(rec: CmdRec): [string, string, number][] {
    const loc: any = rec.location || {};
    const where = `${loc.side === "front_module" ? "front" : "back"} module, shelf ${loc.shelf_idx}, cell ${loc.cell_idx}`;
    if (rec.command === "store_item") {
      return [["Checking the input box", "io", 0.7], ["Picking up from the input box", "io", 1.6],
              [`Carrying to ${where}`, "travel_cell", 2.0], ["Placing in the cell", "cell", 1.5], ["Returning home", "home", 1.2]];
    }
    if (rec.command === "retrieve_item") {
      return [[`Moving to ${where}`, "travel_cell", 2.0], ["Picking from the cell", "cell", 1.5],
              ["Carrying to the input box", "travel_io", 1.9], ["Placing in the input box", "io", 1.3],
              ["Weighing", "io", 0.6], ["Returning home", "home", 1.0]];
    }
    return [["Homing", "home", 2.0]];
  }

  async run(cid: string, epoch: number) {
    const rec = this.commands.get(cid)!;
    rec.status = "running";
    const phases = this.phases(rec);
    const total = phases.reduce((a, p) => a + p[2], 0);
    let done = 0;
    for (const [label, stage, dur] of phases) {
      if (epoch !== this.epoch) return; // reset while running
      Object.assign(rec, { phase: label, stage, updated_at: nowIso(), progress: Math.round((done / total) * 1000) / 1000 });
      if (rec.command === "store_item" && stage === "travel_cell" && this.io === rec.item!.barcode) this.io = null; // it left the input box
      await sleep((dur * 1000) / Math.max(this.speed, 0.1));
      if (epoch !== this.epoch) return;
      done += dur;
      if (rec.command === "retrieve_item" && label.startsWith("Picking")) {
        const it = this.items.get(rec.item!.barcode);
        if (it) it.locations = []; // it is on the gripper now
      }
      if (rec.command === "retrieve_item" && label.startsWith("Placing")) this.io = rec.item!.barcode;
      if (rec.command === "store_item" && label.startsWith("Placing")) {
        const it = this.items.get(rec.item!.barcode);
        if (it) it.locations = [{ ...rec.location! }];
      }
    }
    const it = rec.item ? this.items.get(rec.item.barcode) : undefined;
    Object.assign(rec, {
      status: "succeeded", phase: "Done", stage: "home", progress: 1, updated_at: nowIso(),
      result: { location: rec.location, ...(it && rec.command === "retrieve_item" ? { weight: it.weight || 75 } : {}) },
    });
  }

  getCommand(cid: string) {
    const rec = this.commands.get(cid);
    if (!rec) throw new HttpError(404, "command_not_found", `no command ${cid}`);
    return clone(rec);
  }

  status() {
    const cur = this.current ? this.commands.get(this.current) : undefined;
    const busy = !!cur && ["queued", "running", "awaiting_ack"].includes(cur.status);
    return {
      state: busy ? "busy" : "idle", current_command: busy ? clone(cur) : null,
      io_box: { occupied: !!(this.io || this.ioUnknownGrams), barcode: this.io },
      mode: "mock", speed: this.speed, layout_source: this.source,
    };
  }
}

const MOCK = new MockCabinet();

// The mock's own API description, so the UI's feature detection works the same against mock and device.
const MOCK_OPENAPI = {
  openapi: "3.0.0", info: { title: "OpenShelf (mock)", version: "demo" },
  paths: Object.fromEntries([
    ["/api/storage/grid", { get: {} }], ["/api/storage/items", { get: {}, post: {} }],
    ["/api/storage/items/update", { post: {} }], ["/api/storage/items/delete", { post: {} }],
    ["/api/robot/commands", { post: {} }], ["/api/robot/commands/{command_id}", { get: {} }],
    ["/api/robot/status", { get: {} }], ["/api/robot/debug/scale", { get: {} }],
  ]),
};

function route(method: string, path: string, body: any): [number, unknown] {
  const m = MOCK;
  if (path === "/openapi.json" && method === "GET") return [200, MOCK_OPENAPI];
  if (path === "/api/storage/grid" && method === "GET") return [200, m.grid()];
  if (path === "/api/storage/items") {
    if (method === "GET") return [200, m.listItems()];
    if (method === "POST") return [201, m.createItem(body)];
  }
  if (path === "/api/storage/items/update" && method === "POST") return [200, m.updateItem(String(body?.barcode || ""), body)];
  if (path === "/api/storage/items/delete" && method === "POST") {
    m.deleteItem(String(body?.barcode || ""));
    return [200, { message: "deleted" }];
  }
  let mm = path.match(/^\/api\/storage\/items\/([^/]+)$/);
  if (mm) {
    if (method === "PUT" || method === "PATCH") return [200, m.updateItem(decodeURIComponent(mm[1]), body)];
    if (method === "DELETE") {
      m.deleteItem(decodeURIComponent(mm[1]));
      return [200, { deleted: mm[1] }];
    }
  }
  if (path === "/api/robot/commands" && method === "POST") return [202, m.command(body)];
  mm = path.match(/^\/api\/robot\/commands\/([^/]+)$/);
  if (mm && method === "GET") return [200, m.getCommand(decodeURIComponent(mm[1]))];
  if (path === "/api/robot/status" && method === "GET") return [200, m.status()];
  if (path === "/api/robot/debug/scale" && method === "GET") return [200, m.scale()];
  // mock-only controls: the person at the input box, reset, speed
  if (path === "/sim/io/place" && method === "POST") {
    m.ioPlace(body);
    return [200, m.status()];
  }
  if (path === "/sim/io/clear" && method === "POST") {
    m.ioClear();
    return [200, m.status()];
  }
  if (path === "/sim/reset" && method === "POST") {
    m.reset();
    return [200, { ok: true }];
  }
  if (path === "/sim/speed" && method === "POST") {
    m.speed = Math.max(0.25, Math.min(8, Number(body?.speed) || 1));
    return [200, { speed: m.speed }];
  }
  throw new HttpError(404, "not_found", `${method} ${path} is not part of the mock`);
}

/** Answer one simulator request: (status, JSON body), errors in the server's {detail: {code, message}} shape. */
export async function simRequest(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  await sleep(15); // a little latency, so the UI's loading states behave as they do against the server
  const p = path.split("?")[0];
  try {
    const [status, json] = route(method.toUpperCase(), p, body ?? {});
    return { status, json: clone(json) };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, json: { detail: { code: e.code, message: e.message } } };
    return { status: 500, json: { detail: { code: "server_error", message: String(e) } } };
  }
}

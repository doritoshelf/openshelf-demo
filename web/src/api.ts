/// <reference types="vite/client" />
// Talks to the OpenShelf API, either the simulated one (/mock) or a real cabinet through server.py's proxy (/device).
// The real API's answers vary a little between firmware versions, so every answer goes through a normaliser here.
//
// The static build (npm run build:static, for a public web page) has no server: the simulator runs in the browser
// (sim.ts) and there is no live device.
export const STATIC = import.meta.env.VITE_STATIC === "1";
import type { Cell, Command, Dims, Grid, Item, Loc, Mode, Shelf, Side } from "./types";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const SIDES: Side[] = ["front_module", "back_module"];

export function base(mode: Mode) {
  return mode === "mock" ? "/mock" : "/device";
}

function errText(body: any, status: number): { code: string; message: string } {
  const d = body?.detail ?? body;
  if (typeof d === "string") return { code: String(status), message: d };
  if (Array.isArray(d)) return { code: "validation", message: d.map((e: any) => `${(e.loc || []).slice(1).join(".")}: ${e.msg}`).join("; ") };
  if (d && typeof d === "object") return { code: String(d.code ?? status), message: String(d.message ?? d.msg ?? d.error ?? JSON.stringify(d)) };
  return { code: String(status), message: `HTTP ${status}` };
}

export async function req<T = any>(mode: Mode, method: string, path: string, body?: unknown, timeoutMs = 10000): Promise<T> {
  if (STATIC) {
    if (mode !== "mock") throw new ApiError(0, "static", "this page runs the simulator only");
    const { simRequest } = await import("./sim");
    const r = await simRequest(method, path, body);
    if (r.status >= 400) {
      const { code, message } = errText(r.json, r.status);
      throw new ApiError(r.status, code, message);
    }
    return r.json as T;
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  let r: Response;
  try {
    r = await fetch(base(mode) + path, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } catch (e: any) {
    throw new ApiError(0, "network", e?.name === "AbortError" ? "no answer (timed out)" : "the demo server isn't answering");
  } finally {
    clearTimeout(t);
  }
  const text = await r.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!r.ok) {
    const { code, message } = errText(json, r.status);
    throw new ApiError(r.status, code, message);
  }
  return json as T;
}

// ---- normalisers ------------------------------------------------------------------------------
const num = (v: any): number | null => {
  const n = typeof v === "string" ? parseFloat(v) : v;
  return typeof n === "number" && isFinite(n) ? n : null;
};

export function parseDims(v: any): Dims | null {
  if (!v) return null;
  if (typeof v === "string") {
    const p = v.toLowerCase().replace(/×/g, "x").replace(/\s|mm/g, "").split("x").map(Number);
    return p.length === 3 && p.every((x) => isFinite(x)) ? { width: p[0], length: p[1], height: p[2] } : null;
  }
  if (typeof v === "object") {
    const w = num(v.width ?? v.w ?? v.x), l = num(v.length ?? v.depth ?? v.l ?? v.y), h = num(v.height ?? v.h ?? v.z);
    if (w !== null && l !== null && h !== null) return { width: w, length: l, height: h };
  }
  return null;
}

function normSide(s: any): Side | null {
  const t = String(s ?? "").toLowerCase();
  if (t.startsWith("front")) return "front_module";
  if (t.startsWith("back")) return "back_module";
  return null;
}

export function normLoc(v: any): Loc | null {
  if (!v || typeof v !== "object") return null;
  const side = normSide(v.side ?? v.module);
  const shelf = num(v.shelf_idx ?? v.shelf ?? v.shelf_index);
  const cell = num(v.cell_idx ?? v.cell ?? v.cell_index);
  return side && shelf !== null && cell !== null ? { side, shelf_idx: shelf, cell_idx: cell } : null;
}

const DEFAULT_CELL: Dims = { width: 85, length: 145, height: 85 };

export function normGrid(raw: any): Grid {
  const src = raw?.grid ?? raw?.modules ?? raw;
  const out: Grid = { front_module: [], back_module: [] };
  if (Array.isArray(src)) {
    // a flat list of cells
    const map = new Map<string, Shelf>();
    for (const c of src) {
      const loc = normLoc(c);
      if (!loc) continue;
      const k = `${loc.side}:${loc.shelf_idx}`;
      if (!map.has(k)) map.set(k, { shelf_idx: loc.shelf_idx, cells: [], height: 0 });
      map.get(k)!.cells.push(normCell(loc.side, loc.shelf_idx, c, null));
    }
    for (const [k, sh] of map) out[k.split(":")[0] as Side].push(sh);
  } else if (src && typeof src === "object") {
    for (const side of SIDES) {
      const shelves = src[side] ?? src[side.replace("_module", "")] ?? [];
      (Array.isArray(shelves) ? shelves : Object.values(shelves)).forEach((sh: any, i: number) => {
        const idx = num(sh?.shelf_idx ?? sh?.index ?? sh?.shelf) ?? i;
        const shelfDims = parseDims(sh?.dimensions ?? sh?.size ?? sh?.box_size) ?? (num(sh?.height) ? { ...DEFAULT_CELL, height: num(sh.height)! } : null);
        const cells = (sh?.cells ?? []).map((c: any, j: number) => normCell(side, idx, { cell_idx: j, ...c }, shelfDims));
        out[side].push({ shelf_idx: idx, cells, height: 0 });
      });
    }
  }
  for (const side of SIDES) {
    out[side].sort((a, b) => a.shelf_idx - b.shelf_idx);
    for (const sh of out[side]) {
      sh.cells.sort((a, b) => a.cell_idx - b.cell_idx);
      sh.height = Math.max(...sh.cells.map((c) => c.dims.height), 40);
    }
  }
  return out;
}

function normCell(side: Side, shelf: number, c: any, shelfDims: Dims | null): Cell {
  const dims = parseDims(c?.dimensions ?? c?.size ?? c?.box_size ?? c?.cell_size) ?? parseDims(c) ?? shelfDims ?? DEFAULT_CELL;
  return { side, shelf_idx: shelf, cell_idx: num(c?.cell_idx ?? c?.index ?? c?.cell) ?? 0, status: String(c?.status ?? "available").toLowerCase(), dims };
}

export function normItems(raw: any): Item[] {
  const list = Array.isArray(raw) ? raw : raw?.items ?? raw?.data ?? [];
  return (list as any[])
    .map((it): Item => {
      const locs: Loc[] = [];
      for (const l of Array.isArray(it.locations) ? it.locations : it.location ? [it.location] : []) {
        const n = normLoc(l);
        if (n) locs.push(n);
      }
      if (!locs.length) {
        const top = normLoc(it);
        if (top) locs.push(top);
      }
      return {
        barcode: String(it.barcode ?? it.upca ?? it.id ?? ""),
        name: String(it.name ?? it.data?.name ?? it.barcode ?? it.upca ?? "unnamed"),
        dims: parseDims(it.dimensions ?? it.box_size ?? it.size),
        weight: num(it.weight ?? it.weight_g ?? it.weight_grams),
        locations: locs,
        raw: it,
      };
    })
    .filter((i) => i.barcode);
}

export function normCommand(raw: any, fallbackId = ""): Command {
  const r = raw?.command && typeof raw.command === "object" ? raw.command : raw ?? {};
  return {
    id: String(r.id ?? r.command_id ?? fallbackId),
    command: String(r.command ?? r.type ?? r.name ?? ""),
    status: String(r.status ?? r.state ?? "queued").toLowerCase(),
    phase: r.phase ?? r.step ?? r.current_step ?? undefined,
    stage: r.stage,
    location: normLoc(r.location ?? r.result?.location),
    result: r.result,
    error: r.error ?? r.result?.error ?? (r.result?.message !== "failed" ? r.result?.message : null) ?? null,
  };
}

export function scaleGrams(raw: any): number | null {
  const n = num(raw);
  if (n !== null) return n;
  if (!raw || typeof raw !== "object") return null;
  for (const k of ["weight_grams", "weight_g", "grams", "weight", "net_g", "net", "value", "g"]) {
    const v = raw[k];
    const w = typeof v === "object" ? scaleGrams(v) : num(v);
    if (w !== null) return w;
  }
  for (const k of ["scale", "data", "result"]) if (raw[k]) return scaleGrams(raw[k]);
  return null;
}

// ---- features: what this cabinet's API offers (from its /openapi.json) -------------------------
// The OpenShelf OS (github.com/opshelf/os) renames and deletes with POST /api/storage/items/update and
// /items/delete, barcode in the body. A {id} in `path` means the barcode goes in the URL instead.
export type Route = { method: string; path: string };
export type Features = { rename: Route | null; remove: Route | null; scale: boolean; acknowledge: boolean; title: string };

export async function detectFeatures(mode: Mode): Promise<Features> {
  const spec = await req(mode, "GET", "/openapi.json", undefined, 8000);
  const paths: Record<string, any> = spec?.paths ?? {};
  let rename: Route | null = paths["/api/storage/items/update"]?.post ? { method: "POST", path: "/api/storage/items/update" } : null;
  let remove: Route | null = paths["/api/storage/items/delete"]?.post ? { method: "POST", path: "/api/storage/items/delete" } : null;
  for (const [p, ops] of Object.entries(paths)) {
    if (/^\/api\/storage\/items\/\{[^}]+\}$/.test(p)) {
      const tmpl = p.replace(/\{[^}]+\}/, "{id}");
      if (!rename && (ops.patch || ops.put)) rename = { method: ops.patch ? "PATCH" : "PUT", path: tmpl };
      if (!remove && ops.delete) remove = { method: "DELETE", path: tmpl };
    }
  }
  return {
    rename,
    remove,
    scale: "/api/robot/debug/scale" in paths,
    acknowledge: "/api/robot/safety/acknowledge" in paths,
    title: String(spec?.info?.title ?? "OpenShelf"),
  };
}

const call = (mode: Mode, r: Route, barcode: string, body: Record<string, unknown> = {}) =>
  r.path.includes("{id}")
    ? req(mode, r.method, r.path.replace("{id}", encodeURIComponent(barcode)), Object.keys(body).length ? body : undefined)
    : req(mode, r.method, r.path, { barcode, upca: barcode, ...body });

// ---- calls ------------------------------------------------------------------------------------
export const getGrid = async (mode: Mode) => normGrid(await req(mode, "GET", "/api/storage/grid"));
export const getItems = async (mode: Mode) => normItems(await req(mode, "GET", "/api/storage/items"));
export const getScale = async (mode: Mode) => scaleGrams(await req(mode, "GET", "/api/robot/debug/scale", undefined, 5000));

/** A new item record: POST /api/storage/items {barcode, name, dimensions}. */
export const createItem = (mode: Mode, barcode: string, name: string, dims: Dims) =>
  req(mode, "POST", "/api/storage/items", { barcode, upca: barcode, name, dimensions: dims });

export async function renameItem(mode: Mode, f: Features, barcode: string, name: string) {
  if (!f.rename) throw new ApiError(405, "unsupported", "this cabinet's API can't rename items");
  return call(mode, f.rename, barcode, { name });
}

export async function removeItem(mode: Mode, f: Features, barcode: string) {
  if (!f.remove) throw new ApiError(405, "unsupported", "this cabinet's API can't delete item records");
  return call(mode, f.remove, barcode);
}

const requestId = (cmd: string) => `demo-${cmd}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Queue a robot command, as the OpenShelf OS takes them (StoreItemCommand / RetrieveItemCommand):
 *    store_item     {item: {barcode, name, dimensions}, location?}  (an existing barcode needs only itself)
 *    retrieve_item  {barcode, location}                             (barcode at the top level)
 *  `request_id` makes a resent request idempotent. Firmware before the upca -> barcode rename (the cabinet
 *  tested on 25 Nov 2026 took `upca`) reads `upca`, so both names are sent; the models ignore extra fields. */
export async function sendCommand(mode: Mode, command: "store_item" | "retrieve_item", item: { barcode: string; name: string; dims: Dims | null }, location: Loc | null): Promise<Command> {
  const body =
    command === "store_item"
      ? { command, request_id: requestId("store"), item: { barcode: item.barcode, upca: item.barcode, name: item.name, ...(item.dims ? { dimensions: item.dims } : {}) }, ...(location ? { location } : {}) }
      : { command, request_id: requestId("retrieve"), barcode: item.barcode, upca: item.barcode, item: { barcode: item.barcode, upca: item.barcode }, ...(location ? { location } : {}) };
  return normCommand(await req(mode, "POST", "/api/robot/commands", body));
}

export const getCommand = async (mode: Mode, id: string) => normCommand(await req(mode, "GET", `/api/robot/commands/${encodeURIComponent(id)}`), id);
export const acknowledge = (mode: Mode) => req(mode, "POST", "/api/robot/safety/acknowledge", {});

// mock-only: the person at the input box
export const simPlace = (barcode: string, weight?: number) => req("mock", "POST", "/sim/io/place", { barcode, weight });
export const simClear = () => req("mock", "POST", "/sim/io/clear", {});
export const simReset = () => req("mock", "POST", "/sim/reset", {});
export const simSpeed = (speed: number) => req("mock", "POST", "/sim/speed", { speed });
export const getSimStatus = () => req("mock", "GET", "/api/robot/status");

/** The demo server's settings: the device address, and whether it runs the simulator only (a public link). */
export async function getServerConfig(): Promise<{ device: string; simOnly: boolean }> {
  if (STATIC) return { device: "", simOnly: true };
  const j = await (await fetch("/demo/config")).json();
  return { device: j.device ?? "", simOnly: !!j.simOnly };
}
export async function setDeviceConfig(device: string): Promise<string> {
  if (STATIC) return "";
  const r = await fetch("/demo/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device }) });
  return (await r.json()).device ?? "";
}

// demo server: save the connected machine's layout + inventory to snapshots/ (the simulator then mirrors it)
export type SyncResult = { saved: string; latest: string; taken_at: string; summary: { shelves: number; cells: number; items: number; stored: number; empty_shelves: string[] } };
export async function syncDevice(): Promise<SyncResult> {
  if (STATIC) throw new ApiError(0, "static", "this page runs the simulator only");
  const r = await fetch("/demo/sync", { method: "POST" });
  const j = await r.json();
  if (!r.ok) throw new ApiError(r.status, j?.detail?.code ?? "sync", j?.detail?.message ?? `HTTP ${r.status}`);
  return j;
}
export async function getSnapshotInfo(): Promise<{ exists: boolean; taken_at?: string }> {
  if (STATIC) return { exists: false };
  return (await fetch("/demo/snapshot")).json();
}

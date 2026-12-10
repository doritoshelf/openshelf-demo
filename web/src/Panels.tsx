import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Conn, Job, LogEntry, Prompt, Running } from "./App";
import { shortLabel } from "./Cabinet";
import { Wordmark } from "./Wordmark";
import { BOX_SIZES, fits, KIND_COLOR, KIND_LABEL, kindOf, LABWARE, labwareOf, newBarcode, smallestBox } from "./labware";
import { dimsLabel, locKey, locLabel, sideLabel, type Dims, type Grid, type Item, type Loc, type Mode, type Side } from "./types";

// ================================================================================================
// Header
// ================================================================================================

export function Header(p: {
  mode: Mode;
  setMode: (m: Mode) => void;
  simOnly: boolean;
  device: string;
  connectDevice: (addr: string) => Promise<void>;
  onSync: () => void;
  syncing: boolean;
  lastSync: string | null;
  simLayout: string;
  conn: Conn;
  busyText: string | null;
  waiting: boolean;
  speed: number;
  setSpeed: (s: number) => void;
  autoPrompts: boolean;
  setAutoPrompts: (v: boolean) => void;
  reset: () => void;
}) {
  const [addr, setAddr] = useState(p.device);
  useEffect(() => setAddr(p.device), [p.device]);
  const pill =
    p.conn.state === "error"
      ? { tone: "red", text: p.mode === "device" ? "Can't reach the OpenShelf" : "Demo server not answering" }
      : p.conn.state === "connecting"
        ? { tone: "grey", text: "Connecting…" }
        : p.waiting
          ? { tone: "amber", text: "Waiting for you" }
          : p.busyText
            ? { tone: "amber", text: p.busyText }
          : { tone: "green", text: p.mode === "mock" ? "Simulator ready" : "Connected · idle" };
  return (
    <header className="header">
      <div className="brand">
        <Wordmark />
        <div className="brand-sub">Demo console</div>
      </div>

      {!p.simOnly && (
        <div className="seg" role="tablist" aria-label="Back end">
          <button className={p.mode === "mock" ? "on" : ""} onClick={() => p.setMode("mock")}>Simulator</button>
          <button className={p.mode === "device" ? "on" : ""} onClick={() => p.setMode("device")}>Live device</button>
        </div>
      )}

      {p.mode === "device" && !p.simOnly ? (
        <form
          className="addr"
          onSubmit={(e) => {
            e.preventDefault();
            p.connectDevice(addr);
          }}
        >
          <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="192.168.1.16:8000" spellCheck={false} />
          <button className="btn sm" type="submit">Connect</button>
          <button
            className="btn sm primary"
            type="button"
            disabled={p.conn.state !== "ok" || p.syncing}
            onClick={p.onSync}
            title={"Save this machine's layout and inventory to snapshots/latest.json" + (p.lastSync ? ` (last: ${p.lastSync})` : "")}
          >
            {p.syncing ? "Syncing…" : "Sync layout"}
          </button>
        </form>
      ) : (
        <div className="sim-ctl">
          <label title="How fast the simulated robot moves">
            Speed
            <select value={p.speed} onChange={(e) => p.setSpeed(Number(e.target.value))}>
              {[0.5, 1, 2, 4].map((s) => (
                <option key={s} value={s}>{s}×</option>
              ))}
            </select>
          </label>
          <label title="Answer the 'put it in / take it out' steps automatically">
            <input type="checkbox" checked={p.autoPrompts} onChange={(e) => p.setAutoPrompts(e.target.checked)} /> Auto-handle input box
          </label>
          <button className="btn ghost sm" onClick={p.reset}>Reset</button>
          {!p.simOnly && (
            <span className="small muted" title="Sync a real machine in Live device mode and the simulator mirrors its layout">
              Layout: {p.simLayout.startsWith("synced") ? p.simLayout.replace("synced", "synced from machine,") : "built-in"}
            </span>
          )}
        </div>
      )}

      <div className={`pill pill-${pill.tone}`} title={p.conn.message}>
        <span className="dot" />
        {pill.text}
      </div>
    </header>
  );
}

// ================================================================================================
// Prompt / safety / queue
// ================================================================================================
// Shown on the public simulator link only. BOOK_DEMO_URL is where "Book a live demo" goes.
const BOOK_DEMO_URL = "https://opshelf.com/demo";
export function WelcomeCard({ onClose }: { onClose: () => void }) {
  return (
    <section className="card welcome">
      <button className="icon welcome-x" onClick={onClose} aria-label="Close">✕</button>
      <div className="welcome-kicker">Try Oscar in your browser</div>
      <div className="welcome-title">This is a simulated Oscar.</div>
      <p className="welcome-text">
        It runs the same interface as the real cabinet. Store something from the <b>Store</b> tab, or tick items in{" "}
        <b>Inventory</b> and press <b>Retrieve</b>. Nothing here moves a real robot.
      </p>
      <a className="btn primary" href={BOOK_DEMO_URL} target="_blank" rel="noreferrer">Book a live demo</a>
    </section>
  );
}

export function PromptCard({ prompt, onCancel }: { prompt: Prompt; onCancel: () => void }) {
  return (
    <div className="card prompt">
      <div className="prompt-head">
        <span className="hand" aria-hidden>!</span>
        <div>
          <div className="prompt-title">{prompt.title}</div>
          <div className="prompt-text">{prompt.text}</div>
        </div>
      </div>
      <div className="row gap">
        <button className="btn primary" onClick={() => prompt.resolve(true)} autoFocus>
          {prompt.action}
        </button>
        <button className="btn ghost" onClick={onCancel}>Cancel queue</button>
        {prompt.auto && <span className="muted small">Simulator: doing it for you…</span>}
      </div>
    </div>
  );
}

export function SafetyCard({ canAck, onAck }: { canAck: boolean; onAck: () => void }) {
  return (
    <div className="card safety">
      <div className="prompt-title">Safety stop</div>
      <div className="prompt-text">The light curtain or a door stopped the robot. Check nobody is reaching into the cabinet, then acknowledge on the cabinet{canAck ? " or here" : ""}. The robot carries on from where it stopped.</div>
      {canAck && (
        <button className="btn danger" onClick={onAck}>Acknowledge and carry on</button>
      )}
    </div>
  );
}

export function QueueCard(p: {
  jobs: Job[];
  running: Running | null;
  paused: string | null;
  onResume: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onClear: () => void;
  io: { occupied: boolean; name: string | null };
  onTakeOut: () => void;
  idle: boolean;
}) {
  const active = p.jobs.filter((j) => j.status === "waiting" || j.status === "running");
  const show = p.jobs.length > 0 || p.io.occupied;
  if (!show) return null;
  const finished = p.jobs.length > 0 && active.length === 0;
  return (
    <div className="card queue">
      <div className="card-head">
        <div className="card-title">{active.length ? `Working · ${active.length} left` : finished ? "Queue finished" : "Input box"}</div>
        <div className="row gap-s">
          {active.length > 0 && <button className="btn ghost sm" onClick={p.onCancel}>Cancel</button>}
          {finished && <button className="btn ghost sm" onClick={p.onClear}>Clear</button>}
        </div>
      </div>
      {p.running && (
        <div className="now">
          <div className="now-line">
            <b>{p.running.kind === "store" ? "Storing" : "Retrieving"}</b> {p.running.item.name}
          </div>
          <div className="now-phase">{p.running.cmd.phase || p.running.cmd.status}</div>
          <div className="bar"><span /></div>
        </div>
      )}
      {p.paused && (
        <div className="paused">
          <div>{p.paused}</div>
          <div className="row gap-s">
            <button className="btn sm" onClick={p.onRetry}>Retry</button>
            <button className="btn sm" onClick={p.onResume}>Skip and continue</button>
            <button className="btn ghost sm" onClick={p.onCancel}>Cancel the rest</button>
          </div>
        </div>
      )}
      {p.jobs.length > 0 && (
        <ol className="jobs">
          {p.jobs.map((j) => (
            <li key={j.id} className={`job job-${j.status}`}>
              <span className="job-icon">{{ waiting: "○", running: "◐", done: "✓", failed: "!", cancelled: "–" }[j.status]}</span>
              <span className="job-kind">{j.kind === "store" ? "Store" : "Retrieve"}</span>
              <span className="job-name" title={j.item.name}>{j.item.name}</span>
              {j.location && j.kind === "store" && <span className="job-loc">{locShort(j.location)}</span>}
              {j.message && <span className="job-msg">{j.message}</span>}
            </li>
          ))}
        </ol>
      )}
      {p.io.occupied && p.idle && (
        <div className="io-line">
          <span>
            <b>In the input box:</b> {p.io.name ?? "something"}
          </span>
          <button className="btn sm" onClick={p.onTakeOut}>Taken out</button>
        </div>
      )}
    </div>
  );
}

/** A long snake_case name that wraps at its underscores. */
const breakable = (name: string) =>
  name.split("_").map((part, i, a) => (
    <span key={i}>
      {part}
      {i < a.length - 1 && <>_<wbr /></>}
    </span>
  ));

const locShort = (l: Loc) => `${sideLabel(l.side)} S${l.shelf_idx} C${l.cell_idx}`;

// ================================================================================================
// Store
// ================================================================================================
export type StoreRequest = { items: { name: string; barcode: string; isNew: boolean }[]; dims: Dims; weight: number | null; location: Loc | null };

export function StorePanel(p: {
  mode: Mode;
  items: Item[];
  grid: Grid | null;
  picked: Loc | null;
  setPicked: (l: Loc | null) => void;
  setPickDims: (d: Dims | null) => void;
  onStore: (r: StoreRequest) => void;
  queuedNames: string[];
}) {
  const [load, setLoad] = useState<string>(LABWARE[0].load);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [qty, setQty] = useState(1);
  const [boxKey, setBoxKey] = useState<string>(LABWARE[0].box);
  const [custom, setCustom] = useState({ width: "85", length: "128", height: "60" });
  const [locMode, setLocMode] = useState<"auto" | "pick">("auto");
  const [barcode, setBarcode] = useState(newBarcode());
  const [adv, setAdv] = useState(false);

  const lw = LABWARE.find((l) => l.load === load) ?? null;
  const taken = useMemo(() => new Set([...p.items.map((i) => i.name.toLowerCase()), ...p.queuedNames.map((n) => n.toLowerCase())]), [p.items, p.queuedNames]);

  const nextNames = (prefix: string, n: number) => {
    const out: string[] = [];
    for (let k = 1; out.length < n && k < 999; k++) {
      const cand = `${prefix} ${k}`;
      if (!taken.has(cand.toLowerCase())) out.push(cand);
    }
    return out;
  };

  // labware → default name and box size
  useEffect(() => {
    if (lw) setBoxKey(lw.box);
    if (!nameTouched) setName(lw ? nextNames(lw.load, 1)[0] : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);
  useEffect(() => {
    if (!nameTouched && lw) setName(nextNames(lw.load, 1)[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taken]);

  const customDims: Dims | null = (() => {
    const d = { width: Number(custom.width), length: Number(custom.length), height: Number(custom.height) };
    return [d.width, d.length, d.height].every((v) => isFinite(v) && v > 0) ? d : null;
  })();
  const dims: Dims | null = boxKey === "custom" ? customDims : BOX_SIZES.find((b) => b.key === boxKey)?.dims ?? null;
  const box = dims ? smallestBox(dims) : null;

  // a cell clicked on the cabinet switches to "choose a cell"
  useEffect(() => {
    if (p.picked) setLocMode("pick");
  }, [p.picked]);
  useEffect(() => {
    p.setPickDims(locMode === "pick" && dims ? dims : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locMode, dims?.width, dims?.length, dims?.height]);

  // free cells that fit, for the dropdowns
  const used = useMemo(() => new Set(p.items.flatMap((i) => i.locations.map(locKey))), [p.items]);
  const freeCells = useMemo(() => {
    if (!p.grid || !dims) return [];
    return (["front_module", "back_module"] as Side[]).flatMap((s) =>
      p.grid![s].flatMap((sh) => sh.cells.filter((c) => c.status === "available" && !used.has(locKey(c)) && fits(dims, c.dims))),
    );
  }, [p.grid, dims, used]);
  const pickedCell = p.picked && p.grid ? p.grid[p.picked.side].find((s) => s.shelf_idx === p.picked!.shelf_idx)?.cells.find((c) => c.cell_idx === p.picked!.cell_idx) : undefined;
  const pickedOk = !!(pickedCell && dims && fits(dims, pickedCell.dims) && pickedCell.status === "available" && !used.has(locKey(pickedCell)));

  const names = qty === 1 ? [name.trim()] : nextNames(name.trim() || lw?.load || "item", qty);
  const errors: string[] = [];
  if (!name.trim()) errors.push("Give it a name.");
  if (qty === 1 && taken.has(name.trim().toLowerCase())) errors.push("An item with that name exists already.");
  if (!dims) errors.push("Enter the size in mm.");
  else if (!box) errors.push("Too big for any cell (largest is 145×145×235 mm).");
  else if (freeCells.length < 1) errors.push("No free cell fits this size.");
  else if (freeCells.length < qty) errors.push(`Only ${freeCells.length} free cell${freeCells.length === 1 ? "" : "s"} fit this size.`);
  if (locMode === "pick" && !pickedOk) errors.push(p.picked ? "The chosen cell isn't free or is too small." : "Choose a cell (click an outlined one on the left).");
  if (qty === 1 && !/^\d{6,14}$/.test(barcode)) errors.push("The barcode must be 6–14 digits.");
  if (qty === 1 && p.items.some((i) => i.barcode === barcode)) errors.push("That barcode is in use.");

  const submit = () => {
    if (errors.length || !dims) return;
    const codes = new Set(p.items.map((i) => i.barcode));
    const list = names.map((n, i) => {
      let code = i === 0 && qty === 1 ? barcode : newBarcode();
      while (codes.has(code)) code = newBarcode();
      codes.add(code);
      return { name: n, barcode: code, isNew: true };
    });
    p.onStore({ items: list, dims, weight: lw?.grams ?? null, location: locMode === "pick" ? p.picked : null });
    setNameTouched(false);
    if (!lw) setName("");
    setBarcode(newBarcode());
    setQty(1);
    setLocMode("auto");
    p.setPicked(null);
  };

  const groups: [string, typeof LABWARE][] = [
    ["Tip boxes", LABWARE.filter((l) => l.kind === "tips")],
    ["Plates", LABWARE.filter((l) => l.kind === "plate" || l.kind === "deep")],
    ["Reservoirs", LABWARE.filter((l) => l.kind === "reservoir")],
  ];

  return (
    <div className="card form">
      <Field label="What is it?">
        <select value={load} onChange={(e) => setLoad(e.target.value)}>
          {groups.map(([g, ls]) => (
            <optgroup key={g} label={g}>
              {ls.map((l) => (
                <option key={l.load} value={l.load}>{l.title}</option>
              ))}
            </optgroup>
          ))}
          <option value="custom">Something else…</option>
        </select>
      </Field>

      <div className="grid2">
        <Field label={qty > 1 ? "Name (numbered)" : "Name"} hint={lw ? "Starts with the Opentrons load name so protocols can find it." : undefined}>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            placeholder="e.g. sample_rack_1"
            spellCheck={false}
          />
        </Field>
        <Field label="How many">
          <div className="stepper">
            <button onClick={() => setQty(Math.max(1, qty - 1))} aria-label="fewer">−</button>
            <span>{qty}</span>
            <button onClick={() => setQty(Math.min(12, qty + 1))} aria-label="more">+</button>
          </div>
        </Field>
      </div>
      {qty > 1 && <div className="names-preview">{names.join(" · ")}</div>}

      <Field label="Size (W × L × H mm)">
        <div className="chips">
          {BOX_SIZES.map((b) => (
            <button key={b.key} className={`chip-btn ${boxKey === b.key ? "on" : ""}`} onClick={() => setBoxKey(b.key)}>
              <b>{b.label}</b>
              <span>{b.key.replace(/x/g, "×")}</span>
            </button>
          ))}
          <button className={`chip-btn ${boxKey === "custom" ? "on" : ""}`} onClick={() => setBoxKey("custom")}>
            <b>Custom</b>
            <span>enter mm</span>
          </button>
        </div>
        {boxKey === "custom" && (
          <div className="dims">
            {(["width", "length", "height"] as const).map((k) => (
              <label key={k}>
                <span>{k[0].toUpperCase() + k.slice(1)}</span>
                <input type="number" min={1} value={custom[k]} onChange={(e) => setCustom({ ...custom, [k]: e.target.value })} />
              </label>
            ))}
          </div>
        )}
        {dims && box && <div className="muted small">Goes in a {box.label.toLowerCase()} cell ({box.key.replace(/x/g, "×")}) · {freeCells.length} free that fit</div>}
      </Field>

      <Field label="Where">
        <div className="seg seg-sm">
          <button className={locMode === "auto" ? "on" : ""} onClick={() => { setLocMode("auto"); p.setPicked(null); }}>Let the OpenShelf choose</button>
          <button className={locMode === "pick" ? "on" : ""} onClick={() => setLocMode("pick")}>Choose a cell</button>
        </div>
        {locMode === "pick" && (
          <div className="pick">
            <select
              value={p.picked && pickedOk ? locKey(p.picked) : ""}
              onChange={(e) => {
                const c = freeCells.find((c) => locKey(c) === e.target.value);
                p.setPicked(c ? { side: c.side, shelf_idx: c.shelf_idx, cell_idx: c.cell_idx } : null);
              }}
            >
              <option value="">Click an outlined cell, or pick one…</option>
              {freeCells.map((c) => (
                <option key={locKey(c)} value={locKey(c)}>{locLabel(c)} ({dimsLabel(c.dims)})</option>
              ))}
            </select>
            {qty > 1 && <div className="muted small">The first one goes there; the rest go wherever fits.</div>}
            {p.mode === "device" && (
              <div className="note">On the real cabinet the requested cell may be ignored: in testing (25 Nov) it picked its own cell. The activity log says where it actually went.</div>
            )}
          </div>
        )}
      </Field>

      <button className="link small" onClick={() => setAdv(!adv)}>{adv ? "Hide" : "Show"} barcode</button>
      {adv && (
        <Field label="Barcode (UPC-A)" hint={qty > 1 ? "Each item gets its own new barcode." : undefined}>
          <div className="row gap-s">
            <input value={qty > 1 ? "(generated)" : barcode} disabled={qty > 1} onChange={(e) => setBarcode(e.target.value.trim())} spellCheck={false} />
            <button className="btn sm" disabled={qty > 1} onClick={() => setBarcode(newBarcode())}>New</button>
          </div>
        </Field>
      )}

      <div className="form-foot">
        {errors.length > 0 && <div className="err-text">{errors[0]}</div>}
        <button className="btn primary wide" disabled={errors.length > 0} onClick={submit}>
          Store {qty > 1 ? `${qty} items` : name.trim() ? shortLabel(name.trim()) : "item"}
        </button>
        <div className="muted small center">You'll be asked to put {qty > 1 ? "each one" : "it"} in the input box.</div>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <div className="field-label">{label}</div>
      {children}
      {hint && <div className="muted small">{hint}</div>}
    </div>
  );
}

// ================================================================================================
// Inventory
// ================================================================================================
export function InventoryPanel(p: {
  items: Item[];
  selected: Set<string>;
  toggle: (b: string) => void;
  setSelected: (s: Set<string>) => void;
  hover: string | null;
  setHover: (b: string | null) => void;
  onRetrieve: (b: string[]) => void;
  onStoreAgain: (it: Item) => void;
  canRename: boolean;
  canDelete: boolean;
  onRename: (barcode: string, name: string) => Promise<void>;
  onDelete: (barcode: string) => void;
  busyBarcodes: Set<string>;
  ioBarcode: string | null;
}) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "in" | "out">("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return p.items
      .filter((i) => (filter === "in" ? i.locations.length > 0 : filter === "out" ? i.locations.length === 0 : true))
      .filter((i) => !t || i.name.toLowerCase().includes(t) || i.barcode.includes(t) || KIND_LABEL[kindOf(i.name, i.dims)].toLowerCase().includes(t))
      .sort((a, b) => (b.locations.length > 0 ? 1 : 0) - (a.locations.length > 0 ? 1 : 0) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [p.items, q, filter]);

  const selectable = list.filter((i) => i.locations.length > 0 && !p.busyBarcodes.has(i.barcode));
  const allOn = selectable.length > 0 && selectable.every((i) => p.selected.has(i.barcode));
  const selCount = [...p.selected].filter((b) => p.items.some((i) => i.barcode === b && i.locations.length)).length;

  const saveName = async (b: string) => {
    const n = draft.trim();
    if (!n) return setEditing(null);
    try {
      await p.onRename(b, n);
      setEditing(null);
    } catch {
      /* stays open; the log says why */
    }
  };

  return (
    <div className="card inv">
      <div className="inv-tools">
        <input className="search" placeholder="Search name, type or barcode" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg seg-sm">
          {(["all", "in", "out"] as const).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{{ all: "All", in: "Stored", out: "Not stored" }[f]}</button>
          ))}
        </div>
      </div>
      <div className="inv-head">
        <label className="check">
          <input
            type="checkbox"
            checked={allOn}
            disabled={!selectable.length}
            onChange={() => {
              const n = new Set(p.selected);
              if (allOn) selectable.forEach((i) => n.delete(i.barcode));
              else selectable.forEach((i) => n.add(i.barcode));
              p.setSelected(n);
            }}
          />
          <span>{list.length} item{list.length === 1 ? "" : "s"}</span>
        </label>
      </div>
      <ul className="inv-list">
        {list.map((it) => {
          const kind = kindOf(it.name, it.dims);
          const stored = it.locations.length > 0;
          const busy = p.busyBarcodes.has(it.barcode);
          const inIo = p.ioBarcode === it.barcode;
          return (
            <li
              key={it.barcode}
              className={`inv-row ${p.selected.has(it.barcode) ? "sel" : ""} ${p.hover === it.barcode ? "hov" : ""}`}
              onMouseEnter={() => p.setHover(it.barcode)}
              onMouseLeave={() => p.setHover(null)}
            >
              <input type="checkbox" checked={p.selected.has(it.barcode)} disabled={!stored || busy} onChange={() => p.toggle(it.barcode)} aria-label={`select ${it.name}`} />
              <span className="swatch" style={{ background: KIND_COLOR[kind].fill }} />
              <div className="inv-main">
                {editing === it.barcode ? (
                  <form
                    className="row gap-s"
                    onSubmit={(e) => {
                      e.preventDefault();
                      saveName(it.barcode);
                    }}
                  >
                    <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setEditing(null)} spellCheck={false} />
                    <button className="btn sm primary" type="submit">Save</button>
                  </form>
                ) : (
                  <div className="inv-name" title={it.name}>{breakable(it.name)}</div>
                )}
                <div className="inv-sub">
                  {stored ? <span className="tag tag-in">{locShort(it.locations[0])}</span> : inIo ? <span className="tag tag-io">In the input box</span> : <span className="tag">Not stored</span>}
                  {busy && <span className="tag tag-q">Queued</span>}
                  <span>{labwareOf(it.name)?.title ?? KIND_LABEL[kind]}</span>
                  <span className="mono">{it.barcode}</span>
                </div>
              </div>
              <div className="inv-act">
                {p.canRename && editing !== it.barcode && (
                  <button className="icon pencil" title="Rename" onClick={() => { setEditing(it.barcode); setDraft(it.name); }}>✎</button>
                )}
                {stored ? (
                  <button className="btn sm" disabled={busy} onClick={() => p.onRetrieve([it.barcode])}>Retrieve</button>
                ) : (
                  <>
                    <button className="btn sm" disabled={busy || !it.dims} title={it.dims ? "" : "No size on record"} onClick={() => p.onStoreAgain(it)}>Store</button>
                    {p.canDelete && !inIo && (
                      <button className="icon danger" title="Delete record" disabled={busy} onClick={() => confirm(`Delete the record for ${it.name}?`) && p.onDelete(it.barcode)}>✕</button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
        {!list.length && <li className="empty">Nothing here.</li>}
      </ul>
      {selCount > 0 && (
        <div className="bulk">
          <span>{selCount} selected</span>
          <div className="row gap-s">
            <button className="btn ghost sm" onClick={() => p.setSelected(new Set())}>Clear</button>
            <button className="btn primary sm" onClick={() => p.onRetrieve([...p.selected])}>Retrieve {selCount}</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ================================================================================================
// Activity
// ================================================================================================
export function ActivityPanel({ log, onClear }: { log: LogEntry[]; onClear: () => void }) {
  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">Activity</div>
        {log.length > 0 && <button className="btn ghost sm" onClick={onClear}>Clear</button>}
      </div>
      <ul className="log">
        {log.map((l, i) => (
          <li key={i} className={`log-${l.tone}`}>
            <span className="log-t">{new Date(l.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
            <span className="log-dot" />
            <span>{l.text}</span>
          </li>
        ))}
        {!log.length && <li className="empty">Nothing yet.</li>}
      </ul>
    </div>
  );
}

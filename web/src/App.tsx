import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import Cabinet, { shortLabel, type Motion, type ViewProps } from "./Cabinet";

const Cabinet3D = lazy(() => import("./Cabinet3D"));
import { kindOf } from "./labware";
import { ActivityPanel, Header, InventoryPanel, PromptCard, WelcomeCard, QueueCard, SafetyCard, StorePanel, type StoreRequest } from "./Panels";
import { locKey, locLabel, type Cell, type Command, type Dims, type Grid, type Item, type Loc, type Mode } from "./types";

export type JobItem = { barcode: string; name: string; dims: Dims | null; weight: number | null };
export type Job = {
  id: string;
  kind: "store" | "retrieve";
  item: JobItem;
  location: Loc | null;
  isNew: boolean;
  status: "waiting" | "running" | "done" | "failed" | "cancelled";
  message?: string;
};
export type LogEntry = { t: number; tone: "ok" | "info" | "warn" | "err"; text: string };
export type Prompt = { title: string; text: string; action: string; auto: boolean; resolve: (go: boolean) => void };
export type Conn = { state: "connecting" | "ok" | "error"; message?: string };
export type Running = { cmd: Command; kind: "store" | "retrieve"; item: JobItem; started: number };

const SCALE_OCCUPIED_G = 10;
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "error", "rejected", "aborted"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let jobSeq = 0;
// localStorage can throw (e.g. in an iframe on another site with strict privacy settings): settings just aren't kept
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* not kept */
    }
  },
};

export default function App() {
  const [mode, setModeState] = useState<Mode>(() => (api.STATIC ? "mock" : (store.get("os.mode") as Mode) || "mock"));
  const [device, setDevice] = useState("");
  const [simOnly, setSimOnly] = useState(false);
  const [welcomeClosed, setWelcomeClosed] = useState(() => store.get("os.welcomeClosed") === "1");
  const [conn, setConn] = useState<Conn>({ state: "connecting" });
  const [features, setFeatures] = useState<api.Features | null>(null);
  const [grid, setGrid] = useState<Grid | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [simIo, setSimIo] = useState<{ occupied: boolean; barcode: string | null }>({ occupied: false, barcode: null });
  const [liveIo, setLiveIo] = useState<{ occupied: boolean; barcode: string | null }>({ occupied: false, barcode: null });
  const [grams, setGrams] = useState<number | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [paused, setPaused] = useState<string | null>(null);
  const [running, setRunning] = useState<Running | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  const [tab, setTab] = useState<"store" | "inventory" | "activity">("inventory");
  const [pickDims, setPickDims] = useState<Dims | null>(null);
  const [picked, setPicked] = useState<Loc | null>(null);
  const [autoPrompts, setAutoPrompts] = useState(true);
  const [simLayout, setSimLayout] = useState("");
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [dim3, setDim3State] = useState(() => store.get("os.view") === "3d");
  const setDim3 = (v: boolean) => {
    store.set("os.view", v ? "3d" : "2d");
    setDim3State(v);
  };
  const [speed, setSpeed] = useState(1);
  const [, tick] = useState(0);

  // refs so the async job runner always sees the latest state
  const R = useRef({ mode, items, simIo, liveIo, jobs, autoPrompts, speed, paused, grams });
  R.current = { mode, items, simIo, liveIo, jobs, autoPrompts, speed, paused, grams };
  const runnerActive = useRef(false);
  const cancelAll = useRef(false);

  const addLog = useCallback((tone: LogEntry["tone"], text: string) => setLog((l) => [{ t: Date.now(), tone, text }, ...l].slice(0, 300)), []);

  // ---- connection + polling -------------------------------------------------------------------
  const refresh = useCallback(async (m: Mode = R.current.mode) => {
    const [g, it] = await Promise.all([api.getGrid(m), api.getItems(m)]);
    if (m !== R.current.mode) return;
    setGrid(g);
    setItems(it);
    if (m === "mock") {
      const st = await api.getSimStatus();
      setSimIo({ occupied: !!st?.io_box?.occupied, barcode: st?.io_box?.barcode ?? null });
      setSimLayout(String(st?.layout_source ?? ""));
    }
  }, []);

  useEffect(() => {
    api.getServerConfig()
      .then((c) => {
        setDevice(c.device);
        setSimOnly(c.simOnly);
        if (c.simOnly) setModeState("mock"); // a public link: no live device
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let stop = false;
    setConn({ state: "connecting" });
    setGrid(null);
    setItems([]);
    setFeatures(null);
    setGrams(null);
    setSelected(new Set());
    api
      .detectFeatures(mode)
      .then((f) => !stop && setFeatures(f))
      .catch(() => !stop && setFeatures({ rename: null, remove: null, scale: true, acknowledge: true, title: "OpenShelf" }));
    (async () => {
      let fails = 0, loaded = false;
      while (!stop) {
        try {
          await refresh(mode);
          if (!stop) setConn({ state: "ok" });
          fails = 0;
          loaded = true;
        } catch (e: any) {
          fails++;
          if (!stop && (fails > 1 || !loaded)) setConn({ state: "error", message: e?.message ?? String(e) });
        }
        await sleep(mode === "mock" ? 700 : 2000);
      }
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, device]);

  // the scale (input box weight)
  useEffect(() => {
    if (!features?.scale) return;
    let stop = false;
    (async () => {
      while (!stop) {
        try {
          const g = await api.getScale(mode);
          if (!stop) setGrams(g);
        } catch {
          if (!stop) setGrams(null);
        }
        await sleep(mode === "mock" ? 900 : 3000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [mode, features]);

  // re-render while a command runs so the live-mode motion estimate moves on
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((x) => x + 1), 400);
    return () => clearInterval(t);
  }, [running]);

  // leaving the Store tab drops the cell being chosen
  useEffect(() => {
    if (tab !== "store") {
      setPicked(null);
      setPickDims(null);
    }
  }, [tab]);

  const setMode = (m: Mode) => {
    if (runnerActive.current) {
      addLog("warn", "Finish or cancel the queue before switching.");
      return;
    }
    store.set("os.mode", m);
    setModeState(m);
    setJobs([]);
    setPaused(null);
    addLog("info", m === "mock" ? "Switched to the simulator." : `Switched to the live device${device ? ` (${device})` : ""}.`);
  };

  useEffect(() => {
    api.getSnapshotInfo().then((i) => setLastSync(i.exists ? i.taken_at ?? "yes" : null)).catch(() => {});
  }, []);

  /** Save the connected machine's layout and inventory (read-only) for the simulator and for layout updates. */
  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = await api.syncDevice();
      setLastSync(r.taken_at);
      const s = r.summary;
      addLog("ok", `Synced ${s.shelves} shelves, ${s.cells} cells and ${s.items} items (${s.stored} stored) → ${r.latest}. The simulator now mirrors this machine.`);
      if (s.empty_shelves.length) addLog("warn", `Not stocked yet: ${s.empty_shelves.join(", ")}.`);
      else addLog("ok", "Every shelf has something on it.");
      setTab("activity");
    } catch (e: any) {
      addLog("err", `Sync failed: ${e.message}`);
      setTab("activity");
    } finally {
      setSyncing(false);
    }
  };

  const connectDevice = async (addr: string) => {
    const d = await api.setDeviceConfig(addr);
    setDevice(d);
    addLog("info", `Device address set to ${d || "(none)"}.`);
    if (mode !== "device") setMode("device");
  };

  // ---- the input box --------------------------------------------------------------------------
  const io = mode === "mock" ? simIo : liveIo;
  const ioItem = io.barcode ? items.find((i) => i.barcode === io.barcode) ?? null : null;

  const takeOut = useCallback(async () => {
    if (R.current.mode === "mock") {
      await api.simClear();
      setSimIo({ occupied: false, barcode: null });
    } else setLiveIo({ occupied: false, barcode: null });
  }, []);

  /** Ask the person to do something at the cabinet. In the simulator with auto-play on, it goes ahead by itself. */
  const ask = useCallback((title: string, text: string, action: string) => {
    return new Promise<boolean>((resolve) => {
      const auto = R.current.mode === "mock" && R.current.autoPrompts;
      let done = false;
      const finish = (go: boolean) => {
        if (done) return;
        done = true;
        setPrompt(null);
        resolve(go);
      };
      setPrompt({ title, text, action, auto, resolve: finish });
      if (auto) setTimeout(() => finish(true), 1400 / Math.max(R.current.speed, 0.5));
    });
  }, []);

  // ---- the job runner ---------------------------------------------------------------------------
  const updateJob = (id: string, patch: Partial<Job>) => setJobs((js) => js.map((j) => (j.id === id ? { ...j, ...patch } : j)));

  const waitCommand = useCallback(async (cmd: Command, kind: "store" | "retrieve", item: JobItem): Promise<Command> => {
    const m = R.current.mode;
    const started = Date.now();
    let cur = cmd;
    let warnedAck = false;
    setRunning({ cmd: cur, kind, item, started });
    while (!TERMINAL.has(cur.status)) {
      await sleep(m === "mock" ? 350 : 1000);
      try {
        cur = await api.getCommand(m, cmd.id);
      } catch (e: any) {
        if (Date.now() - started > 15 * 60_000) throw e;
        continue; // a missed poll: keep waiting
      }
      setRunning({ cmd: cur, kind, item, started });
      if (cur.status === "awaiting_ack" && !warnedAck) {
        warnedAck = true;
        addLog("err", "Safety stop: the robot is waiting for someone at the cabinet.");
      }
      if (Date.now() - started > 15 * 60_000) throw new Error("not finished after 15 minutes: look at the cabinet");
    }
    setRunning(null);
    return cur;
  }, [addLog]);

  const runJob = useCallback(async (job: Job): Promise<boolean> => {
    const m = R.current.mode;
    const nice = job.item.name;
    updateJob(job.id, { status: "running", message: undefined });

    // anything in the input box has to go first, except the item we are about to store
    const curIo = m === "mock" ? R.current.simIo : R.current.liveIo;
    if (curIo.occupied && !(job.kind === "store" && curIo.barcode === job.item.barcode)) {
      const what = R.current.items.find((i) => i.barcode === curIo.barcode)?.name ?? "the item";
      const go = await ask("Empty the input box", `Take ${what} out of the input box.`, "It's out");
      if (!go) return false;
      await takeOut();
    } else if (m === "device" && job.kind === "retrieve" && (R.current.grams ?? 0) > SCALE_OCCUPIED_G) {
      // the cabinet refuses a retrieve while its scale reads occupied (its scale may also not return to zero)
      const go = await ask("Check the input box", `The input box scale reads ${Math.round(R.current.grams!)} g. Make sure the box is empty, then carry on.`, "It's empty");
      if (!go) return false;
    }

    if (job.kind === "store") {
      if (job.isNew) {
        try {
          await api.createItem(m, job.item.barcode, job.item.name, job.item.dims!);
          addLog("info", `Created the record for ${nice} (barcode ${job.item.barcode}).`);
        } catch (e: any) {
          if (!(e instanceof api.ApiError && e.status === 409)) throw e;
        }
        job.isNew = false;
        updateJob(job.id, { isNew: false });
      }
      const io2 = m === "mock" ? R.current.simIo : R.current.liveIo;
      if (!(io2.occupied && io2.barcode === job.item.barcode)) {
        const go = await ask("Load the input box", `Put ${nice} in the input box${job.location ? `. It goes to ${locLabel(job.location)}` : ""}.`, "It's in, store it");
        if (!go) return false;
        if (m === "mock") {
          await api.simPlace(job.item.barcode, job.item.weight ?? undefined);
          setSimIo({ occupied: true, barcode: job.item.barcode });
        } else setLiveIo({ occupied: true, barcode: job.item.barcode });
      }
      const cmd = await api.sendCommand(m, "store_item", job.item, job.location);
      addLog("info", `Storing ${nice}${job.location ? ` into ${locLabel(job.location)}` : ""}…`);
      const done = await waitCommand(cmd, "store", job.item);
      if (done.status !== "succeeded") throw new Error(done.error || `the cabinet says ${done.status}`);
      if (m === "device") setLiveIo({ occupied: false, barcode: null });
      await refresh(m).catch(() => {});
      const where = done.location ?? R.current.items.find((i) => i.barcode === job.item.barcode)?.locations[0] ?? null;
      addLog("ok", `Stored ${nice}${where ? ` in ${locLabel(where)}` : ""}.`);
      if (job.location && where && locKey(where) !== locKey(job.location)) {
        addLog("warn", `The cabinet chose ${locLabel(where)} instead of the requested ${locLabel(job.location)}.`);
      }
    } else {
      const it = R.current.items.find((i) => i.barcode === job.item.barcode);
      const loc = job.location ?? it?.locations[0] ?? null;
      const cmd = await api.sendCommand(m, "retrieve_item", { ...job.item }, loc);
      addLog("info", `Retrieving ${nice}${loc ? ` from ${locLabel(loc)}` : ""}…`);
      const done = await waitCommand(cmd, "retrieve", job.item);
      if (done.status !== "succeeded") throw new Error(done.error || `the cabinet says ${done.status}`);
      if (m === "device") setLiveIo({ occupied: true, barcode: job.item.barcode });
      await refresh(m).catch(() => {});
      const w = api.scaleGrams(done.result?.weight ?? done.result);
      addLog("ok", `${nice} is in the input box${w ? ` (${Math.round(w)} g)` : ""}.`);
      if (m === "device" && !w) addLog("warn", "No weight was reported: check the box actually left its cell.");
    }
    return true;
  }, [addLog, ask, refresh, takeOut, waitCommand]);

  const runQueue = useCallback(async () => {
    if (runnerActive.current) return;
    runnerActive.current = true;
    cancelAll.current = false;
    setPaused(null);
    try {
      for (;;) {
        if (cancelAll.current) break;
        const next = R.current.jobs.find((j) => j.status === "waiting");
        if (!next) break;
        try {
          const ok = await runJob(next);
          if (!ok) {
            updateJob(next.id, { status: "cancelled" });
            setJobs((js) => js.map((j) => (j.status === "waiting" ? { ...j, status: "cancelled" } : j)));
            addLog("warn", "Queue cancelled.");
            break;
          }
          updateJob(next.id, { status: "done" });
          await sleep(150);
        } catch (e: any) {
          setRunning(null);
          const msg = e?.message ?? String(e);
          updateJob(next.id, { status: "failed", message: msg });
          addLog("err", `${next.kind === "store" ? "Store" : "Retrieve"} of ${next.item.name} failed: ${msg}`);
          if (R.current.jobs.some((j) => j.status === "waiting")) setPaused(`Stopped after an error. Check the cabinet, then continue or clear the queue.`);
          break;
        }
      }
    } finally {
      runnerActive.current = false;
      setRunning(null);
      refresh().catch(() => {});
    }
  }, [addLog, refresh, runJob]);

  // start the runner whenever there is waiting work and it is not paused
  useEffect(() => {
    if (!paused && !runnerActive.current && jobs.some((j) => j.status === "waiting")) runQueue();
  }, [jobs, paused, runQueue]);

  const enqueue = (newJobs: Job[]) => {
    setJobs((js) => [...js.filter((j) => j.status === "waiting" || j.status === "running"), ...newJobs]);
  };

  // ---- actions from the panels ------------------------------------------------------------------
  const storeRequest = (r: StoreRequest) => {
    const add: Job[] = r.items.map((it, i) => ({
      id: `j${++jobSeq}`,
      kind: "store",
      item: { barcode: it.barcode, name: it.name, dims: r.dims, weight: r.weight },
      location: i === 0 ? r.location : null,
      isNew: it.isNew,
      status: "waiting",
    }));
    enqueue(add);
    setPicked(null);
    setPickDims(null);
    addLog("info", `Queued ${add.length} to store.`);
  };

  const retrieve = (barcodes: string[]) => {
    const list = barcodes.map((b) => items.find((i) => i.barcode === b)).filter((i): i is Item => !!i && i.locations.length > 0);
    if (!list.length) return;
    const already = new Set(jobs.filter((j) => j.status === "waiting" || j.status === "running").map((j) => j.item.barcode));
    const add: Job[] = list
      .filter((i) => !already.has(i.barcode))
      .map((i) => ({ id: `j${++jobSeq}`, kind: "retrieve", item: { barcode: i.barcode, name: i.name, dims: i.dims, weight: i.weight }, location: i.locations[0], isNew: false, status: "waiting" }));
    enqueue(add);
    setSelected(new Set());
    addLog("info", `Queued ${add.length} to retrieve.`);
  };

  const rename = async (barcode: string, name: string) => {
    if (!features) return;
    try {
      await api.renameItem(mode, features, barcode, name);
      addLog("ok", `Renamed to ${name}.`);
      await refresh();
    } catch (e: any) {
      addLog("err", `Rename failed: ${e.message}`);
      throw e;
    }
  };

  const remove = async (barcode: string) => {
    if (!features) return;
    const it = items.find((i) => i.barcode === barcode);
    try {
      await api.removeItem(mode, features, barcode);
      addLog("ok", `Deleted the record for ${it?.name ?? barcode}.`);
      await refresh();
    } catch (e: any) {
      addLog("err", `Delete failed: ${e.message}`);
    }
  };

  const toggleSelect = (b: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(b)) n.delete(b);
      else n.add(b);
      return n;
    });

  const onCellClick = (c: Cell) => {
    if (pickDims !== null) {
      setPicked({ side: c.side, shelf_idx: c.shelf_idx, cell_idx: c.cell_idx });
      return;
    }
    setTab("store");
    setPicked({ side: c.side, shelf_idx: c.shelf_idx, cell_idx: c.cell_idx });
  };

  const cancelQueue = () => {
    cancelAll.current = true;
    prompt?.resolve(false);
    setJobs((js) => js.map((j) => (j.status === "waiting" ? { ...j, status: "cancelled" } : j)));
    setPaused(null);
  };

  // ---- the carriage -----------------------------------------------------------------------------
  const motion: Motion = (() => {
    if (!running) return { stage: "home", loc: null, payload: null, busy: false };
    const { cmd, kind, item } = running;
    let stage = cmd.stage;
    if (!stage) {
      // the real cabinet doesn't report a phase: estimate it from the time since the command started
      const t = (Date.now() - running.started) / 1000;
      if (cmd.status === "queued") stage = "home";
      else if (kind === "store") stage = t < 4 ? "io" : t < 9 ? "travel_cell" : "cell";
      else stage = t < 5 ? "travel_cell" : t < 9 ? "cell" : t < 14 ? "travel_io" : "io";
    }
    const loc = cmd.location ?? items.find((i) => i.barcode === item.barcode)?.locations[0] ?? null;
    const carrying = kind === "store" ? stage === "travel_cell" || stage === "cell" : stage === "travel_io" || (stage === "io" && !io.occupied);
    return { stage, loc, busy: true, payload: carrying ? { kind: kindOf(item.name, item.dims), label: shortLabel(item.name) } : null };
  })();

  const busyText = running ? running.cmd.phase || (running.cmd.status === "queued" ? "Queued" : running.kind === "store" ? "Storing…" : "Retrieving…") : null;
  const stats = useMemo(() => {
    const shelfList = grid ? [...grid.front_module, ...grid.back_module] : [];
    const cells = shelfList.flatMap((s) => s.cells);
    const used = new Set(items.flatMap((i) => i.locations.map(locKey)));
    return {
      stored: items.filter((i) => i.locations.length).length,
      records: items.length,
      free: cells.filter((c) => c.status === "available" && !used.has(locKey(c))).length,
      total: cells.length,
      off: cells.filter((c) => c.status === "disabled" || c.status === "blocked").length,
      shelves: shelfList.length,
      stockedShelves: shelfList.filter((sh) => sh.cells.some((c) => used.has(locKey(c)))).length,
    };
  }, [grid, items]);

  const ackCmd = running?.cmd.status === "awaiting_ack";

  return (
    <div className="app">
      <Header
        mode={mode}
        setMode={setMode}
        simOnly={simOnly}
        device={device}
        connectDevice={connectDevice}
        onSync={syncNow}
        syncing={syncing}
        lastSync={lastSync}
        simLayout={simLayout}
        conn={conn}
        busyText={busyText}
        waiting={!!prompt}
        speed={speed}
        setSpeed={(s) => {
          setSpeed(s);
          api.simSpeed(s).catch(() => {});
        }}
        autoPrompts={autoPrompts}
        setAutoPrompts={setAutoPrompts}
        reset={async () => {
          if (runnerActive.current) return addLog("warn", "Finish or cancel the queue first.");
          await api.simReset();
          setJobs([]);
          setSelected(new Set());
          await refresh();
          addLog("info", "Simulator reset.");
        }}
      />
      <main className="main">
        <section className="viewer">
          <div className="viewer-head">
            <div className="stats">
              <Stat n={stats.stored} label="stored" />
              <Stat n={stats.free} label="free cells" />
              <Stat n={stats.total} label="cells" />
              {stats.off > 0 && <Stat n={stats.off} label="out of use" />}
              <Stat n={`${stats.stockedShelves}/${stats.shelves}`} label="shelves stocked" warn={stats.shelves > 0 && stats.stockedShelves < stats.shelves} />
            </div>
            <div className="seg seg-sm" role="tablist" aria-label="View">
              <button className={!dim3 ? "on" : ""} onClick={() => setDim3(false)}>2D</button>
              <button className={dim3 ? "on" : ""} onClick={() => setDim3(true)}>3D</button>
            </div>
            <div className="legend">
              {(["tips", "plate", "deep", "reservoir"] as const).map((k) => (
                <span key={k} className={`lg lg-${k}`}>{{ tips: "Tip box", plate: "Plate", deep: "Deep plate", reservoir: "Reservoir" }[k]}</span>
              ))}
            </div>
          </div>
          {conn.state === "error" && !grid ? (
            <div className="cab-empty err">
              <b>Can't read the cabinet</b>
              <span>{conn.message}</span>
              {mode === "device" && <span className="sub">Check you're on the same Wi-Fi as the OpenShelf and the address is right.</span>}
            </div>
          ) : (
            <CabinetView
              dim3={dim3}
              props={{
                grid,
                items,
                selected,
                hover,
                setHover,
                onItemClick: (it) => toggleSelect(it.barcode),
                onCellClick,
                pick: pickDims ? { dims: pickDims } : null,
                picked,
                io: { occupied: io.occupied, item: ioItem, grams },
                motion,
              }}
            />
          )}
          <div className="viewer-foot">
            Click items to select them · click an empty cell to store there
            {selected.size > 0 && (
              <span className="sel-inline">
                {selected.size} selected
                <button className="btn primary sm" onClick={() => retrieve([...selected])}>Retrieve</button>
                <button className="btn ghost sm" onClick={() => setSelected(new Set())}>Clear</button>
              </span>
            )}
          </div>
        </section>

        <aside className="side">
          {simOnly && !welcomeClosed && (
            <WelcomeCard
              onClose={() => {
                store.set("os.welcomeClosed", "1");
                setWelcomeClosed(true);
              }}
            />
          )}
          {ackCmd && <SafetyCard canAck={!!features?.acknowledge} onAck={() => api.acknowledge(mode).then(() => addLog("info", "Acknowledged: the robot carries on.")).catch((e) => addLog("err", `Acknowledge failed: ${e.message}`))} />}
          {prompt && <PromptCard prompt={prompt} onCancel={cancelQueue} />}
          <QueueCard
            jobs={jobs}
            running={running}
            paused={paused}
            onResume={() => {
              setJobs((js) => js.map((j) => (j.status === "failed" ? { ...j, status: "cancelled" } : j)));
              setPaused(null);
            }}
            onRetry={() => {
              setJobs((js) => js.map((j) => (j.status === "failed" ? { ...j, status: "waiting", message: undefined } : j)));
              setPaused(null);
            }}
            onCancel={cancelQueue}
            onClear={() => setJobs((js) => js.filter((j) => j.status === "waiting" || j.status === "running"))}
            io={{ occupied: io.occupied, name: ioItem?.name ?? null }}
            onTakeOut={() => takeOut().then(() => addLog("info", "Input box emptied."))}
            idle={!runnerActive.current}
          />

          <div className="tabs">
            <button className={tab === "inventory" ? "on" : ""} onClick={() => setTab("inventory")}>
              Inventory <span className="count">{stats.records}</span>
            </button>
            <button className={tab === "store" ? "on" : ""} onClick={() => setTab("store")}>Store</button>
            <button className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")}>
              Activity {log.length > 0 && <span className="count">{log.length}</span>}
            </button>
          </div>

          {tab === "store" && (
            <StorePanel
              mode={mode}
              items={items}
              grid={grid}
              picked={picked}
              setPicked={setPicked}
              setPickDims={setPickDims}
              onStore={storeRequest}
              queuedNames={jobs.filter((j) => j.status === "waiting" || j.status === "running").map((j) => j.item.name)}
            />
          )}
          {tab === "inventory" && (
            <InventoryPanel
              items={items}
              selected={selected}
              toggle={(b) => toggleSelect(b)}
              setSelected={setSelected}
              hover={hover}
              setHover={setHover}
              onRetrieve={retrieve}
              onStoreAgain={(it) => {
                enqueue([{ id: `j${++jobSeq}`, kind: "store", item: { barcode: it.barcode, name: it.name, dims: it.dims, weight: it.weight }, location: null, isNew: false, status: "waiting" }]);
                addLog("info", `Queued ${it.name} to store again.`);
              }}
              canRename={!!features?.rename}
              canDelete={!!features?.remove}
              onRename={rename}
              onDelete={remove}
              busyBarcodes={new Set(jobs.filter((j) => j.status === "waiting" || j.status === "running").map((j) => j.item.barcode))}
              ioBarcode={io.barcode}
            />
          )}
          {tab === "activity" && <ActivityPanel log={log} onClear={() => setLog([])} />}
        </aside>
      </main>
    </div>
  );
}

function Stat({ n, label, warn }: { n: number | string; label: string; warn?: boolean }) {
  return (
    <div className={"stat" + (warn ? " stat-warn" : "")} title={warn ? "Some shelves are empty: stock every shelf before the demo" : undefined}>
      <b>{n}</b>
      <span>{label}</span>
    </div>
  );
}

function CabinetView({ dim3, props }: { dim3: boolean; props: ViewProps }) {
  if (!dim3) return <Cabinet {...props} />;
  return (
    <Suspense fallback={<div className="cab-empty">Loading 3D…</div>}>
      <Cabinet3D {...props} />
    </Suspense>
  );
}

import React, { useMemo, useRef, useState } from "react";
import { CAVITY, cabinetGeo, TOWER_W, type CellGeo, type ModuleGeo } from "./geometry";
import { fits, KIND_COLOR, KIND_HEIGHT, kindOf, labwareOf, type Kind } from "./labware";
import { dimsLabel, locKey, locLabel, type Cell, type Dims, type Grid, type Item, type Loc } from "./types";
import { Wordmark } from "./Wordmark";

// Front elevation of the OpenShelf, in millimetres: the control tower with the cavity (input box) on the left,
// the front module behind the glass, and the back module drawn beside it as seen from the aisle.
const MARGIN = 30;
const TOP = 88; // room for the titles
const GAP_MOD = 96; // between the front and back drawings
const FRAME = 12; // black frame around the storage

export type Motion = { stage: string; loc: Loc | null; payload: { kind: Kind; label: string } | null; busy: boolean };

export type ViewProps = {
  grid: Grid | null;
  items: Item[];
  selected: Set<string>;
  hover: string | null;
  setHover: (b: string | null) => void;
  onItemClick: (item: Item, e: React.MouseEvent | { metaKey?: boolean }) => void;
  onCellClick: (cell: Cell) => void;
  pick: { dims: Dims } | null; // choosing a cell for a store: highlight the free cells that fit
  picked: Loc | null;
  io: { occupied: boolean; item: Item | null; grams: number | null };
  motion: Motion;
};

type Box = { cell: Cell; x: number; y: number; w: number; h: number }; // SVG coordinates, y = top

export function shortLabel(name: string): string {
  const L = labwareOf(name);
  if (!L) return name;
  const short: Record<string, string> = {
    opentrons_flex_96_tiprack_1000ul: "Tips 1000",
    opentrons_flex_96_tiprack_200ul: "Tips 200",
    opentrons_flex_96_tiprack_50ul: "Tips 50",
    opentrons_flex_96_filtertiprack_1000ul: "Filter 1000",
    opentrons_flex_96_filtertiprack_200ul: "Filter 200",
    opentrons_flex_96_filtertiprack_50ul: "Filter 50",
    biorad_96_wellplate_200ul_pcr: "PCR",
    corning_96_wellplate_360ul_flat: "Flat 360",
    vwr_96_wellplate_2000ul: "Deep VWR",
    thermoscientificnunc_96_wellplate_2000ul: "Deep Nunc",
    nest_12_reservoir_22ml: "Res 12",
    nalgene_1_reservoir_300ml: "Res 300",
    ils_24_wellplate_10000ul: "24-well",
  };
  const rest = name.slice(L.load.length).replace(/^[\s_\-#.(/:]+/, "").replace(/\)$/, "");
  return (short[L.load] ?? L.title) + (rest ? ` ${rest}` : "");
}

/** State shared by both views: which item sits in which cell, and how each cell should look. */
export function useCellState(p: ViewProps) {
  const byLoc = useMemo(() => {
    const m = new Map<string, Item>();
    for (const it of p.items) for (const l of it.locations) m.set(locKey(l), it);
    return m;
  }, [p.items]);
  const cellState = (c: Cell) => {
    const key = locKey(c);
    const item = byLoc.get(key);
    const disabled = c.status === "disabled" || c.status === "maintenance" || c.status === "blocked";
    const occupiedUnknown = !item && c.status === "occupied";
    const free = !item && !disabled && !occupiedUnknown;
    const fitsPick = !!(p.pick && free && fits(p.pick.dims, c.dims));
    const isPicked = !!(p.picked && locKey(p.picked) === key);
    return {
      key, item, disabled, occupiedUnknown, free, fitsPick, isPicked,
      dim: !!(p.pick && !fitsPick && !isPicked),
      sel: !!(item && p.selected.has(item.barcode)),
      hov: !!(item && p.hover === item.barcode),
      isTarget: !!(p.motion.busy && p.motion.loc && locKey(p.motion.loc) === key),
      tip: item
        ? [item.name, locLabel(c), `Box ${dimsLabel(item.dims)} mm${item.weight ? ` · ${Math.round(item.weight)} g` : ""}`, `Barcode ${item.barcode}`]
        : [locLabel(c), `Cell ${dimsLabel(c.dims)} mm`, disabled ? "Out of use" : occupiedUnknown ? "Occupied (no item record)" : p.pick ? (fitsPick ? "Click to store here" : "Doesn't fit") : "Empty · click to store here"],
    };
  };
  return { byLoc, cellState };
}

export default function Cabinet(p: ViewProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  const { byLoc, cellState } = useCellState(p);

  const geo = useMemo(() => {
    if (!p.grid) return null;
    const g = cabinetGeo(p.grid);
    const towerX = MARGIN;
    const frontX = towerX + TOWER_W;
    const backX = frontX + g.width + GAP_MOD;
    const baseY = TOP + g.height;
    const width = backX + g.width + MARGIN + 30;
    const box = (x0: number) => (c: CellGeo): Box => ({ cell: c.cell, x: x0 + c.x, y: baseY - c.y - c.h, w: c.w, h: c.h });
    const front = g.front.cells.map(box(frontX));
    const back = g.back.cells.map(box(backX));
    const cellAt = new Map<string, Box>();
    for (const b of [...front, ...back]) cellAt.set(locKey(b.cell), b);
    const cavFloor = baseY - g.cavityY;
    const cavity = { x: towerX + (TOWER_W - CAVITY.w) / 2, y: cavFloor - CAVITY.h, w: CAVITY.w, h: CAVITY.h, floor: cavFloor };
    return { g, towerX, frontX, backX, baseY, width, height: baseY + 40, front, back, cellAt, cavity };
  }, [p.grid]);

  if (!geo || !p.grid) return <div className="cab-empty">Reading the cabinet…</div>;

  const showTip = (e: React.MouseEvent, lines: string[]) => {
    const r = wrap.current!.getBoundingClientRect();
    setTip({ x: e.clientX - r.left, y: e.clientY - r.top, lines });
  };

  // where the gantry's tool is
  const cav = geo.cavity;
  const home = { x: geo.frontX + 70, y: cav.floor - 70 };
  let target = home;
  const tb = p.motion.loc ? geo.cellAt.get(locKey(p.motion.loc)) : undefined;
  if (p.motion.stage === "io") target = { x: cav.x + cav.w / 2, y: cav.floor - 8 };
  else if ((p.motion.stage === "travel_cell" || p.motion.stage === "cell") && tb) target = { x: tb.x + tb.w / 2, y: tb.y + tb.h - 4 };
  else if (p.motion.stage === "travel_io") target = { x: cav.x + cav.w / 2, y: cav.floor - 40 };

  const renderCell = (b: Box) => {
    const s = cellState(b.cell);
    const c = b.cell;
    return (
      <g
        key={s.key}
        className={"cell" + (s.free ? " free" : "") + (s.item ? " has-item" : "")}
        opacity={s.dim ? 0.35 : 1}
        onMouseMove={(e) => showTip(e, s.tip)}
        onMouseEnter={() => s.item && p.setHover(s.item.barcode)}
        onMouseLeave={() => {
          setTip(null);
          if (s.item) p.setHover(null);
        }}
        onClick={(e) => (s.item ? p.onItemClick(s.item, e) : !s.disabled && !s.occupiedUnknown && p.onCellClick(c))}
        style={{ cursor: s.disabled || s.occupiedUnknown ? "not-allowed" : "pointer" }}
      >
        <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} className="cell-bg"
          fill={s.disabled ? "url(#hatch)" : s.fitsPick ? "#E1F3E9" : "#ffffff"}
          stroke={s.isPicked || s.sel ? "#2549ED" : s.isTarget ? "#FFC900" : s.fitsPick ? "#06934A" : "#E6E1DF"}
          strokeWidth={s.isPicked || s.sel || s.isTarget ? 3 : s.fitsPick ? 2 : 1}
          strokeDasharray={s.fitsPick && !s.isPicked ? "6 4" : undefined} />
        {s.item && <ItemShape item={s.item} b={b} highlight={s.sel || s.hov} />}
        {s.occupiedUnknown && (
          <g>
            <rect x={b.x + 8} y={b.y + b.h - Math.min(b.h - 10, 40) - 4} width={b.w - 16} height={Math.min(b.h - 10, 40)} rx={4} fill="#d0d0d0" />
            <text x={b.x + b.w / 2} y={b.y + b.h - 18} textAnchor="middle" fontSize={16} fill="#fff" fontWeight={700}>?</text>
          </g>
        )}
        {s.disabled && (
          <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 4} textAnchor="middle" fontSize={11} fill="#A39D9A" fontWeight={700} letterSpacing={1}>OUT OF USE</text>
        )}
        {s.isPicked && (
          <g pointerEvents="none">
            <rect x={b.x + 6} y={b.y + 6} width={b.w - 12} height={b.h - 12} rx={4} fill="rgba(37,73,237,.08)" stroke="#2549ED" strokeDasharray="5 4" />
            <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 5} textAnchor="middle" fontSize={14} fill="#2549ED" fontWeight={700} letterSpacing={1.5}>HERE</text>
          </g>
        )}
        {s.sel && (
          <g pointerEvents="none">
            <circle cx={b.x + b.w - 11} cy={b.y + 11} r={8} fill="#2549ED" />
            <path d={`M${b.x + b.w - 15} ${b.y + 11} l3 3 l5 -6`} stroke="#fff" strokeWidth={2} fill="none" strokeLinecap="round" />
          </g>
        )}
        <text x={b.x + 5} y={b.y + 13} fontSize={11} fill="#A39D9A" fontWeight={600} pointerEvents="none">{c.cell_idx}</text>
      </g>
    );
  };

  const storage = (m: ModuleGeo, x0: number, boxes: Box[], title: string, sub: string) => (
    <g key={m.side}>
      <text x={x0} y={TOP - 46} fontSize={26} fontWeight={700} fill="#000000" letterSpacing={-0.6}>{title}</text>
      <text x={x0} y={TOP - 24} fontSize={15} fill="#5F5A58">{sub}</text>
      {/* black frame, lit interior */}
      <rect x={x0 - FRAME} y={TOP - FRAME} width={m.width + FRAME * 2} height={geo.g.height + FRAME * 2} rx={14} fill="#111" />
      <rect x={x0} y={TOP} width={m.width} height={geo.g.height} rx={6} fill="url(#lit)" />
      {m.shelves.map((s) => (
        <g key={s.idx}>
          <rect x={x0 + 4} y={geo.baseY - s.y + 2} width={m.width - 8} height={7} rx={2} fill="#1a1a1a" />
          <text x={x0 + m.width + FRAME + 8} y={geo.baseY - s.y - s.h / 2 + 5} fontSize={13} fill="#A39D9A" fontWeight={700}>S{s.idx}</text>
        </g>
      ))}
      {boxes.map(renderCell)}
    </g>
  );

  const ioItem = p.io.item;
  const ioKind = ioItem ? kindOf(ioItem.name, ioItem.dims) : "other";

  return (
    <div className="cab-wrap" ref={wrap}>
      <svg viewBox={`0 0 ${geo.width} ${geo.height}`} className="cab-svg" preserveAspectRatio="xMidYMid meet">
        <defs>
          <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" fill="#F4F0EE" />
            <line x1="0" y1="0" x2="0" y2="8" stroke="#E6E1DF" strokeWidth="3" />
          </pattern>
          <linearGradient id="lit" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset="1" stopColor="#F4F0EE" />
          </linearGradient>
          <linearGradient id="tower" x1="0" x2="1">
            <stop offset="0" stopColor="#0c0c0c" />
            <stop offset=".6" stopColor="#1b1b1b" />
            <stop offset="1" stopColor="#101010" />
          </linearGradient>
          <linearGradient id="cavityglow" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#050505" />
            <stop offset=".75" stopColor="#0b130e" />
            <stop offset="1" stopColor="#123a22" />
          </linearGradient>
          <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
            <feDropShadow dx="0" dy="4" stdDeviation="5" floodOpacity=".35" />
          </filter>
          <filter id="glow" x="-50%" y="-200%" width="200%" height="500%">
            <feGaussianBlur stdDeviation="4" />
          </filter>
        </defs>

        <rect x={MARGIN - 6} y={geo.baseY + FRAME + 4} width={geo.backX + geo.g.width - MARGIN + 18} height={8} rx={4} fill="rgba(0,0,0,.08)" />

        {/* the control tower: e-stop, touchscreen, scanner, and the cavity */}
        <g>
          <Wordmark color="#000000" className="" x={geo.towerX} y={TOP - 68} height={27} />
          <rect x={geo.towerX - FRAME} y={TOP - FRAME} width={TOWER_W + FRAME} height={geo.g.height + FRAME * 2} rx={14} fill="url(#tower)" />
          <circle cx={geo.towerX + 38} cy={TOP + 40} r={17} fill="#FFC900" />
          <circle cx={geo.towerX + 38} cy={TOP + 40} r={11} fill="#FF2424" />
          {/* touchscreen */}
          <rect x={geo.towerX + 22} y={cav.y - 196} width={TOWER_W - 44} height={118} rx={8} fill="#050505" stroke="#2a2a2a" />
          <rect x={geo.towerX + 32} y={cav.y - 186} width={TOWER_W - 64} height={98} rx={4} fill="#0d1117" />
          <rect x={geo.towerX + 40} y={cav.y - 178} width={18} height={10} rx={2} fill="#22c55e" opacity={0.85} />
          {[0, 1, 2, 3, 4].map((i) => (
            <rect key={i} x={geo.towerX + 40} y={cav.y - 160 + i * 14} width={(TOWER_W - 90) * (0.9 - i * 0.12)} height={4} rx={2} fill="#ffffff" opacity={0.22} />
          ))}
          {/* scanner */}
          <rect x={geo.towerX + 8} y={cav.y - 150} width={12} height={40} rx={3} fill="#1f1f1f" stroke="#2e2e2e" />
          <circle cx={geo.towerX + 14} cy={cav.y - 120} r={2.5} fill="#22c55e" />
          {/* the cavity */}
          <rect x={cav.x - 8} y={cav.y - 8} width={cav.w + 16} height={cav.h + 16} rx={10} fill="#1d1d1d" stroke="#2c2c2c" />
          <rect x={cav.x} y={cav.y} width={cav.w} height={cav.h} rx={6} fill="url(#cavityglow)" />
          <rect x={cav.x + 10} y={cav.floor - 7} width={cav.w - 20} height={4} rx={2} fill="#22c55e" filter="url(#glow)" opacity={0.9} />
          <rect x={cav.x + 10} y={cav.floor - 6} width={cav.w - 20} height={2.5} rx={1.2} fill="#4ade80" />
          {p.io.occupied && (
            <g
              onMouseMove={(e) => showTip(e, ioItem ? [ioItem.name, "In the cavity (input box)", ...(p.io.grams !== null ? [`Scale ${p.io.grams.toFixed(0)} g`] : [])] : ["Something is in the cavity"])}
              onMouseLeave={() => setTip(null)}
            >
              <ObjectDraw kind={ioKind} x={cav.x + 28} y={cav.floor - 8} w={cav.w - 56} h={Math.min(KIND_HEIGHT[ioKind] * 0.9, cav.h - 24)} col={KIND_COLOR[ioKind]} />
            </g>
          )}
          <text x={cav.x + cav.w / 2} y={cav.floor + 32} textAnchor="middle" fontSize={13} fontWeight={700} fill="#ffffff" letterSpacing={1.4}>INPUT BOX</text>
          <text x={cav.x + cav.w / 2} y={cav.floor + 52} textAnchor="middle" fontSize={14} fill={p.io.occupied || (p.io.grams ?? 0) > 10 ? "#4ade80" : "#8a8a8a"} fontWeight={600}>
            {p.io.occupied ? (ioItem ? shortLabel(ioItem.name) : "occupied") : "empty"}
            {p.io.grams !== null ? ` · ${Math.max(0, p.io.grams).toFixed(0)} g` : ""}
          </text>
        </g>

        {storage(geo.g.front, geo.frontX, geo.front, "Front module", `${countStored(geo.front, byLoc)} stored · behind the glass`)}
        {storage(geo.g.back, geo.backX, geo.back, "Back module", `${countStored(geo.back, byLoc)} stored · across the aisle`)}

        {/* gantry: a beam at the tool's height, and the tool */}
        <g className="carriage" style={{ transform: `translate(0px, ${target.y}px)` }} pointerEvents="none">
          <rect x={MARGIN - 6} y={-2} width={geo.backX + geo.g.width - MARGIN + 18} height={4} rx={2} fill={p.motion.busy ? "rgba(255,201,0,.75)" : "rgba(160,160,160,.3)"} />
        </g>
        <g className="carriage" style={{ transform: `translate(${target.x}px, ${target.y}px)` }} filter="url(#shadow)" pointerEvents="none">
          {p.motion.payload && (
            <ObjectDraw kind={p.motion.payload.kind} x={-36} y={-6} w={72} h={Math.min(KIND_HEIGHT[p.motion.payload.kind] * 0.8, 80)} col={KIND_COLOR[p.motion.payload.kind]} />
          )}
          <rect x={-44} y={-4} width={88} height={12} rx={4} fill={p.motion.busy ? "#FFC900" : "#f2f2f2"} stroke="#0a0a0a" strokeWidth={1.5} />
          <rect x={-48} y={-12} width={7} height={22} rx={2} fill="#f2f2f2" stroke="#0a0a0a" strokeWidth={1.5} />
          <rect x={41} y={-12} width={7} height={22} rx={2} fill="#f2f2f2" stroke="#0a0a0a" strokeWidth={1.5} />
          <circle cx={0} cy={2} r={2.6} fill={p.motion.busy ? "#fff" : "#22c55e"} />
        </g>
      </svg>
      {tip && <Tip tip={tip} />}
    </div>
  );
}

const countStored = (boxes: Box[], byLoc: Map<string, Item>) => boxes.filter((b) => byLoc.has(locKey(b.cell))).length;

export function Tip({ tip }: { tip: { x: number; y: number; lines: string[] } }) {
  return (
    <div className="tip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
      {tip.lines.map((l, i) => (
        <div key={i} className={i === 0 ? "tip-title" : ""}>{l}</div>
      ))}
    </div>
  );
}

function ItemShape({ item, b, highlight }: { item: Item; b: Box; highlight: boolean }) {
  const kind = kindOf(item.name, item.dims);
  const col = KIND_COLOR[kind];
  const footprint = labwareOf(item.name) ? 85.5 : item.dims?.width ?? 80;
  const w = Math.min(b.w - 10, (b.w * footprint) / b.cell.dims.width - 6);
  const hMm = kind === "other" ? Math.min((item.dims?.height ?? 60) * 0.7, b.h - 30) : KIND_HEIGHT[kind];
  const h = Math.min(hMm, b.h - 26);
  const x = b.x + (b.w - w) / 2, bottom = b.y + b.h - 4;
  const label = shortLabel(item.name);
  const maxChars = Math.max(4, Math.floor(b.w / 8.4));
  return (
    <g>
      {highlight && <rect x={b.x + 2} y={b.y + 2} width={b.w - 4} height={b.h - 4} rx={4} fill={col.soft} />}
      <ObjectDraw kind={kind} x={x} y={bottom} w={w} h={h} col={col} />
      <text x={b.x + b.w / 2} y={Math.max(b.y + 30, bottom - h - 8)} textAnchor="middle" fontSize={14} fontWeight={600} fill="#000000" pointerEvents="none">
        {label.length > maxChars ? label.slice(0, maxChars - 1) + "…" : label}
      </text>
    </g>
  );
}

/** One object, drawn sitting on y (its bottom edge). */
function ObjectDraw({ kind, x, y, w, h, col }: { kind: Kind; x: number; y: number; w: number; h: number; col: { fill: string; edge: string } }) {
  const top = y - h;
  if (kind === "tips") {
    const lid = Math.min(14, h * 0.16);
    return (
      <g>
        <rect x={x} y={top + lid} width={w} height={h - lid} rx={3} fill={col.fill} stroke={col.edge} />
        <rect x={x - 2} y={top} width={w + 4} height={lid + 2} rx={3} fill={col.edge} opacity={0.9} />
        {Array.from({ length: 4 }, (_, i) => (
          <line key={i} x1={x + 6} x2={x + w - 6} y1={top + lid + 10 + i * ((h - lid - 16) / 4)} y2={top + lid + 10 + i * ((h - lid - 16) / 4)} stroke="rgba(255,255,255,.28)" strokeWidth={2} />
        ))}
      </g>
    );
  }
  if (kind === "plate") {
    const n = Math.max(4, Math.floor(w / 8));
    return (
      <g>
        <rect x={x} y={top} width={w} height={h} rx={2.5} fill={col.fill} stroke={col.edge} />
        {Array.from({ length: n }, (_, i) => (
          <circle key={i} cx={x + ((i + 0.5) * w) / n} cy={top + h * 0.42} r={Math.min(2.3, w / n / 3)} fill="rgba(255,255,255,.55)" />
        ))}
      </g>
    );
  }
  if (kind === "deep") {
    const n = Math.max(4, Math.floor(w / 9));
    return (
      <g>
        <rect x={x} y={top} width={w} height={h} rx={3} fill={col.fill} stroke={col.edge} />
        {Array.from({ length: n }, (_, i) => (
          <rect key={i} x={x + ((i + 0.5) * w) / n - 1.6} y={top + 5} width={3.2} height={h - 10} rx={1.6} fill="rgba(255,255,255,.35)" />
        ))}
      </g>
    );
  }
  if (kind === "reservoir") {
    return (
      <g>
        <rect x={x} y={top} width={w} height={h} rx={3} fill={col.fill} stroke={col.edge} />
        <rect x={x + 5} y={top + 5} width={w - 10} height={h - 10} rx={2} fill="rgba(0,0,0,.14)" />
      </g>
    );
  }
  return (
    <g>
      <rect x={x} y={top} width={w} height={h} rx={4} fill={col.fill} stroke={col.edge} />
      <line x1={x} y1={top + h * 0.3} x2={x + w} y2={top + h * 0.3} stroke="rgba(255,255,255,.3)" strokeWidth={2} />
    </g>
  );
}

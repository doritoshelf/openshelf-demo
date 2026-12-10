// 3D OpenShelf, built from the storage grid (geometry.ts) in the shape of the real machine (opshelf.com):
// matte black body, control tower on the left with e-stop, touchscreen and the CAVITY (green-lit input box)
// reaching back to the aisle; storage behind two glass doors (front module), back module at the rear, and the
// gantry in the aisle: a column on X rails, a tool that rides it in Y, turns to face front or back, and
// pushes a stage into a cell or into the cavity.
import { ContactShadows, Edges, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Tip, useCellState, type ViewProps } from "./Cabinet";
import { CAVITY, cabinetGeo, TOWER_W, type CellGeo, type ModuleGeo } from "./geometry";
import { KIND_COLOR, KIND_HEIGHT, kindOf, labwareOf, type Kind } from "./labware";
import { locKey, type Side } from "./types";

const S = 0.001; // mm -> m
const P = 90; // plinth
const WALL = 20;
const AISLE = 300;
const TOP_PANEL = 90;

const BLACK = "#121212";
const BLACK_2 = "#1b1b1b";
const ALU = "#9a9da3";

type Geo3 = ReturnType<typeof build>;

function build(p: ViewProps) {
  const g = cabinetGeo(p.grid!);
  const md = g.front.depth + 30; // module depth
  const D = md * 2 + AISLE + WALL * 2;
  const H = g.height + P + TOP_PANEL;
  const W = g.width;
  const zMod = (side: Side) => (side === "front_module" ? 1 : -1) * (D / 2 - WALL - md / 2);
  const cavFloor = P + g.cavityY;
  return { g, md, D, H, W, zMod, cavFloor };
}

/** A box given by its min corner and size, in mm. */
function Block({ x, y, z, w, h, d, color = BLACK, rough = 0.62, metal = 0.25, opacity, emissive, ...rest }: {
  x: number; y: number; z: number; w: number; h: number; d: number; color?: string; rough?: number; metal?: number; opacity?: number; emissive?: string;
} & Record<string, any>) {
  return (
    <mesh position={[(x + w / 2) * S, (y + h / 2) * S, (z + d / 2) * S]} {...rest}>
      <boxGeometry args={[w * S, h * S, d * S]} />
      <meshStandardMaterial color={color} roughness={rough} metalness={metal} transparent={opacity !== undefined} opacity={opacity ?? 1}
        emissive={emissive ?? "#000"} emissiveIntensity={emissive ? 1.2 : 0} depthWrite={opacity === undefined || opacity > 0.5} />
    </mesh>
  );
}

export default function Cabinet3D(p: ViewProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  const [shell, setShell] = useState(true);
  const [view, setView] = useState(0); // bumps to reset the camera
  const geo = useMemo(() => (p.grid ? build(p) : null), [p.grid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!geo) return <div className="cab-empty">Reading the cabinet…</div>;

  const showTip = (e: ThreeEvent<PointerEvent>, lines: string[]) => {
    const r = wrap.current!.getBoundingClientRect();
    setTip({ x: e.nativeEvent.clientX - r.left, y: e.nativeEvent.clientY - r.top, lines });
  };
  const center: [number, number, number] = [((geo.W - TOWER_W) / 2) * S, (geo.H / 2) * S, 0];

  return (
    <div className="cab-wrap cab-3d" ref={wrap}>
      <Canvas key={view} dpr={[1, 2]} camera={{ position: [center[0] - 1.05, center[1] + 0.35, 2.05], fov: 38, near: 0.05, far: 30 }} gl={{ antialias: true, alpha: true }}>
        <ambientLight intensity={0.55} />
        <hemisphereLight args={["#ffffff", "#bdbdbd", 0.6]} />
        <directionalLight position={[-2, 3, 3]} intensity={1.4} />
        <directionalLight position={[2.5, 2, -2]} intensity={0.5} />
        <Scene geo={geo} p={p} shell={shell} showTip={showTip} hideTip={() => setTip(null)} />
        <ContactShadows position={[center[0], 0.001, 0]} scale={4} blur={2.4} opacity={0.45} far={2} />
        <OrbitControls target={center} enableDamping dampingFactor={0.08} minDistance={0.6} maxDistance={5} maxPolarAngle={Math.PI / 2 - 0.02} />
      </Canvas>
      <div className="v3-ctl">
        <button className={shell ? "on" : ""} onClick={() => setShell(!shell)}>{shell ? "Doors on" : "Doors off"}</button>
        <button onClick={() => setView((v) => v + 1)}>Reset view</button>
      </div>
      <div className="v3-hint">Drag to orbit · scroll to zoom · right-drag to pan</div>
      {tip && <Tip tip={tip} />}
    </div>
  );
}

function Scene({ geo, p, shell, showTip, hideTip }: { geo: Geo3; p: ViewProps; shell: boolean; showTip: (e: ThreeEvent<PointerEvent>, l: string[]) => void; hideTip: () => void }) {
  const { g, D, H, W, md, zMod, cavFloor } = geo;
  const { cellState } = useCellState(p);
  const cavX = -TOWER_W / 2 - CAVITY.w / 2;
  const cavTop = cavFloor + CAVITY.h;
  const front = D / 2;

  return (
    <group>
      {/* ---- storage section body ---- */}
      <Block x={-WALL} y={0} z={-D / 2} w={W + WALL * 2} h={P} d={D} color={BLACK_2} />
      <Block x={-WALL} y={H - TOP_PANEL} z={-D / 2} w={W + WALL * 2} h={TOP_PANEL} d={D} />
      <Block x={-WALL} y={P} z={-D / 2} w={W + WALL * 2} h={H - P - TOP_PANEL} d={WALL} />
      {shell && <Block x={W} y={P} z={-D / 2} w={WALL} h={H - P - TOP_PANEL} d={D} />}
      {/* partition between the tower and the storage (open at the aisle, where the gantry passes) */}
      <Block x={-WALL} y={P} z={AISLE / 2} w={WALL} h={H - P - TOP_PANEL} d={D / 2 - AISLE / 2} />
      <Block x={-WALL} y={P} z={-D / 2} w={WALL} h={H - P - TOP_PANEL} d={D / 2 - AISLE / 2} />

      {/* the modules */}
      <Module m={g.front} z={zMod("front_module")} md={md} cellState={cellState} p={p} showTip={showTip} hideTip={hideTip} />
      <Module m={g.back} z={zMod("back_module")} md={md} cellState={cellState} p={p} showTip={showTip} hideTip={hideTip} />

      {/* interior light */}
      <pointLight position={[(W * 0.3) * S, (H - TOP_PANEL - 40) * S, 0]} intensity={2.2} distance={2.5} decay={1} color="#f4fbff" />
      <pointLight position={[(W * 0.75) * S, (H - TOP_PANEL - 40) * S, 0]} intensity={2.2} distance={2.5} decay={1} color="#f4fbff" />
      <pointLight position={[(W / 2) * S, (P + 250) * S, 0]} intensity={1.2} distance={1.8} decay={1} color="#f4fbff" />

      {/* glass doors */}
      {shell && (
        <group>
          {[0, 1].map((i) => {
            const dw = (W + WALL) / 2;
            const x0 = -WALL / 2 + i * dw;
            return (
              <group key={i}>
                <mesh position={[(x0 + dw / 2) * S, ((P + H - TOP_PANEL) / 2) * S, (front + 4) * S]}>
                  <boxGeometry args={[(dw - 60) * S, (H - P - TOP_PANEL - 70) * S, 4 * S]} />
                  <meshPhysicalMaterial color="#cfe3ea" transparent opacity={0.16} roughness={0.05} metalness={0.1} clearcoat={1} depthWrite={false} />
                </mesh>
                {/* door frame */}
                <Block x={x0} y={P} z={front} w={dw} h={35} d={10} />
                <Block x={x0} y={H - TOP_PANEL - 35} z={front} w={dw} h={35} d={10} />
                <Block x={x0} y={P} z={front} w={30} h={H - P - TOP_PANEL} d={10} />
                <Block x={x0 + dw - 30} y={P} z={front} w={30} h={H - P - TOP_PANEL} d={10} />
                {/* handle */}
                <Block x={i === 0 ? x0 + dw - 48 : x0 + 30} y={(P + H) / 2 - 90} z={front + 10} w={14} h={180} d={18} color="#0a0a0a" metal={0.5} rough={0.35} />
              </group>
            );
          })}
        </group>
      )}

      {/* ---- control tower ---- */}
      <group>
        <Block x={-TOWER_W - WALL} y={0} z={-D / 2} w={TOWER_W} h={P} d={D} color={BLACK_2} />
        <Block x={-TOWER_W - WALL} y={H - TOP_PANEL} z={-D / 2} w={TOWER_W} h={TOP_PANEL} d={D} />
        <Block x={-TOWER_W - WALL} y={P} z={-D / 2} w={WALL} h={H - P - TOP_PANEL} d={D} />
        <Block x={-TOWER_W - WALL} y={P} z={-D / 2} w={TOWER_W} h={H - P - TOP_PANEL} d={WALL} />
        {/* front panel, built around the cavity opening */}
        <Block x={-TOWER_W - WALL} y={P} z={front - WALL} w={TOWER_W} h={cavFloor - P} d={WALL} />
        <Block x={-TOWER_W - WALL} y={cavTop} z={front - WALL} w={TOWER_W} h={H - TOP_PANEL - cavTop} d={WALL} />
        <Block x={-TOWER_W - WALL} y={cavFloor} z={front - WALL} w={cavX + TOWER_W + WALL} h={CAVITY.h} d={WALL} />
        <Block x={cavX + CAVITY.w} y={cavFloor} z={front - WALL} w={-WALL - cavX - CAVITY.w} h={CAVITY.h} d={WALL} />
        {/* cavity tunnel back to the aisle, green-lit floor */}
        <Block x={cavX - 6} y={cavFloor - 8} z={AISLE / 2 - 40} w={CAVITY.w + 12} h={8} d={front - AISLE / 2 + 40 - WALL} color="#0b0b0b" />
        <Block x={cavX - 6} y={cavTop} z={AISLE / 2 - 40} w={CAVITY.w + 12} h={8} d={front - AISLE / 2 + 40 - WALL} color="#0b0b0b" />
        <Block x={cavX - 14} y={cavFloor - 8} z={AISLE / 2 - 40} w={8} h={CAVITY.h + 16} d={front - AISLE / 2 + 40 - WALL} color="#0b0b0b" />
        <Block x={cavX + CAVITY.w + 6} y={cavFloor - 8} z={AISLE / 2 - 40} w={8} h={CAVITY.h + 16} d={front - AISLE / 2 + 40 - WALL} color="#0b0b0b" />
        <Block x={cavX + 8} y={cavFloor - 1} z={front - WALL - 190} w={CAVITY.w - 16} h={2} d={180} color="#14532d" emissive="#16a34a" />
        <Block x={cavX + 12} y={cavFloor} z={front - WALL - 14} w={CAVITY.w - 24} h={2} d={6} color="#4ade80" emissive="#4ade80" />
        <pointLight position={[(cavX + CAVITY.w / 2) * S, (cavFloor + 60) * S, (front - 90) * S]} intensity={0.6} distance={0.5} decay={1} color="#86efac" />
        {/* bezel, touchscreen, scanner, e-stop */}
        {/* bezel: a frame around the opening */}
        <Block x={cavX - 26} y={cavFloor - 26} z={front} w={CAVITY.w + 52} h={26} d={8} color="#262626" rough={0.4} />
        <Block x={cavX - 26} y={cavTop} z={front} w={CAVITY.w + 52} h={26} d={8} color="#262626" rough={0.4} />
        <Block x={cavX - 26} y={cavFloor} z={front} w={26} h={CAVITY.h} d={8} color="#262626" rough={0.4} />
        <Block x={cavX + CAVITY.w} y={cavFloor} z={front} w={26} h={CAVITY.h} d={8} color="#262626" rough={0.4} />
        <Block x={-TOWER_W - WALL + 30} y={cavTop + 70} z={front} w={TOWER_W - 60} h={130} d={8} color="#050505" rough={0.2} />
        <Block x={-TOWER_W - WALL + 40} y={cavTop + 80} z={front + 8} w={TOWER_W - 80} h={110} d={1} color="#0d1117" emissive="#0f172a" />
        {[0, 1, 2, 3].map((i) => (
          <Block key={i} x={-TOWER_W - WALL + 52} y={cavTop + 160 - i * 20} z={front + 9.5} w={(TOWER_W - 110) * (0.9 - i * 0.15)} h={5} d={0.5} color="#ffffff" emissive="#8aa0b8" opacity={0.6} />
        ))}
        <Block x={-TOWER_W - WALL + 12} y={cavTop + 90} z={front} w={14} h={50} d={22} color="#1f1f1f" />
        <mesh position={[(-TOWER_W - WALL + 50) * S, (H - TOP_PANEL - 70) * S, (front + 4) * S]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[24 * S, 24 * S, 6 * S, 32]} />
          <meshStandardMaterial color="#FFC900" roughness={0.5} />
        </mesh>
        <mesh position={[(-TOWER_W - WALL + 50) * S, (H - TOP_PANEL - 70) * S, (front + 14) * S]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[15 * S, 15 * S, 18 * S, 32]} />
          <meshStandardMaterial color="#FF2424" roughness={0.4} />
        </mesh>
        {/* what's in the cavity */}
        {p.io.occupied && (
          <group
            onPointerMove={(e) => { e.stopPropagation(); showTip(e, p.io.item ? [p.io.item.name, "In the cavity (input box)", ...(p.io.grams !== null ? [`Scale ${p.io.grams.toFixed(0)} g`] : [])] : ["Something is in the cavity"]); }}
            onPointerOut={hideTip}
          >
            <ItemMesh kind={p.io.item ? kindOf(p.io.item.name, p.io.item.dims) : "other"} x={cavX + CAVITY.w / 2} y={cavFloor} z={front - WALL - 110} maxW={CAVITY.w - 30} maxH={CAVITY.h - 20} maxL={140} />
          </group>
        )}
      </group>

      <Gantry geo={geo} p={p} cavX={cavX + CAVITY.w / 2} />
    </group>
  );
}

function Module({ m, z, md, cellState, p, showTip, hideTip }: {
  m: ModuleGeo; z: number; md: number; cellState: ReturnType<typeof useCellState>["cellState"]; p: ViewProps;
  showTip: (e: ThreeEvent<PointerEvent>, l: string[]) => void; hideTip: () => void;
}) {
  const facesFront = m.side === "front_module";
  return (
    <group>
      {m.shelves.map((s) => (
        <Block key={s.idx} x={0} y={P + s.y - 8} z={z - md / 2} w={m.width} h={8} d={md} color={BLACK} rough={0.5} />
      ))}
      {/* the module's outer face: glass side for the front module, the rear wall for the back one */}
      <Block x={0} y={P} z={facesFront ? z + md / 2 - 4 : z - md / 2} w={m.width} h={m.height} d={4} color="#2a2a2a" opacity={facesFront ? 0.08 : undefined} />
      {m.cells.map((c) => (
        <CellMesh key={locKey(c.cell)} c={c} z={z} md={md} s={cellState(c.cell)} p={p} showTip={showTip} hideTip={hideTip} />
      ))}
    </group>
  );
}

function CellMesh({ c, z, md, s, p, showTip, hideTip }: {
  c: CellGeo; z: number; md: number; s: ReturnType<ReturnType<typeof useCellState>["cellState"]>; p: ViewProps;
  showTip: (e: ThreeEvent<PointerEvent>, l: string[]) => void; hideTip: () => void;
}) {
  const cx = c.x + c.w / 2, cy = P + c.y + c.h / 2;
  const kind = s.item ? kindOf(s.item.name, s.item.dims) : null;
  const ring = s.isPicked || s.sel ? "#2549ED" : s.isTarget ? "#FFC900" : s.fitsPick ? "#06934A" : null;
  return (
    <group>
      {/* divider to the right of the cell */}
      <Block x={c.x + c.w} y={P + c.y} z={z - md / 2} w={6} h={c.h} d={md} color={BLACK_2} />
      {/* the hit box (and its highlight) */}
      <mesh
        position={[cx * S, cy * S, z * S]}
        onPointerMove={(e) => { e.stopPropagation(); showTip(e, s.tip); if (s.item) p.setHover(s.item.barcode); }}
        onPointerOut={() => { hideTip(); if (s.item) p.setHover(null); }}
        onClick={(e) => {
          e.stopPropagation();
          if (s.item) p.onItemClick(s.item, { metaKey: e.nativeEvent.metaKey });
          else if (!s.disabled && !s.occupiedUnknown) p.onCellClick(c.cell);
        }}
      >
        <boxGeometry args={[(c.w - 4) * S, (c.h - 4) * S, (md - 6) * S]} />
        <meshStandardMaterial
          color={s.disabled ? "#7f1d1d" : s.isPicked ? "#2549ED" : s.fitsPick ? "#06934A" : s.hov ? "#ffffff" : "#ffffff"}
          transparent
          opacity={s.disabled ? 0.18 : s.isPicked ? 0.25 : s.fitsPick ? 0.18 : s.hov ? 0.12 : 0.0}
          depthWrite={false}
        />
        {ring && <Edges color={ring} lineWidth={2} />}
      </mesh>
      {s.item && kind && (
        <ItemMesh kind={kind} x={cx} y={P + c.y} z={z} maxW={c.w - 8} maxH={c.h - 10} maxL={md - 20} labware={!!labwareOf(s.item.name)} dims={s.item.dims} dim={s.dim} />
      )}
      {s.occupiedUnknown && <Block x={c.x + 10} y={P + c.y} z={z - 50} w={c.w - 20} h={Math.min(60, c.h - 10)} d={100} color="#9ca3af" />}
    </group>
  );
}

/** An object sitting on y, centred on x/z (mm). */
function ItemMesh({ kind, x, y, z, maxW, maxH, maxL, labware = true, dims, dim }: {
  kind: Kind; x: number; y: number; z: number; maxW: number; maxH: number; maxL: number; labware?: boolean; dims?: { width: number; length: number; height: number } | null; dim?: boolean;
}) {
  const col = KIND_COLOR[kind];
  const w = Math.min(maxW, labware ? 85.5 : dims?.width ?? 80);
  const l = Math.min(maxL, labware ? 127.8 : dims?.length ?? 120);
  const h = Math.min(maxH, kind === "other" ? (dims?.height ?? 60) * 0.7 : KIND_HEIGHT[kind]);
  const op = dim ? 0.35 : undefined;
  if (kind === "tips") {
    const lid = 14;
    return (
      <group>
        <Block x={x - w / 2} y={y} z={z - l / 2} w={w} h={h - lid} d={l} color={col.fill} rough={0.45} metal={0} opacity={op} />
        <Block x={x - w / 2 - 2} y={y + h - lid} z={z - l / 2 - 2} w={w + 4} h={lid} d={l + 4} color={col.edge} rough={0.35} metal={0} opacity={op} />
      </group>
    );
  }
  if (kind === "reservoir") {
    return (
      <group>
        <Block x={x - w / 2} y={y} z={z - l / 2} w={w} h={h} d={l} color={col.fill} rough={0.45} metal={0} opacity={op} />
        <Block x={x - w / 2 + 6} y={y + h - 1} z={z - l / 2 + 6} w={w - 12} h={1.5} d={l - 12} color={col.edge} rough={0.6} metal={0} opacity={op} />
      </group>
    );
  }
  return <Block x={x - w / 2} y={y} z={z - l / 2} w={w} h={h} d={l} color={col.fill} rough={0.45} metal={0} opacity={op} />;
}

/** The gantry in the aisle; it moves to the targets of the running command. */
function Gantry({ geo, p, cavX }: { geo: Geo3; p: ViewProps; cavX: number }) {
  const { g, H, D, W, zMod, cavFloor } = geo;
  const col = useRef<THREE.Group>(null);
  const tool = useRef<THREE.Group>(null);
  const stage = useRef<THREE.Group>(null);
  const st = useRef({ x: 140, y: cavFloor + 80, rot: 0, ext: 0 });

  const cellBy = useMemo(() => {
    const m = new Map<string, { x: number; y: number; side: Side }>();
    for (const mod of [g.front, g.back]) for (const c of mod.cells) m.set(locKey(c.cell), { x: c.x + c.w / 2, y: P + c.y, side: mod.side });
    return m;
  }, [g]);

  const reachCell = (side: Side) => Math.abs(zMod(side)) - 70; // stage travel from the column to the cell centre
  const reachIO = D / 2 - WALL - 110 - 70;

  useFrame((_, dt) => {
    const m = p.motion;
    const c = m.loc ? cellBy.get(locKey(m.loc)) : undefined;
    let t = { x: 140, y: cavFloor + 80, rot: st.current.rot, ext: 0 };
    if ((m.stage === "io" || m.stage === "travel_io")) t = { x: cavX, y: cavFloor + 6, rot: 0, ext: m.stage === "io" ? reachIO : 0 };
    else if ((m.stage === "travel_cell" || m.stage === "cell") && c) t = { x: c.x, y: c.y + 6, rot: c.side === "front_module" ? 0 : Math.PI, ext: m.stage === "cell" ? reachCell(c.side) : 0 };
    const s = st.current;
    const step = (cur: number, to: number, v: number) => (Math.abs(to - cur) <= v * dt ? to : cur + Math.sign(to - cur) * v * dt);
    const atXY = Math.abs(s.x - t.x) < 2 && Math.abs(s.y - t.y) < 2;
    if (!atXY || Math.abs(s.rot - t.rot) > 0.01) {
      s.ext = step(s.ext, 0, 420); // retract before moving or turning
      if (s.ext < 1) {
        s.rot = step(s.rot, t.rot, 3.2);
        s.x = step(s.x, t.x, 650);
        s.y = step(s.y, t.y, 650);
      }
    } else s.ext = step(s.ext, t.ext, 300);
    col.current?.position.set(s.x * S, 0, 0);
    tool.current?.position.set(0, s.y * S, 0);
    if (tool.current) tool.current.rotation.y = s.rot;
    stage.current?.position.set(0, 0, s.ext * S);
  });

  const railLen = W + TOWER_W + 40;
  const payload = p.motion.payload;
  return (
    <group>
      {/* X rails, top and bottom of the aisle, running into the tower to reach the cavity */}
      <Block x={-TOWER_W - 10} y={P + 6} z={-25} w={railLen} h={22} d={50} color={ALU} metal={0.7} rough={0.35} />
      <Block x={-TOWER_W - 10} y={H - TOP_PANEL - 28} z={-25} w={railLen} h={22} d={50} color={ALU} metal={0.7} rough={0.35} />
      <group ref={col}>
        <Block x={-22} y={P + 28} z={-22} w={44} h={H - TOP_PANEL - P - 56} d={44} color={ALU} metal={0.7} rough={0.35} />
        <group ref={tool}>
          <Block x={-70} y={-30} z={-55} w={140} h={44} d={110} color="#2b2b2b" metal={0.4} rough={0.4} />
          <Block x={-24} y={14} z={-24} w={48} h={24} d={48} color="#FFC900" emissive={p.motion.busy ? "#FFC900" : undefined} rough={0.4} metal={0.1} />
          <group ref={stage}>
            <Block x={-48} y={-6} z={10} w={96} h={6} d={150} color="#d4d4d8" metal={0.6} rough={0.3} />
            <Block x={-52} y={-6} z={10} w={6} h={30} d={150} color="#3f3f46" />
            <Block x={46} y={-6} z={10} w={6} h={30} d={150} color="#3f3f46" />
            {payload && <ItemMesh kind={payload.kind} x={0} y={0} z={90} maxW={86} maxH={110} maxL={128} />}
          </group>
        </group>
      </group>
    </group>
  );
}

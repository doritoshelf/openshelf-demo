export type Side = "front_module" | "back_module";
export type Dims = { width: number; length: number; height: number };
export type Loc = { side: Side; shelf_idx: number; cell_idx: number };

export type Cell = { side: Side; shelf_idx: number; cell_idx: number; status: string; dims: Dims };
export type Shelf = { shelf_idx: number; cells: Cell[]; height: number };
export type Grid = Record<Side, Shelf[]>;

export type Item = {
  barcode: string;
  name: string;
  dims: Dims | null;
  weight: number | null;
  locations: Loc[];
  raw: any;
};

export type CmdStatus = "queued" | "running" | "succeeded" | "failed" | "awaiting_ack" | "cancelled" | string;
export type Command = {
  id: string;
  command: string;
  status: CmdStatus;
  phase?: string;
  stage?: string; // mock: io | travel_cell | cell | travel_io | home
  location?: Loc | null;
  result?: any;
  error?: string | null;
};

export type Mode = "mock" | "device";

export const locKey = (l: Pick<Loc, "side" | "shelf_idx" | "cell_idx">) => `${l.side}:${l.shelf_idx}:${l.cell_idx}`;
export const sideLabel = (s: Side) => (s === "front_module" ? "Front" : "Back");
export const locLabel = (l: Loc) => `${sideLabel(l.side)} · shelf ${l.shelf_idx} · cell ${l.cell_idx}`;
export const dimsLabel = (d: Dims | null) => (d ? `${fmt(d.width)}×${fmt(d.length)}×${fmt(d.height)}` : "—");
const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

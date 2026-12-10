// The cabinet's physical layout in millimetres, from the storage grid. Shared by the 2D and 3D views.
//
// What the real machine looks like (opshelf.com photos; the OS at github.com/opshelf/os):
//  - a matte black cabinet: a control tower on the left (e-stop, touchscreen, scanner and the CAVITY, the
//    green-lit input box at chest height) and the storage section on the right, behind two glass doors;
//  - two storage modules facing each other: the FRONT module just behind the glass, the BACK module at the
//    rear, an aisle between them;
//  - an XY gantry in the aisle: its tool rotates to face the front or back module (ROTATION_FRONT/BACK) and
//    extends a stage into a cell (STAGE_EXTENSION_SHELF_FRONT/BACK) or into the cavity (STAGE_EXTENSION_IO_BOX).
import type { Cell, Grid, Side } from "./types";

export const DIVIDER = 8; // between cells (the OS's Shelf.divider_width default)
export const PLATE = 22; // shelf plate + clearance under each row
export const PAD = 18; // inside the module frame
export const TOWER_W = 240; // control tower width
export const CAVITY = { w: 170, h: 160 }; // the input box opening

export type CellGeo = { cell: Cell; x: number; y: number; w: number; h: number }; // x from the module's left, y from its floor
export type ModuleGeo = { side: Side; cells: CellGeo[]; shelves: { idx: number; y: number; h: number }[]; width: number; height: number; depth: number };
export type CabinetGeo = { front: ModuleGeo; back: ModuleGeo; width: number; height: number; cavityY: number };

function layoutModule(grid: Grid, side: Side): Omit<ModuleGeo, "width"> & { rowWidths: number[] } {
  const shelves = [...grid[side]].sort((a, b) => a.shelf_idx - b.shelf_idx); // shelf 0 at the bottom
  const cells: CellGeo[] = [];
  const out: ModuleGeo["shelves"] = [];
  const rowWidths: number[] = [];
  let y = PAD;
  let depth = 145;
  for (const sh of shelves) {
    const rowW = sh.cells.reduce((a, c) => a + c.dims.width, 0) + Math.max(0, sh.cells.length - 1) * DIVIDER;
    rowWidths.push(rowW);
    let x = 0;
    for (const c of sh.cells) {
      cells.push({ cell: c, x, y: y + PLATE, w: c.dims.width, h: sh.height });
      depth = Math.max(depth, c.dims.length);
      x += c.dims.width + DIVIDER;
    }
    out.push({ idx: sh.shelf_idx, y: y + PLATE, h: sh.height });
    y += sh.height + PLATE;
  }
  return { side, cells, shelves: out, height: y + PAD, depth, rowWidths };
}

export function cabinetGeo(grid: Grid): CabinetGeo {
  const f = layoutModule(grid, "front_module");
  const b = layoutModule(grid, "back_module");
  const inner = Math.max(400, ...f.rowWidths, ...b.rowWidths);
  const width = inner + PAD * 2;
  // centre each row in the module
  for (const [m, widths] of [[f, f.rowWidths], [b, b.rowWidths]] as const) {
    let row = -1, lastShelfY = -1;
    for (const c of m.cells) {
      if (c.y !== lastShelfY) {
        row++;
        lastShelfY = c.y;
      }
      c.x += PAD + (inner - widths[row]) / 2;
    }
  }
  const height = Math.max(f.height, b.height, 700);
  return {
    front: { ...f, width },
    back: { ...b, width },
    width,
    height,
    cavityY: Math.round(height * 0.5), // cavity floor, from the cabinet floor (chest height on the real one)
  };
}

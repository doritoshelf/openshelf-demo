import type { Dims } from "./types";

// The cabinet's cell (box) sizes, W x L x H mm. Item records carry the box size they need.
export const BOX_SIZES: { key: string; label: string; dims: Dims }[] = [
  { key: "85x145x85", label: "Plate", dims: { width: 85, length: 145, height: 85 } },
  { key: "85x145x135", label: "Deep plate", dims: { width: 85, length: 145, height: 135 } },
  { key: "85x145x185", label: "Tip box", dims: { width: 85, length: 145, height: 185 } },
  { key: "115x145x185", label: "Wide", dims: { width: 115, length: 145, height: 185 } },
  { key: "145x145x235", label: "Large", dims: { width: 145, length: 145, height: 235 } },
];

export type Kind = "tips" | "plate" | "deep" | "reservoir" | "other";

export type Labware = { load: string; title: string; kind: Kind; box: string; grams: number };

// What the robot can fetch from the OpenShelf today (docs/loading_the_openshelf.md in the reference project).
export const LABWARE: Labware[] = [
  { load: "opentrons_flex_96_tiprack_1000ul", title: "Flex tips, 1000 µL", kind: "tips", box: "85x145x185", grams: 410 },
  { load: "opentrons_flex_96_tiprack_200ul", title: "Flex tips, 200 µL", kind: "tips", box: "85x145x185", grams: 370 },
  { load: "opentrons_flex_96_tiprack_50ul", title: "Flex tips, 50 µL", kind: "tips", box: "85x145x185", grams: 360 },
  { load: "opentrons_flex_96_filtertiprack_1000ul", title: "Flex filter tips, 1000 µL", kind: "tips", box: "85x145x185", grams: 420 },
  { load: "opentrons_flex_96_filtertiprack_200ul", title: "Flex filter tips, 200 µL", kind: "tips", box: "85x145x185", grams: 377 },
  { load: "opentrons_flex_96_filtertiprack_50ul", title: "Flex filter tips, 50 µL", kind: "tips", box: "85x145x185", grams: 365 },
  { load: "biorad_96_wellplate_200ul_pcr", title: "Bio-Rad 96-well PCR plate, 200 µL", kind: "plate", box: "85x145x85", grams: 38 },
  { load: "corning_96_wellplate_360ul_flat", title: "Corning 96-well flat plate, 360 µL", kind: "plate", box: "85x145x85", grams: 54 },
  { load: "vwr_96_wellplate_2000ul", title: "VWR 96 deep-well plate, 2 mL", kind: "deep", box: "85x145x135", grams: 118 },
  { load: "thermoscientificnunc_96_wellplate_2000ul", title: "Nunc 96 deep-well plate, 2 mL", kind: "deep", box: "85x145x135", grams: 121 },
  { load: "nest_12_reservoir_22ml", title: "NEST 12-well reservoir, 22 mL", kind: "reservoir", box: "85x145x85", grams: 66 },
  { load: "nalgene_1_reservoir_300ml", title: "Nalgene 1-well reservoir, 300 mL", kind: "reservoir", box: "85x145x85", grams: 72 },
  { load: "ils_24_wellplate_10000ul", title: "ILS 24-well plate, 10 mL", kind: "deep", box: "85x145x135", grams: 140 },
];

const SEPARATORS = " _-#.(/:";
export function labwareOf(name: string): Labware | null {
  const n = name.toLowerCase().trim();
  let best: Labware | null = null;
  for (const L of LABWARE) {
    if ((n === L.load || (n.startsWith(L.load) && SEPARATORS.includes(n[L.load.length]))) && (!best || L.load.length > best.load.length)) best = L;
  }
  return best;
}

export function kindOf(name: string, dims?: Dims | null): Kind {
  const L = labwareOf(name);
  if (L) return L.kind;
  const n = name.toLowerCase();
  if (/tip/.test(n)) return "tips";
  if (/reservoir|trough/.test(n)) return "reservoir";
  if (/deep|2000ul|2ml/.test(n)) return "deep";
  if (/plate|pcr|well/.test(n)) return "plate";
  if (dims && dims.height >= 170) return "tips";
  return "other";
}

// How tall the object itself is (mm), for drawing it inside its cell.
export const KIND_HEIGHT: Record<Kind, number> = { tips: 104, plate: 16, deep: 44, reservoir: 31, other: 60 };
// The OpenShelf's contents, in the brand palette (Openshelf Brand Guidelines, ch. 02). Red is kept for
// errors and the e-stop, so no labware is red.
export const KIND_COLOR: Record<Kind, { fill: string; edge: string; text: string; soft: string }> = {
  tips: { fill: "#2549ED", edge: "#1834B8", text: "#fff", soft: "#E6EBFD" },
  plate: { fill: "#FFC900", edge: "#D9A900", text: "#000", soft: "#FFF6D1" },
  deep: { fill: "#06934A", edge: "#047238", text: "#fff", soft: "#E1F3E9" },
  reservoir: { fill: "#000000", edge: "#333333", text: "#fff", soft: "#ECEAE9" },
  other: { fill: "#A8A3A1", edge: "#857F7C", text: "#fff", soft: "#F1EEED" },
};
export const KIND_LABEL: Record<Kind, string> = { tips: "Tip box", plate: "Plate", deep: "Deep plate", reservoir: "Reservoir", other: "Other" };

export function fits(item: Dims, cell: Dims) {
  return item.width <= cell.width + 0.01 && item.length <= cell.length + 0.01 && item.height <= cell.height + 0.01;
}

export function smallestBox(d: Dims) {
  return BOX_SIZES.find((b) => fits(d, b.dims)) ?? null;
}

/** A valid 12-digit UPC-A barcode. */
export function newBarcode(): string {
  const body = Array.from({ length: 11 }, (_, i) => (i === 0 ? 1 + Math.floor(Math.random() * 8) : Math.floor(Math.random() * 10)));
  const odd = body.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
  const even = body.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
  return body.join("") + ((10 - ((odd * 3 + even) % 10)) % 10).toString();
}

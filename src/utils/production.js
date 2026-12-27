// Production helpers, matching the /productions API contract.

import { todayISO } from "./party";

/**
 * How many lines a run was cut on. The API's enum — `value` on the wire,
 * `label` on screen — and REQUIRED on POST /productions alongside the
 * source and `productionDate`. The backend stores it on the production
 * record only: it doesn't affect any stock figure.
 *
 * `Production.productionType` is nullable, so runs recorded before the field
 * existed come back without one.
 */
export const PRODUCTION_TYPES = [
  { value: "single_line", label: "Single Line" },
  { value: "double_line", label: "Double Line" },
  { value: "triple_line", label: "Triple Line" },
  { value: "out", label: "Out" },
];

export const productionTypeLabel = (value) =>
  PRODUCTION_TYPES.find((t) => t.value === value)?.label || "—";

/**
 * What a run is cut from: the API's `sourceType`. One or the other, never
 * both. A sheet is sent as `rawMaterialId`, a byproduct as
 * `byProductInventoryId`, and the used weight comes out of that one's stock.
 */
export const SOURCE_TYPES = [
  { value: "raw_material", label: "Sheet" },
  { value: "by_product", label: "Byproduct" },
];

/**
 * Which way waste moves the source's stock: the API's `wasteDirection`.
 * Same order as the Adjust dialog's Add / Reduce, so + is always on the left.
 */
export const WASTE_DIRECTIONS = [
  { value: "add", label: "Add" },
  { value: "reduce", label: "Reduce" },
];

/* ------------------------------- calculation ------------------------------- */

/**
 * What one run takes out of its source, piece by piece in grams, by the same
 * rule the API deducts with: a manual weight is taken exactly as given,
 * otherwise it's everything made from the source, with waste either taken out
 * too or put back. A negative `gm` goes back into stock.
 *
 * Grams, not kg, because they're whole numbers: 0.3 - 0.1 - 0.2 in kg leaves a
 * speck below zero, which showed up as "-0 kg (negative)".
 */
export function usageParts({
  manualGm = null,
  productGm = 0,
  byProductsGm = 0,
  balanceGm = 0,
  wasteGm = 0,
  wasteDirection,
}) {
  if (manualGm != null) return [{ label: "manual weight", gm: manualGm }];
  return [
    { label: "product", gm: productGm },
    { label: "byproducts", gm: byProductsGm },
    { label: "balance patta", gm: balanceGm },
    { label: "waste", gm: wasteDirection === "add" ? -wasteGm : wasteGm },
  ].filter((p) => p.gm !== 0);
}

export const totalGm = (parts) => parts.reduce((sum, p) => sum + p.gm, 0);

// Case and spacing don't tell two stock rows apart, as in the API's slugs.
const rowText = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "-");

/**
 * Identifies the stock row a byproduct is kept in. The API keeps one per name
 * and key, and a byproduct takes the key (point + grade) of whatever it's cut
 * from. So Scrap left over from cutting "Scrap (120P M5)" goes back into that
 * same row.
 */
export const byProductRow = (name, key) => `${rowText(name)}|${rowText(key)}`;

/**
 * The same for a sheet or balance patta, which the API keeps by full name. A
 * patta is named with its size and its sheet's point and grade, so one of the
 * sheet's own size goes back into that sheet's stock.
 */
export const sheetRow = (name) => rowText(name);

/** Grams of `made`, a list of { row, gm }, that go into `source`'s own stock. */
export const gmInto = (source, made) =>
  made.reduce((sum, m) => (m.row === source.row ? sum + m.gm : sum), 0);

/* --------------------------- drawer form entries --------------------------- */

export const emptyByproduct = () => ({ name: "", customName: "", qty: "" });
export const emptyBalancePatta = () => ({ size: "", qty: "" }); // qty in kg

let entrySeq = 0;

/**
 * One product in the drawer — a complete production of its own, with its own
 * source, type and date, saved as its own record. All weights are kg — the page
 * converts to grams on save. `key` is React's alone and never goes over the
 * wire.
 */
export function emptyProductionEntry(overrides = {}) {
  entrySeq += 1;
  return {
    key: `entry-${entrySeq}`,
    // Each source type keeps its own pick, so switching across and back
    // doesn't lose it. Only the one `sourceType` names is used.
    sourceType: "raw_material",
    rawMaterialId: "",
    byProductInventoryId: "",
    manualWeight: "", // kg -> sourceQty; blank = worked out from the items
    // Required by the API, and left unset on purpose — a run is genuinely
    // single, double or triple line, so defaulting would quietly record a
    // guess. The drawer blocks submit until it's chosen.
    productionType: "",
    productionDate: todayISO(),
    productSize: "",
    howMany: "", // kg -> productQty
    productBundles: "", // a count, not a weight
    wasteQty: "", // kg -> wasteQty
    wasteDirection: "reduce",
    // Offcuts that return to raw-material stock at a new size — NOT waste.
    balancePattas: [emptyBalancePatta()],
    byproducts: [emptyByproduct()],
    // Whether the waste / balance patta / byproduct section is open.
    expanded: false,
    ...overrides,
  };
}

/** Something is in the box, a 0 included. */
export const typed = (v) => String(v ?? "").trim() !== "";

export const cutFromByProduct = (e) => e.sourceType === "by_product";

/** The picked sheet's or byproduct's id, whichever the entry is cut from. */
export const sourceIdOf = (e) =>
  cutFromByProduct(e) ? e.byProductInventoryId : e.rawMaterialId;

/**
 * The balance pattas that count. Only a sheet can leave any; the API refuses
 * them on a byproduct, so rows typed before switching to one are ignored.
 */
export const entryPattas = (e) =>
  cutFromByProduct(e) ? [] : e.balancePattas || [];

/**
 * Nothing chosen or typed anywhere on the entry — a card added and never
 * filled in. The date, source type and waste direction don't count: they
 * start on a default. Blank cards are dropped on save rather than blocking it.
 */
export function isBlankEntry(e = {}) {
  return (
    !e.rawMaterialId &&
    !e.byProductInventoryId &&
    !typed(e.manualWeight) &&
    !e.productionType &&
    !typed(e.productSize) &&
    !typed(e.howMany) &&
    !typed(e.productBundles) &&
    !typed(e.wasteQty) &&
    (e.balancePattas || []).every((b) => !typed(b.size) && !typed(b.qty)) &&
    (e.byproducts || []).every(
      (b) => !b.name && !typed(b.customName) && !typed(b.qty),
    )
  );
}

import { useState, useEffect, useCallback, useMemo } from "react";
import { toast } from "react-toastify";
import ProductionDrawer from "../components/ProductionDrawer";
import ProductionRecords from "../components/ProductionRecords";
import { todayISO } from "../utils/party";
import { kgToGm, gmToKg } from "../utils/units";
import { numericText } from "../utils/text";
import { BYPRODUCT_OPTIONS } from "../utils/byproducts";
import { byProductLabel, withUniqueNames } from "../utils/sales";
import {
  byProductRow,
  cutFromByProduct,
  emptyProductionEntry,
  emptyBalancePatta,
  emptyByproduct,
  entryPattas,
  isBlankEntry,
  sheetRow,
  totalGm,
  typed,
  usageParts,
} from "../utils/production";
import {
  GetRawMaterials,
  GetByProducts,
  createProduction,
  updateProduction,
  getProductionById,
} from "../services/apiServices";

/* ------------------------------- form helpers ------------------------------ */

/**
 * The drawer form: one entry per product, each a complete production with its
 * own source, type and date, saved as its own record.
 */
function emptyProductionForm() {
  return {
    // The first opens expanded so its balance patta / byproduct fields are in
    // view; cards added after it start collapsed to keep the list scannable.
    entries: [emptyProductionEntry({ expanded: true })],
  };
}

function dateToISO(d) {
  const dt = new Date(`${d}T00:00:00.000Z`);
  return Number.isNaN(dt.getTime())
    ? new Date().toISOString()
    : dt.toISOString();
}
function isoToDateInput(iso) {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return todayISO();
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** An id field, whether the API sent the bare id or the populated record. */
const idOf = (v) => (typeof v === "object" ? v?._id : v) ?? "";

/**
 * The weight typed in by hand on a saved run, or null if there was none.
 * `rawMaterialQty` is the old name for it, read in case a run saved under that
 * name comes back with nothing else.
 */
const manualGmOf = (d) => d.sourceQty ?? d.rawMaterialQty ?? null;

function balancePattaToForm(bp) {
  return {
    size: bp.size ?? "",
    qty: bp.qty != null ? gmToKg(bp.qty) : "",
  };
}

/**
 * A saved run's balance pattas. Runs recorded before the list existed carry a
 * single balancePattaSize/balancePattaQty pair instead — read as one row.
 */
function balancePattasOf(d) {
  if (Array.isArray(d.balancePattas)) return d.balancePattas;
  return d.balancePattaSize && d.balancePattaQty
    ? [{ size: d.balancePattaSize, qty: d.balancePattaQty }]
    : [];
}

function byproductToForm(bp) {
  const known = BYPRODUCT_OPTIONS.includes(bp.byProductName);
  return {
    _id: bp._id,
    name: known ? bp.byProductName : "Other",
    customName: known ? "" : bp.byProductName || "",
    qty: bp.qty != null ? gmToKg(bp.qty) : "",
  };
}

/**
 * Map a production record (GET /productions/:id) back into the drawer form.
 * PUT still updates one record at a time, so an edit is always one entry.
 */
function productionToForm(d) {
  const pattas = balancePattasOf(d);
  const manualGm = manualGmOf(d);
  return {
    entries: [
      emptyProductionEntry({
        // Runs from before there was a choice came off a sheet, and their
        // waste was always taken out.
        sourceType: d.sourceType ?? "raw_material",
        wasteDirection: d.wasteDirection ?? "reduce",
        rawMaterialId: idOf(d.rawMaterialId),
        byProductInventoryId: idOf(d.byProductInventoryId),
        manualWeight: manualGm != null ? gmToKg(manualGm) : "",
        // Null on runs recorded before the field existed; the drawer then asks
        // for one, which backfills it on save.
        productionType: d.productionType ?? "",
        productionDate: d.productionDate
          ? isoToDateInput(d.productionDate)
          : todayISO(),
        productSize: d.productSize ?? "",
        howMany: d.productQty != null ? gmToKg(d.productQty) : "",
        productBundles:
          d.productBundles != null ? String(d.productBundles) : "",
        wasteQty: d.wasteQty != null ? gmToKg(d.wasteQty) : "",
        balancePattas: pattas.length
          ? pattas.map(balancePattaToForm)
          : [emptyBalancePatta()],
        byproducts:
          Array.isArray(d.byProducts) && d.byProducts.length
            ? d.byProducts.map(byproductToForm)
            : [emptyByproduct()],
        expanded: true,
      }),
    ],
  };
}

/**
 * One drawer entry -> a single production body (one item of POST's
 * `productions`, or PUT's body).
 *
 * On an edit, leaving a field out reads as "don't touch this". So `isEdit`
 * spells out what was cleared, with null or an empty list. Otherwise a product,
 * manual weight or offcut that was deliberately removed would still be on the
 * run after saving, and still be coming out of the source's stock.
 */
function buildEntryPayload(entry, { isEdit = false } = {}) {
  const fromByProduct = cutFromByProduct(entry);
  // What a blank field is sent as. JSON drops undefined, so a new run simply
  // doesn't mention it.
  const blank = isEdit ? null : undefined;
  const byProducts = (entry.byproducts || [])
    .map((b) => ({
      ...(b._id ? { _id: b._id } : {}),
      byProductName: b.name === "Other" ? (b.customName || "").trim() : b.name,
      qty: kgToGm(b.qty),
    }))
    .filter((b) => b.byProductName && b.qty > 0);

  // productSize / productQty are an optional PAIR, sent together or not at all.
  // The exception is an edit cut from a sheet, where a cleared product is sent
  // as a size of "0" and a quantity of 0. productBundles is independent: the
  // backend stores it on the production record only and no longer requires it
  // alongside the pair.
  const size = numericText(entry.productSize);
  const hasProduct = Number(size) > 0 && Number(entry.howMany) > 0;
  const zeroProduct = isEdit && !fromByProduct;

  // Each balance patta creates/updates a raw-material row from its size plus
  // the source sheet's point and grade. Half-filled rows never get this far —
  // the drawer blocks submit on them — so only blank rows are dropped here.
  // Just { size, qty }: unlike byproducts, PUT replaces the whole list, so
  // there are no row ids to sync against.
  const balancePattas = entryPattas(entry)
    .map((b) => ({
      size: numericText(b.size),
      qty: kgToGm(b.qty),
    }))
    .filter((b) => Number(b.size) > 0 && b.qty > 0);

  return {
    sourceType: entry.sourceType,
    ...(fromByProduct
      ? { byProductInventoryId: entry.byProductInventoryId }
      : { rawMaterialId: entry.rawMaterialId }),
    // The manual weight: exactly this comes out of the source, a byproduct
    // included. Without it the API adds the weight up from the items.
    sourceQty: typed(entry.manualWeight) ? kgToGm(entry.manualWeight) : blank,
    productionType: entry.productionType,
    productSize: hasProduct ? size : zeroProduct ? "0" : blank,
    productQty: hasProduct
      ? kgToGm(entry.howMany)
      : zeroProduct
        ? 0
        : blank,
    productBundles: Number(entry.productBundles) || blank,
    // A new run cut from a byproduct can't have any, so it doesn't mention them.
    balancePattas: fromByProduct && !isEdit ? undefined : balancePattas,
    wasteQty: kgToGm(entry.wasteQty),
    wasteDirection: entry.wasteDirection,
    productionDate: dateToISO(entry.productionDate),
    byProducts,
  };
}

/**
 * Drawer form -> POST /productions body: every filled entry becomes its own
 * record. Cards added and never touched are dropped; the drawer blocks submit
 * when that would leave nothing to save.
 */
function buildCreatePayload(form) {
  return {
    productions: form.entries
      .filter((e) => !isBlankEntry(e))
      .map((e) => buildEntryPayload(e)),
  };
}

/* --------------------------- sheets and byproducts -------------------------- */

/** Every row of a paginated inventory list, not just its first page. */
async function fetchAllRows(fetchFn, key) {
  const rowsOf = (res) => {
    const d = res?.data?.data ?? {};
    return Array.isArray(d) ? d : (d[key] ?? []);
  };
  const first = await fetchFn({ page: 1, limit: 100 });
  const all = [...rowsOf(first)];
  const pages = Math.min(first?.data?.meta?.pagination?.totalPages ?? 1, 20);
  if (pages > 1) {
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) =>
        fetchFn({ page: i + 2, limit: 100 })
          .then(rowsOf)
          .catch(() => []),
      ),
    );
    rest.forEach((rows) => all.push(...rows));
  }
  return all;
}

function toSheet(s) {
  const name =
    s.rawMaterialName || [s.size, s.point, s.grade].filter(Boolean).join(" ");
  return {
    id: s._id ?? s.id,
    name,
    size: s.size ?? "",
    point: s.point ?? "",
    grade: s.grade ?? "",
    totalQtyGm: s.totalQty ?? 0,
    // For spotting a balance patta that goes back into this stock.
    row: sheetRow(name),
  };
}

/**
 * A byproduct in the same shape as a sheet, so the drawer can treat the two
 * alike. It has no size of its own. Its key is already point + grade ("120P
 * M5"), which is what a product cut from it is named with.
 */
function toByProductSource(b) {
  return {
    id: b._id ?? b.id,
    name: byProductLabel(b.byProductName, b.byProductKey),
    size: "",
    point: b.byProductKey ?? "",
    grade: "",
    totalQtyGm: b.totalQty ?? 0,
    // The same, for a byproduct of the run.
    byProductName: b.byProductName ?? "",
    row: byProductRow(b.byProductName, b.byProductKey),
  };
}

/**
 * What a saved run was cut from, as { type, source }. If it isn't in the
 * loaded list (past the page cap, say) the edit would open with nothing
 * picked — this puts its own source back on the list for that edit.
 */
function sourceFromProduction(d) {
  const type = d.sourceType ?? "raw_material";
  let source;
  if (type === "by_product") {
    source = toByProductSource({
      _id: idOf(d.byProductInventoryId),
      byProductName: d.sourceByProductName,
      byProductKey: d.sourceByProductKey,
    });
  } else {
    const rm = typeof d.rawMaterialId === "object" ? d.rawMaterialId : null;
    source = toSheet({
      ...(rm ?? {}),
      _id: idOf(d.rawMaterialId),
      rawMaterialName: rm?.rawMaterialName ?? d.rawMaterialName,
    });
  }
  return source.id && source.name ? { type, source } : null;
}

/** `list`, plus the edited run's own source when it's this type and missing. */
const withEditSource = (list, type, edit) =>
  edit?.type !== type || list.some((s) => s.id === edit.source.id)
    ? list
    : [...list, edit.source];

/**
 * Grams a saved run took out of its source. The API reports the figure; where
 * it doesn't, it's worked out by the same rule.
 */
function consumedGm(d) {
  if (d.sourceConsumedQty != null) return Number(d.sourceConsumedQty) || 0;
  const sum = (rows) => rows.reduce((t, r) => t + (Number(r.qty) || 0), 0);
  return totalGm(
    usageParts({
      manualGm: manualGmOf(d),
      productGm: Number(d.productQty) || 0,
      byProductsGm: sum(Array.isArray(d.byProducts) ? d.byProducts : []),
      balanceGm: sum(balancePattasOf(d)),
      wasteGm: Number(d.wasteQty) || 0,
      wasteDirection: d.wasteDirection,
    }),
  );
}

/**
 * What a saved run has already done to stock: the grams taken out of its
 * source, and the byproducts and balance pattas it added. Saving it again
 * undoes all of that first, so the drawer has to as well or the remaining
 * weight won't add up.
 */
function savedEffect(d) {
  return {
    sourceId: idOf(
      d.sourceType === "by_product" ? d.byProductInventoryId : d.rawMaterialId,
    ),
    usedGm: consumedGm(d),
    made: [
      ...(Array.isArray(d.byProducts) ? d.byProducts : []).map((b) => ({
        row: byProductRow(b.byProductName, b.byProductKey),
        gm: Number(b.qty) || 0,
      })),
      ...balancePattasOf(d).map((b) => ({
        row: sheetRow(b.rawMaterialName),
        gm: Number(b.qty) || 0,
      })),
    ],
  };
}

/* ----------------------------------- page ---------------------------------- */

export default function Product() {
  const [sheets, setSheets] = useState([]);
  const [byProducts, setByProducts] = useState([]);
  // What an edited run was cut from ({ type, source }), for when it's missing
  // from the loaded lists. Held apart from them so that a refresh can't drop
  // it and so it never leaks into the next Add.
  const [editSource, setEditSource] = useState(null);
  // What the run being edited has already done to stock (see savedEffect).
  const [savedRun, setSavedRun] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mode, setMode] = useState("add");
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyProductionForm);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  /**
   * Every sheet and byproduct, out-of-stock ones included: the drawer resolves
   * an edit's saved source from these lists, but its pickers only OFFER the
   * ones with stock left.
   *
   * Every production changes these weights, so this is re-run after each save
   * and delete rather than loaded once — a cached list would keep showing the
   * pre-production weight until the page was reloaded. The two load side by
   * side, so one failing or being slow doesn't hold up the other.
   */
  const loadSources = useCallback(() => {
    fetchAllRows(GetRawMaterials, "rawMaterials")
      .then((rows) =>
        setSheets(rows.map(toSheet).filter((s) => s.id && s.name)),
      )
      .catch(() => toast.error("Couldn't load sheets"));
    fetchAllRows(GetByProducts, "byProducts")
      .then((rows) =>
        // The picker matches by name, so a repeated one has to be told apart.
        setByProducts(
          withUniqueNames(
            rows.map(toByProductSource).filter((b) => b.id && b.name),
          ),
        ),
      )
      .catch(() => toast.error("Couldn't load byproducts"));
  }, []);

  useEffect(() => {
    loadSources();
  }, [loadSources]);

  const sheetOptions = useMemo(
    () => withEditSource(sheets, "raw_material", editSource),
    [sheets, editSource],
  );
  const byProductOptions = useMemo(
    () => withEditSource(byProducts, "by_product", editSource),
    [byProducts, editSource],
  );

  function openAdd() {
    setMode("add");
    setEditingId(null);
    setEditSource(null);
    setSavedRun(null);
    setForm(emptyProductionForm());
    setDrawerOpen(true);
    // Another member may have cut from these since the page loaded.
    loadSources();
  }

  async function openEdit(id) {
    try {
      const res = await getProductionById(id);
      const d = res?.data?.data ?? res?.data ?? {};
      setEditSource(sourceFromProduction(d));
      setSavedRun(savedEffect(d));
      setForm(productionToForm(d));
      setMode("edit");
      setEditingId(id);
      setDrawerOpen(true);
      loadSources();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Couldn't load production");
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      if (mode === "add") {
        const payload = buildCreatePayload(form);
        await createProduction(payload);
        const n = payload.productions.length;
        toast.success(n > 1 ? `${n} products added` : "Product added");
      } else {
        await updateProduction(
          editingId,
          buildEntryPayload(form.entries[0], { isEdit: true }),
        );
        toast.success("Production updated");
      }
      setDrawerOpen(false);
      setReloadKey((k) => k + 1);
      // The run just changed how much of its source is left.
      loadSources();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Couldn't save production");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-full bg-[#F7F8FB] p-4 lg:p-5 space-y-4 lg:space-y-5">
      <div className="max-w-[1400px] mx-auto">
        <ProductionRecords
          onEdit={openEdit}
          onAddProduct={openAdd}
          onDeleted={loadSources}
          reloadKey={reloadKey}
        />
      </div>

      <ProductionDrawer
        open={drawerOpen}
        mode={mode}
        formState={form}
        setFormState={setForm}
        sheets={sheetOptions}
        byProducts={byProductOptions}
        savedRun={savedRun}
        saving={saving}
        onClose={() => setDrawerOpen(false)}
        onSubmit={handleSave}
      />
    </div>
  );
}

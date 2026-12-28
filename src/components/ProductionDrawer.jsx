import { useEffect, useId, useRef, useState } from "react";
import { X, Trash2, Check, Plus, Minus, ChevronRight } from "lucide-react";
import InfoTip from "./InfoTip";
import SearchableSelect from "./SearchableSelect";
import {
  joinWithAnd,
  sentenceCase,
  decimalInput,
  numericText,
} from "../utils/text";
import { gmToKgDisplay, kgToGm } from "../utils/units";
import { BYPRODUCT_OPTIONS } from "../utils/byproducts";
import {
  PRODUCTION_TYPES,
  SOURCE_TYPES,
  WASTE_DIRECTIONS,
  byProductRow,
  cutFromByProduct,
  emptyProductionEntry,
  emptyBalancePatta,
  emptyByproduct,
  entryPattas,
  gmInto,
  isBlankEntry,
  sheetRow,
  sourceIdOf,
  totalGm,
  typed,
  usageParts,
} from "../utils/production";
import { useFocusTrap, useEnterAdvance } from "../utils/keyboard";

const FIELD =
  "w-full rounded-md border px-3 py-2.5 text-sm text-slate-700 " +
  "placeholder:text-slate-400 focus:outline-none focus:ring-1";
const ROW_FIELD =
  "rounded-md border border-slate-300 px-3 py-2.5 text-sm text-slate-700 " +
  "placeholder:text-slate-400 focus:outline-none focus:ring-1 " +
  "focus:border-[#1E4D96] focus:ring-[#1E4D96]/30";

const OK_BORDER =
  "border-slate-300 focus:border-[#1E4D96] focus:ring-[#1E4D96]/30";
const BAD_BORDER = "border-rose-400 focus:border-rose-500 focus:ring-rose-300";

/* ------------------------------- validation -------------------------------- */

// Sizes and weights are amounts: filled in, they have to be above zero.
const notPositive = (v) => typed(v) && !(Number(v) > 0);
const sumGm = (rows = []) => rows.reduce((s, r) => s + kgToGm(r.qty), 0);
const byproductName = (b) =>
  b.name === "Other" ? (b.customName || "").trim() : b.name;

/** What the entry is cut from, as it reads mid-sentence. */
const sourceNoun = (e) => (cutFromByProduct(e) ? "byproduct" : "sheet");

/** "9X120P M6" — how the backend names a product or offcut cut from `source`. */
const cutName = (size, source) =>
  typed(size) && source
    ? `${String(size).trim()}X${source.point ?? ""} ${source.grade ?? ""}`
        .trim()
        .toUpperCase()
    : "";

/** "120P M5" — the key byproducts cut from `source` go into stock under. */
const cutKey = (source) =>
  [source?.point, source?.grade].filter(Boolean).join(" ");

/**
 * Everything the drawer needs to know about one product entry: which fields to
 * outline, what it takes out of its source, what it adds to other stock, and
 * the first thing stopping it from saving (`problem`), mirroring the API's
 * rules for a production.
 *
 * "Entered" means typed into at all — a 0 counts as entered, so the pairing
 * rules and the greater-than-zero rules stay separate complaints rather than a
 * blank field and a 0 both reading as "missing".
 *
 * The product fields on an edit are the exception: there a 0 means "no
 * product", the same as blank.
 */
function checkEntry(e, { source, maxSize, isEdit = false }) {
  // 0 is a real answer here ("take nothing") and the API accepts it, so the
  // only thing wrong it can hold is a stray "." with no digits.
  const manualSet = typed(e.manualWeight);
  const manualInvalid = manualSet && Number.isNaN(Number(e.manualWeight));

  // productSize and productQty are optional but go together. A run can be saved
  // with neither, and without any byproducts.
  const entered = (v) => typed(v) && !(isEdit && Number(v) === 0);
  const sizeEntered = entered(e.productSize);
  const qtyEntered = entered(e.howMany);
  const productHalfDone = sizeEntered !== qtyEntered;
  const sizeNotPositive = sizeEntered && notPositive(e.productSize);
  const qtyNotPositive = qtyEntered && notPositive(e.howMany);
  const sizeNum = Number(e.productSize);
  const sizeInvalid =
    sizeEntered &&
    maxSize != null &&
    (Number.isNaN(sizeNum) || sizeNum > maxSize);

  // Each balance patta's size and quantity likewise go together, and sizes
  // must be unique within the entry: two offcuts at one size are one
  // raw-material row, and the API rejects the repeat. Compared as numbers so
  // "8" and "8.0" count as the same size.
  const pattas = entryPattas(e);
  const sizeCounts = pattas.reduce((m, b) => {
    if (typed(b.size) && Number(b.size) > 0) {
      const k = Number(b.size);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }, new Map());
  const balanceRows = pattas.map((b) => {
    const sizeIn = typed(b.size);
    const qtyIn = typed(b.qty);
    return {
      sizeIn,
      qtyIn,
      halfDone: sizeIn !== qtyIn,
      duplicate: sizeIn && sizeCounts.get(Number(b.size)) > 1,
      sizeBad: notPositive(b.size),
      qtyBad: notPositive(b.qty),
      // Tidied the way it's saved, so "10." reads as the 10 it goes in as.
      name: cutName(numericText(b.size), source),
    };
  });
  const balanceHalfDone = balanceRows.some((r) => r.halfDone);
  const balanceDuplicate = balanceRows.some((r) => r.duplicate);

  // Named in the order the fields appear, so the banner calls out only what
  // the user actually got wrong.
  const notPositiveNames = [
    sizeNotPositive && "product size",
    qtyNotPositive && "product quantity",
    balanceRows.some((r) => r.sizeBad) && "balance patta size",
    balanceRows.some((r) => r.qtyBad) && "balance patta quantity",
  ].filter(Boolean);

  const byproducts = e.byproducts || [];
  const byproductCount = byproducts.filter(
    (b) => byproductName(b) && Number(b.qty) > 0,
  ).length;
  const balanceCount = pattas.filter(
    (b) => Number(b.size) > 0 && Number(b.qty) > 0,
  ).length;

  const balanceGm = sumGm(pattas);
  // A byproduct row with no name isn't saved, so it isn't counted either.
  const named = byproducts.filter((b) => byproductName(b));
  // What saving this entry takes out of its source, and what it adds to which
  // stock: byproducts to byproducts, balance pattas to raw material.
  const usage = usageParts({
    manualGm: manualSet ? kgToGm(e.manualWeight) : null,
    productGm: kgToGm(e.howMany),
    byProductsGm: sumGm(named),
    balanceGm,
    wasteGm: kgToGm(e.wasteQty),
    wasteDirection: e.wasteDirection,
  });
  const made = [
    ...named.map((b) => ({
      row: byProductRow(byproductName(b), cutKey(source)),
      gm: kgToGm(b.qty),
    })),
    ...pattas.map((b, i) => ({
      row: sheetRow(balanceRows[i].name),
      gm: kgToGm(b.qty),
    })),
  ];

  // Once a card has something to save, a missing source or type is the reason
  // it can't be — flag it rather than leave a silently disabled button.
  const started =
    sizeEntered ||
    qtyEntered ||
    typed(e.wasteQty) ||
    byproductCount > 0 ||
    balanceCount > 0;
  const sourceMissing = started && !sourceIdOf(e);
  const typeMissing = started && !e.productionType;

  const problem = !sourceIdOf(e)
    ? `Select a ${sourceNoun(e)} to cut from.`
    : manualInvalid
      ? "Manual weight needs a number. Enter one, or leave it blank."
      : !e.productionType
        ? "Choose the production type."
        : !e.productionDate
          ? "Pick the production date."
          : notPositiveNames.length
            ? `${sentenceCase(joinWithAnd(notPositiveNames))} must be greater than 0.`
            : sizeInvalid
              ? `Product size can be at most ${maxSize} for this sheet.`
              : productHalfDone
                ? "Product size and quantity go together. Fill both, or clear both to record byproducts only."
                : balanceHalfDone
                  ? "Each balance patta needs both a size and a quantity."
                  : balanceDuplicate
                    ? "Each balance patta size can only be used once. Merge the repeated rows."
                    : "";

  return {
    sizeEntered,
    qtyEntered,
    productHalfDone,
    sizeNotPositive,
    qtyNotPositive,
    sizeInvalid,
    manualSet,
    manualInvalid,
    balanceRows,
    balanceGm,
    balanceCount,
    byproductCount,
    usage,
    made,
    productName:
      sizeEntered && !sizeNotPositive ? cutName(e.productSize, source) : "",
    // A balance-patta mistake keeps the extras section open so it can't hide.
    extrasError: balanceRows.some(
      (r) => r.halfDone || r.duplicate || r.sizeBad || r.qtyBad,
    ),
    sourceMissing,
    typeMissing,
    problem,
    // Surfaced in the footer only once something typed is actually wrong — an
    // untouched form shouldn't open scolding the user for the fields it needs.
    showProblem:
      sourceMissing ||
      manualInvalid ||
      typeMissing ||
      notPositiveNames.length > 0 ||
      sizeInvalid ||
      productHalfDone ||
      balanceHalfDone ||
      balanceDuplicate,
  };
}

/* ------------------------------ building blocks ----------------------------- */

/** The "+ Add …" button under a repeatable list. */
function AddRowButton({ onClick, className = "", children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-md border border-dashed border-[#1E4D96]/40 px-3 py-2 text-xs font-semibold text-[#1E4D96] transition-colors hover:border-[#1E4D96] hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E4D96]/40 ${className}`}
    >
      <Plus size={14} strokeWidth={2.5} />
      {children}
    </button>
  );
}

/**
 * Select Sheet or Select Byproduct (`noun`), searchable. The list runs long
 * (every size, point and grade), so typing "13x19" narrows it down.
 * SearchableSelect works in names while the entry stores an id: picking a name
 * sets the id, the box shows the picked one's name whenever you're not typing,
 * and leaving it half-typed puts the current pick back rather than keeping
 * text that doesn't match anything.
 */
function SourcePicker({ noun, options, value, onChange, invalid }) {
  // null = not typing, so show the selected one's name.
  const [query, setQuery] = useState(null);
  const selected = options.find((s) => s.id === value) || null;

  const handleChange = (text) => {
    const t = text.trim().toLowerCase();
    const match = t && options.find((s) => s.name.toLowerCase() === t);
    if (match) {
      onChange(match.id);
      setQuery(null);
    } else {
      setQuery(text);
    }
  };

  return (
    <div
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setQuery(null);
      }}
    >
      <SearchableSelect
        value={query ?? selected?.name ?? ""}
        onChange={handleChange}
        options={options.map((s) => s.name)}
        placeholder={`Search or select a ${noun}`}
        invalid={invalid}
        allowCustom={false}
        showAllOnExact
        noun={noun}
        emptyText={`No ${noun}s in stock`}
        inputProps={{
          "data-entry-first": true,
          "aria-label": `Select ${noun}`,
        }}
      />
    </div>
  );
}

const CHOICE =
  "inline-flex items-center justify-center gap-1 rounded-md border px-3 " +
  "text-xs font-semibold transition-colors focus:outline-none " +
  "focus-visible:ring-2 focus-visible:ring-[#1E4D96]/40";
const CHOICE_ON = "border-[#1E4D96] bg-[#EEF3FB] text-[#1E4D96]";
const CHOICE_OFF =
  "border-slate-300 bg-white text-slate-500 hover:border-slate-400 hover:bg-slate-50";

/** Sheet or byproduct: a run is cut from one of them, never both. */
function SourceToggle({ value, onChange }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs font-semibold text-slate-600">Cut From</span>
      <div role="radiogroup" aria-label="Cut from" className="flex gap-2">
        {SOURCE_TYPES.map((t) => (
          <button
            key={t.value}
            type="button"
            role="radio"
            aria-checked={value === t.value}
            onClick={() => onChange(t.value)}
            className={`${CHOICE} py-1.5 ${value === t.value ? CHOICE_ON : CHOICE_OFF}`}
          >
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Waste, and which way it moves the source's stock. Each sign carries its word
 * because a bare − and + beside a number reads as a stepper: someone nudging
 * the amount up would flip the stock the wrong way without noticing.
 */
function WasteField({ entry, manualSet, onChange }) {
  const id = useId();
  const noun = sourceNoun(entry);
  return (
    <div>
      {/* Not a wrapping <label> like Field: clicking the text would then press
          the first button inside it instead of focusing the box. */}
      <div className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-slate-600">
        <label htmlFor={id}>Waste (In kg)</label>
        <InfoTip
          text={`Scrap from this run. Reduce takes it out of the ${noun}'s stock, Add puts it back. It isn't added to any other stock.`}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <div role="radiogroup" aria-label="Waste direction" className="flex gap-2">
          {WASTE_DIRECTIONS.map((d) => {
            const on = entry.wasteDirection === d.value;
            const Icon = d.value === "add" ? Plus : Minus;
            return (
              <button
                key={d.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChange({ wasteDirection: d.value })}
                className={`${CHOICE} py-2.5 ${on ? CHOICE_ON : CHOICE_OFF}`}
              >
                <Icon size={13} strokeWidth={2.5} />
                {d.label}
              </button>
            );
          })}
        </div>
        <input
          id={id}
          inputMode="decimal"
          value={entry.wasteQty}
          onChange={(ev) => onChange({ wasteQty: decimalInput(ev.target.value) })}
          placeholder="kg"
          className={`${FIELD} ${OK_BORDER} min-w-0 grow basis-24`}
        />
      </div>
      <p className="mt-1.5 text-xs text-slate-400">
        {manualSet
          ? "Recorded only, because a manual weight is set."
          : entry.wasteDirection === "add"
            ? `Added back to the ${noun}'s stock.`
            : `Taken out of the ${noun}'s stock.`}
      </p>
    </div>
  );
}

function Field({ label, required, info, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-slate-600">
        {label}
        {required && <span className="text-rose-500">*</span>}
        {info && <InfoTip text={info} />}
      </span>
      {children}
    </label>
  );
}

/** A small heading inside a product card's extras. */
function SubHeading({ title, info }) {
  return (
    <p className="mb-2 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
      {title}
      <span className="font-normal normal-case tracking-normal text-slate-400">
        (optional)
      </span>
      {info && <InfoTip text={info} />}
    </p>
  );
}

/** What's hidden behind a collapsed extras toggle, in one line. */
function extrasSummary(c) {
  const parts = [
    c.balanceCount > 0 &&
      `${c.balanceCount} balance patta${c.balanceCount === 1 ? "" : "s"}`,
    c.byproductCount > 0 &&
      `${c.byproductCount} byproduct${c.byproductCount === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "None added";
}

/* -------------------------------- entry card -------------------------------- */

/**
 * One product — a complete production of its own: what it's cut from, how much
 * of it, type and date, then size, weight, bundles and waste, with its balance
 * patta and byproducts behind a toggle. `onChange` takes a patch, or a
 * function of the entry returning one.
 */
function EntryCard({
  entry,
  index,
  numbered,
  check: c,
  // The in-stock sheets or byproducts, whichever this entry is cut from.
  options,
  source,
  availableGm,
  creditGm,
  maxSize,
  canRemove,
  onChange,
  onRemove,
}) {
  const open = entry.expanded || c.extrasError;
  const title = numbered ? `Product ${index + 1}` : "Product";
  const fromByProduct = cutFromByProduct(entry);
  const noun = sourceNoun(entry);

  const updateBalance = (i, patch) =>
    onChange((e) => ({
      balancePattas: e.balancePattas.map((b, idx) =>
        idx === i ? { ...b, ...patch } : b,
      ),
    }));
  // Removing the only row just clears it, so there's always a row to type in.
  const removeBalance = (i) =>
    onChange((e) => ({
      balancePattas:
        e.balancePattas.length === 1
          ? [emptyBalancePatta()]
          : e.balancePattas.filter((_, idx) => idx !== i),
    }));
  const updateByproduct = (i, patch) =>
    onChange((e) => ({
      byproducts: e.byproducts.map((b, idx) =>
        idx === i ? { ...b, ...patch } : b,
      ),
    }));
  const removeByproduct = (i) =>
    onChange((e) => ({
      byproducts: e.byproducts.filter((_, idx) => idx !== i),
    }));

  return (
    <section
      data-entry={entry.key}
      className="rounded-xl border border-slate-200 bg-white"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {numbered && (
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-[#1E4D96]">
              {index + 1}
            </span>
          )}
          <h4 className="shrink-0 text-sm font-semibold text-slate-800">
            {title}
          </h4>
          <InfoTip text="Leave the product fields blank to record a byproduct-only run." />
          {c.productName && (
            <span className="truncate rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              {c.productName}
            </span>
          )}
        </div>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${title.toLowerCase()}`}
            title="Remove product"
            className="-my-1 rounded-md p-2 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>

      <div className="space-y-4 p-4">
        {/* What this run was cut from, how much of it, how, and when */}
        <SourceToggle
          value={entry.sourceType}
          onChange={(sourceType) => onChange({ sourceType })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Field label={`Select ${sentenceCase(noun)}`} required>
              {/* In-stock ones only. The one already picked stays listed even
                  when it has none, or an edit whose run used up its sheet
                  would open with nothing selected. Keyed so a half-typed
                  search doesn't carry over to the other list. */}
              <SourcePicker
                key={entry.sourceType}
                noun={noun}
                options={
                  source && !options.includes(source)
                    ? [...options, source]
                    : options
                }
                value={sourceIdOf(entry)}
                onChange={(id) =>
                  onChange(
                    fromByProduct
                      ? { byProductInventoryId: id }
                      : { rawMaterialId: id },
                  )
                }
                invalid={c.sourceMissing}
              />
            </Field>
            {source && (
              <div className="mt-1.5 flex items-center gap-1 text-xs text-slate-500">
                <span className="font-medium text-slate-600">Weight:</span>
                <span
                  className={`font-semibold ${availableGm > 0 ? "text-slate-800" : "text-amber-600"}`}
                >
                  {gmToKgDisplay(availableGm)} kg
                </span>
                <InfoTip
                  text={
                    creditGm > 0
                      ? `In kg. Includes the ${gmToKgDisplay(creditGm)} kg this run currently uses, which is freed up when you save it again.`
                      : creditGm < 0
                        ? `In kg. Leaves out the ${gmToKgDisplay(-creditGm)} kg this run added, which is taken back out when you save it again.`
                        : "This value is in kg."
                  }
                />
              </div>
            )}
          </div>

          <div>
            <Field
              label="Manual Weight (In kg)"
              info={`Optional. Enter the full weight taken for this run, leftovers included, and exactly that comes out of the ${noun}'s stock. Left blank, it's added up from what you enter below.`}
            >
              <input
                inputMode="decimal"
                value={entry.manualWeight}
                disabled={!source}
                onChange={(ev) =>
                  onChange({ manualWeight: decimalInput(ev.target.value) })
                }
                placeholder="kg"
                className={`${FIELD} ${c.manualInvalid ? BAD_BORDER : OK_BORDER} disabled:cursor-not-allowed disabled:bg-slate-50`}
              />
            </Field>
            <p
              className={`mt-1.5 text-xs ${c.manualInvalid ? "text-rose-600" : "text-slate-400"}`}
            >
              {!source
                ? `Select a ${noun} first.`
                : c.manualInvalid
                  ? "Enter a number, or leave it blank."
                  : c.manualSet
                    ? `Exactly this much comes out of the ${noun}.`
                    : "Leave blank to calculate automatically."}
            </p>
          </div>

          {/* Recorded on the production only */}
          <Field
            label="Production Type"
            required
            info="How many lines this run was cut on. Recorded on the production record; it doesn't change any stock figure."
          >
            <select
              value={entry.productionType}
              onChange={(ev) => onChange({ productionType: ev.target.value })}
              className={`${FIELD} ${c.typeMissing ? BAD_BORDER : OK_BORDER} ${
                entry.productionType ? "text-slate-700" : "text-slate-400"
              }`}
            >
              <option value="">-- Select Type --</option>
              {PRODUCTION_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Production Date" required>
            <input
              type="date"
              value={entry.productionDate}
              max={new Date().toISOString().split("T")[0]}
              onChange={(ev) => onChange({ productionDate: ev.target.value })}
              className={`${FIELD} ${OK_BORDER}`}
            />
          </Field>
        </div>

        {/* Product size and weight, then bundles and waste */}
        <div className="space-y-4 border-t border-dashed border-slate-200 pt-4">
          <div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Product Size">
                <input
                  value={entry.productSize}
                  inputMode="decimal"
                  onChange={(ev) =>
                    onChange({ productSize: decimalInput(ev.target.value) })
                  }
                  placeholder={maxSize != null ? `Max ${maxSize}` : "e.g. 101"}
                  className={`${FIELD} ${
                    c.sizeInvalid ||
                    c.sizeNotPositive ||
                    (c.productHalfDone && !c.sizeEntered)
                      ? BAD_BORDER
                      : OK_BORDER
                  }`}
                />
              </Field>
              <Field label="Products (In kg)">
                <input
                  inputMode="decimal"
                  value={entry.howMany}
                  onChange={(ev) => onChange({ howMany: decimalInput(ev.target.value) })}
                  placeholder="kg"
                  className={`${FIELD} ${
                    c.qtyNotPositive || (c.productHalfDone && !c.qtyEntered)
                      ? BAD_BORDER
                      : OK_BORDER
                  }`}
                />
              </Field>
            </div>
            {c.sizeNotPositive ? (
              <p className="mt-1.5 text-xs text-rose-600">
                Product size must be greater than 0.
              </p>
            ) : c.sizeInvalid ? (
              <p className="mt-1.5 text-xs text-rose-600">
                Product size can be at most {maxSize} for this sheet.
              </p>
            ) : (
              // A byproduct has no size of its own, so nothing limits this one.
              maxSize != null && (
                <p className="mt-1.5 text-xs text-slate-400">
                  Sheet size {source.size}, so product size can go up to {maxSize}
                  .
                </p>
              )
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Product Bundles"
              info="How many bundles this run produced. It's a count, not a weight. Optional, and recorded on the production only."
            >
              <input
                inputMode="numeric"
                value={entry.productBundles}
                onChange={(ev) =>
                  onChange({
                    productBundles: ev.target.value.replace(/[^0-9]/g, ""),
                  })
                }
                placeholder="e.g. 10"
                className={`${FIELD} ${OK_BORDER}`}
              />
            </Field>
            <WasteField
              entry={entry}
              manualSet={c.manualSet}
              onChange={onChange}
            />
          </div>
        </div>

        {/* Extras toggle */}
        <div className="rounded-lg border border-slate-200">
          <button
            type="button"
            onClick={() => onChange({ expanded: !open })}
            aria-expanded={open}
            className={`flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E4D96]/40 ${
              open
                ? "rounded-t-lg border-b border-slate-200 bg-slate-50"
                : "rounded-lg"
            }`}
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <ChevronRight
                size={14}
                className={`text-slate-400 transition-transform ${open ? "rotate-90" : ""}`}
              />
              {fromByProduct ? "Byproducts" : "Balance patta & byproducts"}
            </span>
            {!open && (
              <span className="truncate text-xs text-slate-400">
                {extrasSummary(c)}
              </span>
            )}
          </button>

          {open && (
            <div className="space-y-5 p-3">
              {/* Balance patta — usable offcuts that go back to raw material.
                  Only a sheet can leave one. */}
              {!fromByProduct && (
                <div>
                  <SubHeading
                    title="Balance Patta"
                    info="Sheet left over at a smaller size. Each one returns to raw-material stock under its size plus the source sheet's point and grade, so it can be cut again later. Add a row for every offcut size."
                  />
                  <div className="space-y-3">
                    {entry.balancePattas.map((b, i) => {
                      const row = c.balanceRows[i];
                      return (
                        <div key={i}>
                          <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-3">
                            <input
                              value={b.size}
                              inputMode="decimal"
                              aria-label={`Balance patta ${i + 1} size`}
                              onChange={(ev) =>
                                updateBalance(i, {
                                  size: decimalInput(ev.target.value),
                                })
                              }
                              placeholder="Size, e.g. 8.5"
                              className={`${FIELD} ${
                                row.sizeBad ||
                                row.duplicate ||
                                (row.halfDone && !row.sizeIn)
                                  ? BAD_BORDER
                                  : OK_BORDER
                              }`}
                            />
                            <input
                              inputMode="decimal"
                              value={b.qty}
                              aria-label={`Balance patta ${i + 1} quantity in kg`}
                              onChange={(ev) =>
                                updateBalance(i, { qty: decimalInput(ev.target.value) })
                              }
                              placeholder="Qty (kg)"
                              className={`${FIELD} ${
                                row.qtyBad || (row.halfDone && !row.qtyIn)
                                  ? BAD_BORDER
                                  : OK_BORDER
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => removeBalance(i)}
                              disabled={
                                entry.balancePattas.length === 1 &&
                                !row.sizeIn &&
                                !row.qtyIn
                              }
                              aria-label={`Remove balance patta ${i + 1}`}
                              title="Remove"
                              className="rounded-md p-2.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                          {row.sizeBad || row.qtyBad ? (
                            <p className="mt-1.5 text-xs text-rose-600">
                              {sentenceCase(
                                joinWithAnd([
                                  row.sizeBad && "size",
                                  row.qtyBad && "quantity",
                                ]),
                              )}{" "}
                              must be greater than 0.
                            </p>
                          ) : row.duplicate ? (
                            <p className="mt-1.5 text-xs text-rose-600">
                              Size {String(b.size).trim()} is already used in
                              another row.
                            </p>
                          ) : (
                            row.name && (
                              <p className="mt-1.5 text-xs text-slate-400">
                                Goes to raw material:{" "}
                                <span className="font-medium text-slate-500">
                                  {row.name}
                                </span>
                              </p>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <AddRowButton
                      onClick={() =>
                        onChange((e) => ({
                          balancePattas: [
                            ...e.balancePattas,
                            emptyBalancePatta(),
                          ],
                        }))
                      }
                    >
                      Add Balance Patta
                    </AddRowButton>
                    {c.balanceGm > 0 && (
                      <span className="text-xs text-slate-500">
                        Total:{" "}
                        <span className="font-semibold text-slate-700">
                          {gmToKgDisplay(c.balanceGm)} kg
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Byproducts */}
              <div>
                <SubHeading
                  title="Byproducts"
                  info="Enter each byproduct quantity in kg."
                />
                <div className="space-y-3">
                  {entry.byproducts.map((b, i) => (
                    <div key={i} className="space-y-2">
                      <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-3">
                        <select
                          value={b.name}
                          aria-label={`Byproduct ${i + 1} name`}
                          onChange={(ev) =>
                            updateByproduct(i, { name: ev.target.value })
                          }
                          className={`${ROW_FIELD} min-w-0 ${b.name ? "text-slate-700" : "text-slate-400"}`}
                        >
                          <option value="">Byproduct name</option>
                          {BYPRODUCT_OPTIONS.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                          <option value="Other">Other</option>
                        </select>
                        <input
                          inputMode="decimal"
                          value={b.qty}
                          aria-label={`Byproduct ${i + 1} quantity in kg`}
                          onChange={(ev) =>
                            updateByproduct(i, { qty: decimalInput(ev.target.value) })
                          }
                          placeholder="Qty (kg)"
                          className={`${ROW_FIELD} min-w-0`}
                        />
                        <button
                          type="button"
                          onClick={() => removeByproduct(i)}
                          disabled={entry.byproducts.length === 1}
                          aria-label={`Remove byproduct ${i + 1}`}
                          title="Remove"
                          className="rounded-md p-2.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                      {b.name === "Other" && (
                        <input
                          value={b.customName}
                          onChange={(ev) =>
                            updateByproduct(i, { customName: ev.target.value })
                          }
                          placeholder="Enter byproduct name"
                          className={`${ROW_FIELD} w-full`}
                        />
                      )}
                    </div>
                  ))}
                </div>
                <AddRowButton
                  className="mt-3"
                  onClick={() =>
                    onChange((e) => ({
                      byproducts: [...e.byproducts, emptyByproduct()],
                    }))
                  }
                >
                  Add Byproduct
                </AddRowButton>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------- drawer ---------------------------------- */

/**
 * ProductionDrawer
 * "Cut products from a sheet or a byproduct" form. Each product card is a
 * complete production — its own source, type and date — saved as its own record
 * (POST /productions takes them as a batch). An edit is a single product, since
 * PUT /productions/:id updates one record. All weight inputs are in kg; the
 * parent converts to grams.
 *
 * `sheets` and `byProducts` share one shape: { id, name, size, point, grade,
 * totalQtyGm, row }. `row` is what byproducts and balance pattas made here are
 * matched against, to tell when they go back into that same stock. A byproduct
 * also has its `byProductName`.
 */
export default function ProductionDrawer({
  open,
  mode,
  formState,
  setFormState,
  sheets = [],
  byProducts = [],
  // On an edit, what this run has already done to stock: { sourceId, usedGm,
  // made }, `made` being the byproducts and balance pattas it added, each as
  // { row, gm }.
  savedRun = null,
  saving,
  onClose,
  onSubmit,
}) {
  const isAdd = mode === "add";
  const panelRef = useRef(null);
  // Tab stays in the drawer; Enter walks to the next field.
  useFocusTrap(panelRef, open);
  const onPanelKeyDown = useEnterAdvance(panelRef);
  // The card just added, so its first field can take focus once it renders.
  const focusEntryRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() =>
      panelRef.current?.querySelector("[data-entry-first]")?.focus(),
    );
    return () => cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  const entries = formState.entries || [];

  useEffect(() => {
    const key = focusEntryRef.current;
    if (!key) return;
    focusEntryRef.current = null;
    const card = panelRef.current?.querySelector(`[data-entry="${key}"]`);
    card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    card?.querySelector("[data-entry-first]")?.focus({ preventScroll: true });
  }, [entries.length]);

  const setEntry = (key, patch) =>
    setFormState((f) => ({
      ...f,
      entries: f.entries.map((e) =>
        e.key === key
          ? { ...e, ...(typeof patch === "function" ? patch(e) : patch) }
          : e,
      ),
    }));
  const addEntry = () => {
    const entry = emptyProductionEntry();
    focusEntryRef.current = entry.key;
    setFormState((f) => ({ ...f, entries: [...f.entries, entry] }));
  };
  const removeEntry = (key) =>
    setFormState((f) => ({
      ...f,
      entries: f.entries.filter((e) => e.key !== key),
    }));

  // ── Sources (sheets and byproducts) ─────────────────────────────────────
  // On an edit the stock figures already include this run, so re-saving it
  // unchanged would read as cutting it twice. Undo it to get what it really has
  // to work with: what it used goes back to the source it was saved against,
  // and what it added comes back out of the stock it went into.
  const creditFor = (source) =>
    source && savedRun
      ? (source.id === savedRun.sourceId ? savedRun.usedGm : 0) -
        gmInto(source, savedRun.made)
      : 0;
  const availableFor = (source) =>
    source ? source.totalQtyGm + creditFor(source) : 0;
  // Null for a byproduct, which has no size: the API doesn't limit those.
  const maxSizeFor = (source) =>
    source && source.size !== "" && !Number.isNaN(Number(source.size))
      ? Number(source.size) + 1
      : null;
  // What the pickers offer: only what has stock to cut. Measured with the
  // edit's credit, so the source this run already emptied still counts.
  const inStockSheets = sheets.filter((s) => availableFor(s) > 0);
  const inStockByProducts = byProducts.filter((b) => availableFor(b) > 0);

  // ── Entries ─────────────────────────────────────────────────────────────
  const cards = entries.map((e) => {
    const list = cutFromByProduct(e) ? byProducts : sheets;
    const source = list.find((s) => s.id === sourceIdOf(e)) || null;
    const maxSize = maxSizeFor(source);
    return {
      source,
      maxSize,
      check: checkEntry(e, { source, maxSize, isEdit: !isAdd }),
    };
  });
  // Untouched cards are dropped on save — unless every card is untouched,
  // in which case the first one still has to be filled in.
  const allBlank = entries.every(isBlankEntry);
  const saved = entries
    .map((e, i) => ({ i, blank: isBlankEntry(e), check: cards[i].check }))
    .filter((x) => allBlank || !x.blank);
  const savedCount = allBlank ? 0 : saved.length;

  // What's left of each source once every card cutting it is saved — two cards
  // on the same sheet both come out of the same stock. The same parts make the
  // total and the working shown under it, so the two can't disagree.
  const sourceUsage = [];
  cards.forEach(({ source, check }) => {
    if (!source) return;
    let row = sourceUsage.find((r) => r.source.id === source.id);
    if (!row) sourceUsage.push((row = { source, parts: [], count: 0 }));
    row.count += 1;
    check.usage.forEach((p) => {
      const same = row.parts.find(
        (x) => x.label === p.label && x.gm < 0 === p.gm < 0,
      );
      if (same) same.gm += p.gm;
      else row.parts.push({ ...p });
    });
  });
  // What's made here can go into one of those same stocks: Scrap left over from
  // cutting that Scrap, or a balance patta of the sheet's own size. It counts as
  // used above, so put it back.
  const made = cards.flatMap((c) => (c.source ? c.check.made : []));
  sourceUsage.forEach(({ source, parts }) => {
    const gm = gmInto(source, made);
    if (!gm) return;
    const what = source.byProductName ?? "balance patta";
    parts.push({ label: `${what} added back`, gm: -gm });
  });

  const numbered = entries.length > 1;
  const firstProblem = saved.find((x) => x.check.problem);

  // Why the submit button is off — a silently disabled button is a dead end.
  const blockedReason = firstProblem
    ? `${numbered ? `Product ${firstProblem.i + 1}: ` : ""}${firstProblem.check.problem}`
    : "";

  const canSubmit = !blockedReason;
  const showBlockedReason = saved.some((x) => x.check.showProblem);

  function handleSubmit(e) {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit(e);
  }

  const submitLabel = saving
    ? isAdd
      ? "Adding…"
      : "Updating…"
    : !isAdd
      ? "Update Product"
      : savedCount > 1
        ? `Add ${savedCount} Products`
        : "Add Product";

  return (
    <div
      className={`fixed inset-0 z-50 ${open ? "" : "pointer-events-none"}`}
      aria-hidden={!open}
      /* Closed but still mounted — without this its fields stay in the page's
         tab order and Tab walks through an invisible form. */
      inert={!open}
    >
      <div
        onClick={onClose}
        className={`absolute inset-0 bg-slate-900/40 transition-opacity duration-300 ${
          open ? "opacity-100" : "opacity-0"
        }`}
      />

      <div
        ref={panelRef}
        onKeyDown={onPanelKeyDown}
        role="dialog"
        aria-modal="true"
        aria-label={isAdd ? "Add Product" : "Edit Product"}
        className={`absolute right-0 top-0 flex h-full w-full max-w-2xl flex-col bg-white shadow-xl transition-transform duration-300 ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-lg font-bold text-slate-900">
              {isAdd ? "Add Product" : "Edit Product"}
            </h3>
            <p className="text-xs text-slate-400">
              {isAdd
                ? "Cut one or more products from a sheet or a byproduct"
                : "Cut products from a sheet or a byproduct"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-m-2 rounded-md p-2 text-slate-400 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E4D96]/50"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <form
          id="production-form"
          onSubmit={handleSubmit}
          noValidate
          className="flex-1 space-y-4 overflow-y-auto bg-slate-50/60 px-6 py-5"
        >
          {entries.map((entry, i) => (
            <EntryCard
              key={entry.key}
              entry={entry}
              index={i}
              numbered={numbered}
              check={cards[i].check}
              options={
                cutFromByProduct(entry) ? inStockByProducts : inStockSheets
              }
              source={cards[i].source}
              availableGm={availableFor(cards[i].source)}
              creditGm={creditFor(cards[i].source)}
              maxSize={cards[i].maxSize}
              canRemove={isAdd && entries.length > 1}
              onChange={(patch) => setEntry(entry.key, patch)}
              onRemove={() => removeEntry(entry.key)}
            />
          ))}

          {isAdd && (
            <AddRowButton
              onClick={addEntry}
              className="w-full justify-center py-3 text-sm"
            >
              Add Another Product
            </AddRowButton>
          )}
        </form>

        {/* Footer */}
        <div className="border-t border-slate-200">
          {showBlockedReason && blockedReason && (
            <p className="mx-6 mt-3 rounded-md bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600">
              {blockedReason}
            </p>
          )}
          {/* Sits here rather than mid-form so it stays visible while the
              fields above it scroll — it's the number you check before saving. */}
          {sourceUsage.length > 0 && (
            <div className="mx-6 mt-3 max-h-32 space-y-2 overflow-y-auto rounded-lg bg-slate-50 px-3 py-2">
              {sourceUsage.map(({ source, parts, count }) => {
                const availableGm = availableFor(source);
                const remainingGm = availableGm - totalGm(parts);
                return (
                  <div key={source.id}>
                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate text-xs font-medium text-slate-500">
                        Remaining in{" "}
                        <span className="font-semibold text-slate-700">
                          {source.name}
                        </span>
                        {count > 1 && (
                          <span className="font-normal text-slate-400">
                            {" "}
                            · {count} products
                          </span>
                        )}
                      </span>
                      {/* Negative is allowed — the backend lets stock go below
                          zero — so it's a heads-up, not an error. */}
                      <span
                        className={`shrink-0 text-sm font-semibold ${
                          remainingGm < 0
                            ? "text-amber-600"
                            : "text-emerald-600"
                        }`}
                        title={
                          remainingGm < 0
                            ? "This stock will go negative. Saving is still allowed."
                            : undefined
                        }
                      >
                        {gmToKgDisplay(remainingGm)} kg
                        {remainingGm < 0 && (
                          <span className="ml-1 text-[11px] font-medium">
                            (negative)
                          </span>
                        )}
                      </span>
                    </div>
                    {/* The working: "1,200 kg − 1,000 product + 5 waste". */}
                    {parts.length > 0 && (
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {gmToKgDisplay(availableGm)} kg
                        {parts.map(
                          (p) =>
                            ` ${p.gm < 0 ? "+" : "−"} ${gmToKgDisplay(Math.abs(p.gm))} ${p.label}`,
                        )}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex items-center justify-end gap-3 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-5 py-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="production-form"
              disabled={saving || !canSubmit}
              title={blockedReason || undefined}
              className="inline-flex items-center gap-2 rounded-md bg-[#1E4D96] px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1A3F7A] disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E4D96]/50"
            >
              {!isAdd && <Check size={16} strokeWidth={2.5} />}
              {submitLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { ActionForm, SubmitSlot } from "@/components/forms/ActionForm";
import { useFormDialog } from "@/components/forms/FormDialog";
import { Field, InfoTip } from "@/components/ui/Field";
import { Combobox, Select } from "@/components/ui/Dropdown";
import { DatePicker } from "@/components/ui/DatePicker";
import { ghostButtonClass, inputClass, warnCalloutClass } from "@/components/ui/styles";
import { formatDay } from "@/lib/dashboard";
import { conversionUnitOptions, convertAmount, defaultConversionUnit, findUnit, formatQuantity } from "@/lib/units";
import { previewConversionAction, recordConversionAction, scanBottleAction, type PreviewResult } from "./actions";

/** An item the lab holds that can be taken, with what the shelf has of it here. */
export interface StockOption {
  id: string;
  name: string;
  available: number;
  /** True when `available` counts loose pieces of a pack item. */
  inPieces: boolean;
  unitOfMeasure: string;
  /** Set for an item in labelled bottles: the amount in opened ones, and how many are still sealed. */
  bottles: { open: number; sealed: number } | null;
}

/** An existing item that can be made, with the unit it is counted in. */
export interface OutputOption {
  name: string;
  unitOfMeasure: string;
  /** Set for an item counted in tests: its tests per bottle are fixed. */
  testsPerUnit: number | null;
}

interface Props {
  workLocationId: string;
  /** What the lab holds on the shelf now, so only items that can actually be taken are offered. */
  items: StockOption[];
  /** Existing items that can be made, offered as suggestions. Any other name adds a new item. */
  outputItems: OutputOption[];
  /** Today as YYYY-MM-DD, from the server, so the earliest pickable expiry date is the same on server and screen. */
  today: string;
}

interface TakeLine {
  key: number;
  itemId: string;
  quantity: string;
  unit: string;
}

interface MakeLine {
  key: number;
  name: string;
  quantity: string;
  unit: string;
  /** Optional: how many bottles the amount is split into. */
  bottles: string;
  /** Optional: tests in each bottle. */
  tests: string;
}

const n = (v: number) => formatQuantity(v);

/** The amount typed as a number above 0, or null while it is empty or not a number. Decimals are fine (0.5). */
const amountOf = (text: string) => {
  const v = Number(text);
  return text.trim() !== "" && Number.isFinite(v) && v > 0 ? v : null;
};

const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

// The Inputs and Outputs tables share one look: a grey header row with the column names, then one row per item, with a
// cross at the end of each row to remove it. Below a table sits its Add button.
const tableBoxClass = "overflow-hidden rounded-xl border border-line";
const tableHeadClass = "hidden gap-3 bg-page px-4 py-3 text-[13px] font-medium text-muted sm:grid";
const tableRowClass = "grid items-start gap-3 border-t border-line px-4 py-3 first:border-t-0 sm:border-t";
const columns = "sm:grid-cols-[minmax(0,1fr)_8rem_10rem_3.5rem]";
// The one output row, with its expiry date on the same line. No `overflow-hidden`, so the expiry tooltip is not cut off.
const outputColumns = "sm:grid-cols-[minmax(0,1fr)_6rem_6rem_6rem_6.5rem_11rem]";
const sectionTitleClass = "text-base font-semibold";
const star = <span className="text-red-600"> *</span>;

/**
 * The cross at the end of a row. While the row can be removed it is a soft red filled button with a white cross; on the
 * only row left (which cannot be removed) it is a plain muted cross.
 */
function RemoveButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      aria-label="Remove this line"
      title="Remove this line"
      onClick={onClick}
      disabled={disabled}
      className={`flex h-10 w-14 items-center justify-center rounded-lg transition-colors ${
        disabled ? "cursor-not-allowed text-muted opacity-60" : "bg-red-400 text-white hover:bg-red-500"
      }`}
    >
      <svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M5 5l10 10M15 5L5 15" />
      </svg>
    </button>
  );
}

/**
 * The Convert stock pop-up. Two tables, Inputs and Outputs. In Inputs the scientist picks an item on the shelf and types
 * how much of it to take, in any unit of its kind. The amount is kept in the item's own unit (0.1 L stays 0.1 L, up to
 * 6 decimals). In Outputs they pick or
 * type what is made, how much, in any unit, and when it expires, all on one line. Add Input gives several items
 * (formalin and water into a dilute solution). Nothing is set up in advance and no ratio is enforced. The screen asks the
 * server what that would do and shows the expiry, the label code and which items are new before anything is saved. The Convert button stays off until the preview on screen matches what is typed.
 */
export function ConversionForm({ workLocationId, items, outputItems, today }: Props) {
  const dialog = useFormDialog();
  const nextKey = useRef(2);
  const [takes, setTakes] = useState<TakeLine[]>([{ key: 0, itemId: "", quantity: "", unit: defaultConversionUnit(null) }]);
  const [makes, setMakes] = useState<MakeLine[]>([{ key: 1, name: "", quantity: "", unit: defaultConversionUnit(null), bottles: "", tests: "" }]);
  const [expiresOn, setExpiresOn] = useState("");
  const [shown, setShown] = useState<{ key: string; result: PreviewResult } | null>(null);
  // Bottle labels scanned so far. One shows, and counts, only while its item is still on an input line.
  const [labels, setLabels] = useState<{ code: string; itemId: string; sealed: boolean }[]>([]);
  const [scanText, setScanText] = useState("");
  const [scanError, setScanError] = useState("");
  const usedLabels = labels.filter((l) => takes.some((t) => t.itemId === l.itemId));
  // Only the newest request may update the screen, so a slow answer for older input never shows.
  const newest = useRef(0);

  const patchTake = (key: number, patch: Partial<TakeLine>) => setTakes((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const patchMake = (key: number, patch: Partial<MakeLine>) => setMakes((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  /** Puts the item of each scanned label on an input line. The quantity is left for the user to type. */
  const scan = async (text: string) => {
    const codes = text.split(/[\s,]+/).filter(Boolean);
    if (codes.length === 0) return;
    setScanText("");
    setScanError("");
    for (const code of codes) {
      let found: Awaited<ReturnType<typeof scanBottleAction>>;
      try {
        found = await scanBottleAction(code, workLocationId);
      } catch {
        found = { ok: false, error: "Could not check that label just now. Scan it again." };
      }
      if (!found.ok) {
        setScanError(found.error);
        continue;
      }
      const { code: label, itemTypeId, sealed } = found;
      const item = items.find((i) => i.id === itemTypeId);
      if (!item) {
        setScanError(`${label} is of an item that has nothing on the shelf here.`);
        continue;
      }
      const unit = defaultConversionUnit(item.inPieces ? null : item.unitOfMeasure);
      // Reserved here, not inside the updater, which React may run twice.
      const newKey = nextKey.current++;
      setTakes((rows) => {
        if (rows.some((r) => r.itemId === item.id)) return rows;
        const empty = rows.find((r) => r.itemId === "");
        if (empty) return rows.map((r) => (r.key === empty.key ? { ...r, itemId: item.id, unit } : r));
        return rows.length >= 10 ? rows : [...rows, { key: newKey, itemId: item.id, quantity: "", unit }];
      });
      setLabels((all) => [...all.filter((l) => l.code !== label), { code: label, itemId: item.id, sealed }]);
    }
  };

  // The lines in the shape the server takes, once every line is complete.
  const takeLines = takes.map((t) => ({ itemTypeId: t.itemId, quantity: t.quantity.trim(), unit: t.unit.trim(), amount: amountOf(t.quantity) }));
  const makeLines = makes.map((m) => {
    const existing = outputItems.find((o) => sameName(o.name, m.name));
    return {
      name: m.name.replace(/\s+/g, " ").trim(),
      quantity: m.quantity.trim(),
      unit: m.unit.trim(),
      amount: amountOf(m.quantity),
      bottles: m.bottles.trim(),
      // An item already on the list keeps its own tests per bottle, or has none.
      testsPerBottle: existing ? String(existing.testsPerUnit ?? "") : m.tests.trim(),
    };
  });
  const complete =
    takeLines.every((l) => l.itemTypeId !== "" && l.amount !== null && l.unit !== "") &&
    makeLines.every((l) => l.name !== "" && l.amount !== null && l.unit !== "");

  const key = complete
    ? JSON.stringify([
        takeLines.map(({ itemTypeId, quantity, unit }) => ({ itemTypeId, quantity, unit })),
        makeLines.map(({ name, quantity, unit, bottles, testsPerBottle }) => ({ name, quantity, unit, bottles, testsPerBottle })),
        expiresOn,
      ])
    : null;

  useEffect(() => {
    if (!key) return;
    const ticket = ++newest.current;
    const [inputs, outputs, expires] = JSON.parse(key) as [
      { itemTypeId: string; quantity: string; unit: string }[],
      { name: string; quantity: string; unit: string; bottles: string; testsPerBottle: string }[],
      string,
    ];
    const timer = setTimeout(async () => {
      let result: PreviewResult;
      try {
        result = await previewConversionAction({ inputs, outputs, expiresOn: expires, locationId: workLocationId });
      } catch {
        result = { ok: false, error: "Could not check this just now. Check your connection and try again." };
      }
      if (ticket === newest.current) setShown({ key, result });
    }, 350);
    return () => clearTimeout(timer);
  }, [key, workLocationId]);

  const current = key !== null && shown?.key === key ? shown.result : null;
  const checking = key !== null && current === null;
  const preview = current?.ok ? current.preview : null;

  const linesJson = JSON.stringify({
    inputs: takeLines.map(({ itemTypeId, quantity, unit }) => ({ itemTypeId, quantity, unit })),
    outputs: makeLines.map(({ name, quantity, unit, bottles, testsPerBottle }) => ({ name, quantity, unit, bottles, testsPerBottle })),
  });

  const joinList = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? ""));
  const confirmText = preview
    ? `Use ${joinList(preview.inputs.map((l) => `${n(l.typed.quantity)} ${l.typed.unit} of ${l.itemName}`))} to make ${joinList(
        preview.outputs.map(
          (l) =>
            `${n(l.typed.quantity)} ${l.typed.unit} of ${l.itemName}` +
            (l.bottles && l.perBottle
              ? ` in ${l.bottles} ${l.bottles === 1 ? "bottle" : "bottles"} of ${n(l.perBottle)} ${l.bottleUnit}${l.testsPerBottle ? `, ${n(l.testsPerBottle)} tests each` : ""}`
              : ""),
        ),
      )}. ${preview.expiryDate ? `It expires ${formatDay(preview.expiryDate)}.` : "It does not expire."}${
        preview.outputs.some((l) => l.isNew)
          ? ` ${joinList(preview.outputs.filter((l) => l.isNew).map((l) => l.itemName))} will be added to the item list.`
          : ""
      } This cannot be edited afterwards.`
    : undefined;

  return (
    <ActionForm
      action={recordConversionAction}
      submitLabel="Convert Stock"
      confirm={confirmText}
      confirmTitle="Are you sure you want to convert this stock?"
      confirmLabel="Yes, convert"
      disabled={!preview}
      busyText="Recording the conversion..."
      submitSlot
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="locationId" value={workLocationId} />
      {/* The code the preview showed, sent back so the label the scientist saw is the one recorded. */}
      <input type="hidden" name="code" value={preview?.code ?? ""} />
      {/* Every line, with the amounts as typed. */}
      <input type="hidden" name="lines" value={linesJson} />
      {/* Only sealed bottles are opened by the conversion. An opened one is used without being listed. */}
      <input type="hidden" name="containerCodes" value={usedLabels.filter((l) => l.sealed).map((l) => l.code).join(" ")} />

      <div className="flex flex-col gap-1 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-muted">Scan a bottle label to pick its item.</span>
          <input
            autoComplete="off"
            spellCheck={false}
            placeholder="Bottle label"
            value={scanText}
            onChange={(e) => setScanText(e.target.value)}
            // A scanner ends with Enter: fill the input instead of converting.
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              void scan(e.currentTarget.value);
            }}
            onBlur={(e) => void scan(e.currentTarget.value)}
            className={`${inputClass} font-mono`}
          />
        </label>
        {scanError ? (
          <p role="alert" className="text-xs font-medium text-red-700">
            {scanError}
          </p>
        ) : null}
        {usedLabels.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {usedLabels.map((l) => (
              <li key={l.code} className="flex items-center gap-2 rounded-lg border border-line px-2 py-1 text-xs">
                <span className="font-mono">{l.code}</span>
                <span className="text-muted">{l.sealed ? "will be opened" : "already open"}</span>
                <button type="button" aria-label={`Remove ${l.code}`} onClick={() => setLabels((all) => all.filter((x) => x.code !== l.code))}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <section className="flex flex-col gap-2">
        <h3 className={sectionTitleClass}>Inputs{star}</h3>
        <div className={tableBoxClass}>
          <div className={`${tableHeadClass} ${columns}`}>
            <span>Item{star}</span>
            <span>Quantity{star}</span>
            <span>Unit{star}</span>
            <span />
          </div>
          {takes.map((line) => {
            const item = items.find((i) => i.id === line.itemId);
            const typed = amountOf(line.quantity);
            // The unit choices follow the item: a litre item offers µL to litre, never kg. Before an item is chosen, all measured units.
            const unitOptions = conversionUnitOptions(item?.inPieces ? null : item?.unitOfMeasure);
            const equivalent =
              item && !item.inPieces && typed !== null && findUnit(item.unitOfMeasure) && findUnit(line.unit)
                ? convertAmount(typed, line.unit, item.unitOfMeasure)
                : null;
            // Items already chosen on another line are not offered again.
            const chosenElsewhere = new Set(takes.filter((t) => t.key !== line.key).map((t) => t.itemId));
            return (
              <div key={line.key} className={`${tableRowClass} ${columns}`}>
                <div className="flex min-w-0 flex-col gap-1">
                  <Select
                    name={`take-${line.key}-item`}
                    ariaLabel="Item to take"
                    required
                    value={line.itemId}
                    onChange={(id) => {
                      // The unit starts on the item's own unit, so the amount typed means what the shelf shows.
                      const chosen = items.find((i) => i.id === id);
                      patchTake(line.key, { itemId: id, unit: chosen ? defaultConversionUnit(chosen.inPieces ? null : chosen.unitOfMeasure) : line.unit });
                    }}
                    placeholder="Select item"
                    options={items.filter((i) => !chosenElsewhere.has(i.id)).map((i) => ({ value: i.id, label: i.name }))}
                  />
                  {item ? (
                    <p className="text-xs text-zinc-500">
                      On the shelf here: {n(item.available)} {item.inPieces ? "pieces" : item.unitOfMeasure}
                      {equivalent !== null && line.unit !== item.unitOfMeasure ? `. ${n(typed ?? 0)} ${line.unit} is ${n(equivalent)} ${item.unitOfMeasure}` : ""}
                    </p>
                  ) : null}
                  {item?.bottles && item.bottles.sealed > 0 ? (
                    <p className={`text-xs font-medium ${equivalent !== null && equivalent > item.bottles.open ? "text-red-700" : "text-muted"}`}>
                      {item.bottles.open > 0 ? `Opened: ${n(item.bottles.open)} ${item.unitOfMeasure}. ` : ""}
                      Not opened: {item.bottles.sealed} sealed {item.bottles.sealed === 1 ? "bottle" : "bottles"}
                      {equivalent !== null && equivalent > item.bottles.open ? ". Scan a new bottle's label above" : ""}
                    </p>
                  ) : null}
                </div>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  required
                  aria-label="Quantity to take"
                  placeholder="e.g. 10"
                  value={line.quantity}
                  onChange={(e) => patchTake(line.key, { quantity: e.target.value })}
                  className={inputClass}
                  disabled={!item}
                />
                <Select
                  name={`take-${line.key}-unit`}
                  ariaLabel="Unit"
                  required
                  showValue
                  value={line.unit}
                  onChange={(unit) => patchTake(line.key, { unit })}
                  options={unitOptions}
                />
                <RemoveButton disabled={takes.length === 1} onClick={() => setTakes((rows) => rows.filter((r) => r.key !== line.key))} />
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className={`${ghostButtonClass} self-start`}
          disabled={takes.length >= 10}
          onClick={() => setTakes((rows) => [...rows, { key: nextKey.current++, itemId: "", quantity: "", unit: defaultConversionUnit(null) }])}
        >
          Add Input
        </button>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className={sectionTitleClass}>Output{star}</h3>
        <div className="rounded-xl border border-line">
          <div className={`${tableHeadClass} ${outputColumns} rounded-t-xl`}>
            <span>Item{star}</span>
            <span>Quantity{star}</span>
            <span>Unit{star}</span>
            <span className="relative flex items-center gap-1.5">
              Bottles
              <InfoTip tip="Optional. The amount is split equally, and each bottle gets its own barcode label." />
            </span>
            <span className="relative flex items-center gap-1.5">
              Tests each
              <InfoTip tip="Optional. Tests in each bottle. Needs the number of bottles." />
            </span>
            <span className="relative flex items-center gap-1.5">
              Expiry date
              <InfoTip tip="Leave blank to use the earliest expiry of the stock it is made from. It cannot be later than that." />
            </span>
          </div>
          {makes.map((line) => {
            const existing = outputItems.find((o) => sameName(o.name, line.name));
            // An existing item offers the units of its own kind; a new name offers every measured unit.
            const unitOptions = conversionUnitOptions(existing?.unitOfMeasure ?? null);
            return (
              <div key={line.key} className={`${tableRowClass} ${outputColumns}`}>
                <Combobox
                  name={`make-${line.key}-name`}
                  ariaLabel="Item being made"
                  required
                  suggestions={outputItems.map((o) => o.name)}
                  placeholder="Select or type an item"
                  defaultValue={line.name}
                  onValueChange={(name) => {
                    const match = outputItems.find((o) => sameName(o.name, name));
                    const options = conversionUnitOptions(match?.unitOfMeasure ?? null);
                    // Keep the unit already chosen when the item can use it, otherwise start on the item's own unit.
                    patchMake(line.key, {
                      name,
                      unit: options.some((o) => o.value === line.unit) ? line.unit : defaultConversionUnit(match?.unitOfMeasure ?? null),
                    });
                  }}
                />
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  required
                  aria-label="Quantity made"
                  placeholder="e.g. 50"
                  value={line.quantity}
                  onChange={(e) => patchMake(line.key, { quantity: e.target.value })}
                  className={inputClass}
                />
                <Select
                  name={`make-${line.key}-unit`}
                  ariaLabel="Unit"
                  required
                  showValue
                  value={line.unit}
                  onChange={(unit) => patchMake(line.key, { unit })}
                  options={unitOptions}
                />
                <div className="flex flex-col gap-1">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={500}
                    step={1}
                    aria-label="Number of bottles"
                    placeholder="Optional"
                    value={line.bottles}
                    onChange={(e) => patchMake(line.key, { bottles: e.target.value })}
                    className={`${inputClass} w-full`}
                  />
                  {preview?.outputs[0]?.perBottle ? (
                    <p className="text-xs text-zinc-500">
                      {n(preview.outputs[0].perBottle)} {preview.outputs[0].bottleUnit} each
                    </p>
                  ) : null}
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  aria-label="Tests per bottle"
                  placeholder={existing && existing.testsPerUnit === null ? "None" : "Optional"}
                  value={existing ? (existing.testsPerUnit ?? "") : line.tests}
                  disabled={Boolean(existing)}
                  onChange={(e) => patchMake(line.key, { tests: e.target.value })}
                  className={`${inputClass} w-full`}
                />
                <DatePicker name="expiresOn" ariaLabel="Expiry date" min={today} placeholder="Optional" onChange={setExpiresOn} />
              </div>
            );
          })}
        </div>
      </section>

      {checking ? (
        <p role="status" className="text-sm text-zinc-500">
          Checking the shelf...
        </p>
      ) : null}

      {current && !current.ok ? (
        <p role="alert" className={warnCalloutClass}>
          {current.error}
        </p>
      ) : null}

      {/* No preview box: the check above runs in the background (it keeps Convert off until the shelf can cover it and
          supplies the label code), and the confirmation pop-up says what will happen. */}

      <Field label="Notes">
        <textarea name="note" maxLength={200} rows={3} placeholder="e.g. Morning compounding batch" className={inputClass} />
      </Field>

      {/* Footer: Cancel and the green Convert Stock button, side by side on the right. */}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <button type="button" className={ghostButtonClass} onClick={() => dialog?.succeeded("")}>
          Cancel
        </button>
        <SubmitSlot />
      </div>
    </ActionForm>
  );
}

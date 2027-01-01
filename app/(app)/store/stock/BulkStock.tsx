import Link from "next/link";
import { Fragment, useState } from "react";
import { RowViewDialog } from "@/components/forms/FormDialog";
import { PackEquivalent } from "@/components/ui/PackEquivalent";
import { Tag } from "@/components/ui/Tag";
import { tableClass, tdClass, thClass } from "@/components/ui/styles";
import { rowActionClass } from "@/components/ui/icons";
import { isPackUnit, isPieceUnit } from "@/lib/pack-size";
import type { StockFlags } from "@/lib/stock-flags";
import { findUnit, formatQuantity, roundQuantity } from "@/lib/units";
import type { getLocationStock } from "@/server/services/stock.service";
import { AdjustStock } from "./AdjustStock";
import { LabelBottles } from "./LabelBottles";
import { UpdateExpiry } from "./UpdateExpiry";

type Stock = Awaited<ReturnType<typeof getLocationStock>>;
export type BulkRow = Stock["quantity"][number];
type SerialRow = Stock["serial"][number];

/**
 * One line of the stock table: a bulk item (counted in packs, pieces or its own unit) or a serialized item (opens its page).
 * `flags` say whether the line is low, expiring or kept cold; the Status column and the filter chips read them.
 * A bulk line adds up all the item's batches in `row`, and keeps each one in `batches` for what is done batch by batch.
 */
export type StockEntry = (
  | { kind: "bulk"; row: BulkRow; batches: BulkBatch[] }
  | { kind: "serial"; row: SerialRow }
) & { flags: StockFlags };

export type BulkBatch = { row: BulkRow; flags: StockFlags };

/** One key per item, so the summary tiles count items. */
export const itemKey = (e: StockEntry) => `${e.kind}:${e.row.itemCode}`;

const num = (n: number) => formatQuantity(n);
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

/** "1 roll", "3 rolls", "2 boxes": the item's own unit, for items that are neither packs nor pieces. */
function otherText(n: number, unit: string): string {
  const word = (unit ?? "").trim().toLowerCase() || "unit";
  const many = /(s|x|ch|sh)$/.test(word) ? `${word}es` : `${word}s`;
  return `${num(n)} ${n === 1 ? word : many}`;
}

/** One line in a cell ("6 packs", "12 pieces"). `packs` adds the small "i" that shows the piece count. */
interface Line {
  text: string;
  packs?: { quantity: number; unit: string; packSize: number };
}

/**
 * What a line holds, said the way it is kept, as a short stack: the main figure first, then anything smaller under it
 * ("6 packs" over "12 pieces"). Sealed packs, loose pieces and any other unit are never added into one number.
 * A pack item says packs (and pieces once a pack is opened), a piece item says pieces, and anything else (roll, box,
 * litre) says its own unit. A serialized item says cartons, packs and loose bottles; what was issued of it is counted in bottles.
 */
function figures(e: { kind: "bulk"; row: BulkRow } | { kind: "serial"; row: SerialRow }): { shelf: Line[]; used: Line[] } {
  if (e.kind === "serial") {
    const c = e.row.contents;
    const shelf: Line[] = [];
    if (c.cartons > 0) shelf.push({ text: plural(c.cartons, "carton", "cartons") });
    if (c.packs > 0) shelf.push({ text: plural(c.packs, "pack", "packs") });
    if (c.bottles > 0) shelf.push({ text: plural(c.bottles, "bottle", "bottles") });
    return { shelf, used: e.row.issued > 0 ? [{ text: plural(e.row.issued, "bottle", "bottles") }] : [] };
  }
  const r = e.row;
  const outOf = r.issuedOut + r.usedOut;
  const piecesOut = r.issuedPieces + r.usedPieces;
  const pieces = (n: number): Line[] => (n > 0 ? [{ text: plural(n, "piece", "pieces") }] : []);
  const bottles = (n: number): Line[] => (n > 0 ? [{ text: plural(n, "bottle", "bottles") }] : []);
  // A reagent counted in tests: whole bottles, then the tests left in opened ones.
  if (r.testsPerUnit !== null) {
    const tests = (n: number): Line[] => (n > 0 ? [{ text: plural(n, "test", "tests") }] : []);
    return { shelf: [...bottles(r.onHand), ...tests(r.loose)], used: [...bottles(outOf), ...tests(piecesOut)] };
  }
  // Held in mL, litres and so on with a bottle size: whole bottles, then what is left over.
  const unit = findUnit(r.unit);
  if (unit && r.packSize > 1) {
    const split = (n: number): Line[] => {
      const full = Math.floor(n / r.packSize);
      const rest = roundQuantity(n - full * r.packSize);
      return [...bottles(full), ...(rest > 0 ? [{ text: `${num(rest)} ${unit.name}` }] : [])];
    };
    return { shelf: split(r.onHand), used: split(outOf) };
  }
  if (isPieceUnit(r.unit)) {
    return { shelf: pieces(r.onHand + r.loose), used: pieces(outOf + piecesOut) };
  }
  if (isPackUnit(r.unit)) {
    const packs = (n: number): Line[] => (n > 0 ? [{ text: plural(n, "pack", "packs"), packs: { quantity: n, unit: r.unit, packSize: r.packSize } }] : []);
    return { shelf: [...packs(r.onHand), ...pieces(r.loose)], used: [...packs(outOf), ...pieces(piecesOut)] };
  }
  const own = (n: number): Line[] => (n > 0 ? [{ text: otherText(n, r.unit) }] : []);
  return { shelf: [...own(r.onHand), ...pieces(r.loose)], used: [...own(outOf), ...pieces(piecesOut)] };
}

const dash = <span className="text-muted">-</span>;

function ViewIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** A cell's figures: the first line in full ink, the rest smaller and muted underneath. */
function Stack({ lines }: { lines: Line[] }) {
  if (lines.length === 0) return dash;
  return (
    <div className="flex flex-col">
      {lines.map((l, i) => (
        <span key={l.text} className={i === 0 ? undefined : "text-muted"}>
          {l.text}
          {l.packs ? <PackEquivalent {...l.packs} /> : null}
        </span>
      ))}
    </div>
  );
}

/** What is worth knowing about a line: Expired / Expiring, Low, Cold storage, or just In stock. Separated by spaces so an export reads them apart. */
function StatusTags({ flags }: { flags: StockFlags }) {
  const tags: React.ReactNode[] = [];
  if (flags.expired) tags.push(<Tag key="expired" tone="bad">Expired</Tag>);
  else if (flags.expiring) tags.push(<Tag key="expiring" tone="warn">Expiring</Tag>);
  if (flags.low) tags.push(<Tag key="low" tone="warn">Low</Tag>);
  if (flags.cold) tags.push(<Tag key="cold" tone="brand">Cold storage</Tag>);
  if (tags.length === 0) tags.push(<Tag key="ok" tone="ok">In stock</Tag>);
  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.flatMap((t, i) => (i === 0 ? [t] : [" ", t]))}
    </div>
  );
}

/**
 * Everything the location holds, serialized and bulk items together, one line per item: Actions, Item, Expiry, On the shelf, Used and Status.
 * A bulk item with more than one batch opens to show each batch, with its own actions. The figures
 * in On the shelf and Used are stacked in one cell each. Every line is shown (no pages), so a search or filter above it
 * simply leaves fewer lines and Export reads what is on screen.
 */
export function StockTable({
  entries,
  emptyText = "None.",
  basePath = "/store/stock",
  adjustAt,
  showUsed = true,
}: {
  entries: StockEntry[];
  emptyText?: string;
  basePath?: string;
  /** The location whose bulk lines can be adjusted; left out for people who may not. */
  adjustAt?: string;
  /** The Used column. A store only sends stock on, so it has none. */
  showUsed?: boolean;
}) {
  // The bulk items whose batches are showing, by item code.
  const [opened, setOpened] = useState<string[]>([]);
  const toggle = (code: string) => setOpened((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]));

  // What is done to one batch: view, adjust, label and expiry.
  const batchActions = (row: BulkRow) => (
    <div className="flex">
      <Link
        href={`${basePath}/batch/${encodeURIComponent(row.batchCode)}`}
        aria-label={`View ${row.itemName} ${row.batchCode}`}
        title="View details and history"
        className={rowActionClass}
      >
        <ViewIcon />
      </Link>
      {adjustAt ? (
        <>
          <AdjustStock locationId={adjustAt} row={row} />
          {row.unlabelled > 0 ? <LabelBottles locationId={adjustAt} row={row} /> : null}
          <UpdateExpiry
            locationId={adjustAt}
            row={{ batchId: row.batchId, batchCode: row.batchCode, itemName: row.itemName, expiry: row.expiryDate ?? "" }}
          />
        </>
      ) : null}
    </div>
  );

  // The cells after the item's name, the same for an item's line and a batch's line.
  const cells = (e: Parameters<typeof figures>[0] & { flags: StockFlags }) => {
    const { shelf, used } = figures(e);
    const expiry = e.kind === "serial" ? e.row.nextExpiry : e.row.expiryDate;
    return (
      <>
        <td className={`${tdClass} whitespace-nowrap ${e.flags.expired ? "font-semibold text-red-600" : ""}`}>{expiry ? String(expiry) : dash}</td>
        <td className={tdClass}>
          <Stack lines={shelf} />
        </td>
        {showUsed ? (
          <td className={tdClass}>
            <Stack lines={used} />
          </td>
        ) : null}
        <td className={tdClass}>
          <StatusTags flags={e.flags} />
        </td>
      </>
    );
  };

  return (
    <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
      <table className={tableClass}>
        <thead>
          <tr>
            <th className={`${thClass} w-px border-r`}>Actions</th>
            <th className={thClass}>Item</th>
            <th className={thClass}>Expiry</th>
            <th className={thClass}>On the shelf</th>
            {showUsed ? <th className={thClass}>Used</th> : null}
            <th className={thClass}>Status</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => {
            const expiry = e.kind === "serial" ? e.row.nextExpiry : e.row.expiryDate;
            const several = e.kind === "bulk" && e.batches.length > 1;
            const isOpen = several && opened.includes(e.row.itemCode);
            return (
              <Fragment key={itemKey(e)}>
              <tr className={e.kind === "serial" ? "relative hover:bg-black/[0.03]" : undefined}>
                <td className={`${tdClass} border-r`}>
                  {/* Serialized items are moved by scanning, so they have no pen; the calendar only shows the expiry. */}
                  {e.kind === "bulk" ? (
                    several ? (
                      <button
                        type="button"
                        onClick={() => toggle(e.row.itemCode)}
                        aria-expanded={isOpen}
                        className="whitespace-nowrap text-sm font-medium text-brand hover:underline"
                      >
                        {isOpen ? "Hide" : `${e.batches.length} batches`}
                      </button>
                    ) : (
                      batchActions(e.batches[0].row)
                    )
                  ) : (
                    // Above the row's stretched link, so these buttons can be clicked.
                    <div className="relative z-10 flex">
                      <Link
                        href={`${basePath}/${encodeURIComponent(e.row.itemCode)}`}
                        aria-label={`View ${e.row.itemName}`}
                        title="View details and history"
                        className={rowActionClass}
                      >
                        <ViewIcon />
                      </Link>
                      {/* Holds the pen's place, so the calendars line up down the column. */}
                      <span className="h-7 w-6 shrink-0" aria-hidden="true" />
                      <RowViewDialog buttonLabel={`View expiry of ${e.row.itemName}`} title="Expiry date" icon="calendar">
                        <dl className="grid grid-cols-2 gap-3 text-sm">
                          <div><dt className="text-muted">Item</dt><dd className="font-semibold">{e.row.itemName}</dd></div>
                          <div><dt className="text-muted">Earliest expiry on the shelf</dt><dd className="font-semibold">{expiry ? String(expiry) : "None recorded"}</dd></div>
                        </dl>
                      </RowViewDialog>
                    </div>
                  )}
                </td>
                <td className={tdClass}>
                  {e.kind === "serial" ? (
                    <Link href={`${basePath}/${encodeURIComponent(e.row.itemCode)}`} className="after:absolute after:inset-0 after:content-['']">
                      {e.row.itemName}
                    </Link>
                  ) : (
                    e.row.itemName
                  )}
                </td>
                {cells(e)}
              </tr>
              {isOpen && e.kind === "bulk"
                ? e.batches.map((b) => (
                    // Left out of Export: the item's line above already counts these.
                    <tr key={b.row.batchCode} data-export-skip className="bg-black/[0.02]">
                      <td className={`${tdClass} border-r`}>{batchActions(b.row)}</td>
                      <td className={`${tdClass} pl-6 font-mono text-muted`}>{b.row.batchCode}</td>
                      {cells({ kind: "bulk", row: b.row, flags: b.flags })}
                    </tr>
                  ))
                : null}
              </Fragment>
            );
          })}
          {entries.length === 0 ? (
            <tr>
              <td className={tdClass} colSpan={showUsed ? 6 : 5}>
                {emptyText}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

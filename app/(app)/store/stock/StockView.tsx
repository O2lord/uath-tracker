"use client";

import { useMemo, useState } from "react";
import { useClickOutside } from "@/components/ui/Dropdown";
import { ExportDetails } from "@/components/ui/ExportDetails";
import { inputClass } from "@/components/ui/styles";
import { itemKey, StockTable, type StockEntry } from "./BulkStock";

type Chip = "low" | "expiring" | "cold";

const CHIPS: { id: Chip; label: string }[] = [
  { id: "low", label: "Low" },
  { id: "expiring", label: "Expiring" },
  { id: "cold", label: "Cold storage" },
];

/** A figure that needs a look turns amber, like the dashboard cards; zero stays plain ink. */
function Tile({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-sm text-muted">{label}</h2>
      <p className={`mt-1 text-3xl leading-none font-semibold tabular-nums ${warn && value > 0 ? "text-warn" : "text-ink"}`}>{value}</p>
    </section>
  );
}

/**
 * The Stock tab: a search box and filter button (drawn in the action bar above the tabs), four summary tiles (items, low,
 * expiring, cold storage) and the table. Nothing is paged: the search and filters only leave fewer lines, and Export reads what is on screen. The tiles
 * always count the whole location, so they do not change while someone searches. A filter shows the items that have that
 * flag; with several filters on, an item shows if it has any of them.
 */
export function StockView({ entries, locationName, basePath, adjustAt, showUsed }: { entries: StockEntry[]; locationName: string; basePath?: string; adjustAt?: string; showUsed?: boolean }) {
  const [query, setQuery] = useState("");
  const [on, setOn] = useState<Chip[]>([]);
  const [open, setOpen] = useState(false);
  const filterRef = useClickOutside(open, () => setOpen(false));

  const totals = useMemo(() => {
    // One count per item (a bulk item has a line per batch), so a flag on two batches still counts the item once.
    const all = new Set<string>();
    const low = new Set<string>();
    const expiring = new Set<string>();
    const cold = new Set<string>();
    for (const e of entries) {
      const k = itemKey(e);
      all.add(k);
      if (e.flags.low) low.add(k);
      if (e.flags.expiring) expiring.add(k);
      if (e.flags.cold) cold.add(k);
    }
    return { items: all.size, low: low.size, expiring: expiring.size, cold: cold.size };
  }, [entries]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (q && !`${e.row.itemName} ${e.row.itemCode}`.toLowerCase().includes(q)) return false;
      return on.length === 0 || on.some((c) => e.flags[c]);
    });
  }, [entries, query, on]);

  const toggle = (c: Chip) => setOn((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const filtering = query.trim() !== "" || on.length > 0;

  return (
    // `contents`, so the action bar below can move above the tab strip (see Tabs, barFirst).
    <div className="contents">
      {/* What the PDF and Excel say above the table, including the search and chips that were on. */}
      <ExportDetails
        title="Stock"
        details={[
          { label: "Location", value: locationName },
          { label: "Items held", value: String(totals.items) },
          { label: "Low on stock", value: String(totals.low) },
          { label: "Expiring soon", value: String(totals.expiring) },
          { label: "Cold storage", value: String(totals.cold) },
          ...(query.trim() ? [{ label: "Search", value: query.trim() }] : []),
          ...(on.length ? [{ label: "Showing", value: CHIPS.filter((c) => on.includes(c.id)).map((c) => c.label).join(", ") }] : []),
        ]}
      />

      {/* Search and filter on the left of the action bar, Export on the right. Export stays (greyed out) when nothing is left. */}
      <div className="order-first rounded-xl border border-line bg-surface px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search items"
              aria-label="Search items"
              className={`${inputClass} h-[42px] w-full max-w-sm`}
            />
            <div
              ref={filterRef}
              className="relative"
              onKeyDown={(e) => {
                if (e.key === "Escape" && open) {
                  e.preventDefault();
                  setOpen(false);
                }
              }}
            >
              <button
                type="button"
                aria-label="Filters"
                title="Filters"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                className={`relative inline-flex h-[42px] w-[42px] items-center justify-center rounded-lg border bg-surface text-ink hover:bg-brand-soft ${
                  on.length > 0 ? "border-brand" : "border-line"
                }`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 5h18l-7 8v6l-4 2v-8L3 5Z" />
                </svg>
                {on.length > 0 ? (
                  <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-[11px] font-semibold leading-none text-white">
                    {on.length}
                  </span>
                ) : null}
              </button>
              {open ? (
                <div role="dialog" aria-label="Filters" className="absolute left-0 top-full z-30 mt-2 flex w-56 flex-col gap-1 rounded-xl border border-line bg-surface p-3 shadow-lg">
                  {CHIPS.map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm font-medium text-ink hover:bg-brand-soft">
                      <input type="checkbox" checked={on.includes(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 accent-brand" />
                      {c.label}
                    </label>
                  ))}
                  <div className="flex justify-between gap-2 px-2 pt-2">
                    <button type="button" onClick={() => setOn([])} disabled={on.length === 0} className="text-sm text-muted hover:underline disabled:opacity-40 disabled:no-underline">
                      Clear filters
                    </button>
                    <button type="button" onClick={() => setOpen(false)} className="text-sm font-medium text-brand hover:underline">
                      Done
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <div data-export-slot="always" className="contents" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Items held" value={totals.items} />
        <Tile label="Low on stock" value={totals.low} warn />
        <Tile label="Expiring soon" value={totals.expiring} warn />
        <Tile label="Cold storage" value={totals.cold} />
      </div>

      <StockTable entries={shown} basePath={basePath} adjustAt={adjustAt} showUsed={showUsed} emptyText={filtering ? "No items match." : "Nothing is held here."} />
    </div>
  );
}

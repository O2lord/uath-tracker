import { requirePermission } from "@/server/auth/session";
import { reportScope } from "@/server/domain/location-access";
import { formatQuantity } from "@/lib/units";
import { listActiveLocations } from "@/server/services/catalog.service";
import { endOfDay, getReconciliation, isIsoDate, startOfDay } from "@/server/services/report.service";
import { actionBarClass, tableClass, tdClass, thClass } from "@/components/ui/styles";
import { ListSearch } from "@/components/ui/ListSearch";
import { ExportDetails } from "@/components/ui/ExportDetails";
import { ExportTableData } from "@/components/ui/ExportTableData";
import { ListFilter } from "@/components/ui/ListFilter";
import { datePresets, thisMonthRange } from "@/lib/date-presets";
import { PackEquivalent } from "@/components/ui/PackEquivalent";
import { StatCard } from "@/components/ui/StatCard";
import { Tag } from "@/components/ui/Tag";
import { Pagination } from "@/components/ui/Pagination";
import { pageOfArray, parsePage } from "@/lib/pagination";

export const metadata = { title: "Reconciliation" };

// With no dates in the URL the report shows this month so far.
function defaultRange() {
  return thisMonthRange(new Date());
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; location?: string; item?: string; page?: string; q?: string }>;
}) {
  const session = await requirePermission("view_reports");
  const scope = reportScope(session);
  const sp = await searchParams;
  const defaults = defaultRange();
  const from = isIsoDate(sp.from) ? sp.from : defaults.from;
  const to = isIsoDate(sp.to) ? sp.to : defaults.to;
  const locationId = sp.location || undefined;

  const [allRows, allLocations] = await Promise.all([
    getReconciliation({ from: startOfDay(from), to: endOfDay(to), locationId, locationIds: scope }),
    listActiveLocations(),
  ]);
  // The search narrows the lines by location or item name; the cards, table and Export all follow it.
  const q = (sp.q ?? "").trim().slice(0, 100);
  const needle = q.toLowerCase();
  // The items to pick from are the ones with lines at the chosen location. An item picked before the location changed,
  // with no line there, is ignored, so the list does not come up empty while the filter reads "All items".
  const itemNames = new Map(allRows.map((r) => [r.itemTypeId, r.itemName]));
  const itemId = sp.item && itemNames.has(sp.item) ? sp.item : undefined;
  const itemOptions = [...itemNames].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  const rows = allRows.filter(
    (r) => (!itemId || r.itemTypeId === itemId) && (!needle || `${r.locationName} ${r.itemName}`.toLowerCase().includes(needle)),
  );
  // Someone limited to their own locations can only pick those.
  const locations = scope ? allLocations.filter((l) => scope.includes(l.id)) : allLocations;
  const problems = rows.filter((r) => r.unaccounted !== null && r.unaccounted !== 0);
  const rowPage = pageOfArray(rows, parsePage(sp.page));

  // What Export sends: every line the filters match, not just the page showing, with the same columns as the table.
  const num = formatQuantity;
  const exportColumns = [
      "Item",
      "Start",
      "Stocked",
      "Received",
      "Found",
      "Dispatched",
      "Issued",
      "Used at bench",
      "Packs opened",
      "Returned used",
      "Restocked",
      "Voided / wasted",
      "Taken for conversion",
      "Made by conversion",
      "Missing",
      "End",
      "Unaccounted",
  ];
  const exportRow = (r: (typeof rows)[number]) => [
      r.itemName,
      num(r.opening),
      num(r.stocked),
      num(r.received),
      num(r.found),
      num(r.dispatched),
      num(r.issued),
      num(r.used),
      num(r.opened),
      num(r.returnedUsed),
      num(r.restocked),
      num(r.voidedOrWasted),
      num(r.convertedOut),
      num(r.convertedIn),
      num(r.missing),
      num(r.closing),
      r.unaccounted === null ? "n/a" : num(r.unaccounted),
  ];
  // One table for each location, headed by its name, so a PDF of all locations starts each one on its own page.
  const byLocation = new Map<string, typeof rows>();
  for (const r of rows) byLocation.set(r.locationName, [...(byLocation.get(r.locationName) ?? []), r]);
  const exportTables = [...byLocation.entries()].map(([heading, lines]) => ({
    heading,
    columns: exportColumns,
    rows: lines.map(exportRow),
  }));
  const locationName =
    locations.find((l) => l.id === locationId)?.name ??
    (scope ? locations.map((l) => l.name).join(", ") || "No location" : "All locations");

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Reconciliation</h1>

      {/* The action bar, as on the other pages: search, then the filter, with Export at the far end (greyed out when a filter leaves no rows). */}
      <div className={actionBarClass}>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="w-full sm:w-96">
            <ListSearch placeholder="Search location or item" />
          </div>
          <ListFilter
            pairDates
            datePresets={{ fromParam: "from", toParam: "to", presets: datePresets(new Date()) }}
            filters={[
              { param: "from", label: "From", kind: "date", fallback: from },
              { param: "to", label: "To", kind: "date", fallback: to },
              {
                param: "location",
                label: "Location",
                options: [...(scope ? [] : [{ value: "", label: "All locations" }]), ...locations.map((l) => ({ value: l.id, label: l.name }))],
              },
              { param: "item", label: "Item", options: [{ value: "", label: "All items" }, ...itemOptions] },
            ]}
          />
        </div>
        <div data-export-slot="always" className="contents" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard value={rows.length} label="location and item lines" />
        <StatCard value={problems.length} label="lines that do not add up" tone={problems.length > 0 ? "bad" : "ok"} />
      </div>

      {problems.length > 0 ? (
        <p className="max-w-3xl rounded-xl border border-bad bg-bad-soft p-3 text-sm">
          {problems.length} line{problems.length === 1 ? "" : "s"} below do not add up. See the exceptions report for the
          units concerned.
        </p>
      ) : null}

      <ExportTableData tables={exportTables} together />
      <ExportDetails
        title="Reconciliation"
        details={[
          { label: "From", value: from },
          { label: "To", value: to },
          { label: "Location", value: locationName },
          { label: "Item", value: (itemId && itemNames.get(itemId)) || "All items" },
        ]}
      />

      <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Location</th>
              <th className={thClass}>Item</th>
              <th className={thClass}>Start</th>
              <th className={thClass}>Stocked</th>
              <th className={thClass}>Received</th>
              <th className={thClass}>Found</th>
              <th className={thClass}>Dispatched</th>
              <th className={thClass}>Issued</th>
              <th className={thClass}>Used at bench</th>
              <th className={thClass}>Packs opened</th>
              <th className={thClass}>Returned used</th>
              <th className={thClass}>Restocked</th>
              <th className={thClass}>Voided / wasted</th>
              <th className={thClass}>Taken for conversion</th>
              <th className={thClass}>Made by conversion</th>
              <th className={thClass}>Missing</th>
              <th className={thClass}>End</th>
              <th className={thClass}>Unaccounted</th>
            </tr>
          </thead>
          <tbody>
            {rowPage.rows.map((r) => (
              <tr key={`${r.locationId}-${r.itemTypeId}`}>
                <td className={tdClass}>{r.locationName}</td>
                <td className={tdClass}>{r.itemName}</td>
                <td className={tdClass}>
                  {formatQuantity(r.opening)}
                  <PackEquivalent quantity={r.opening} unit={r.unit} packSize={r.packSize} />
                </td>
                <td className={tdClass}>{formatQuantity(r.stocked)}</td>
                <td className={tdClass}>{formatQuantity(r.received)}</td>
                <td className={tdClass}>{formatQuantity(r.found)}</td>
                <td className={tdClass}>{formatQuantity(r.dispatched)}</td>
                <td className={tdClass}>{formatQuantity(r.issued)}</td>
                <td className={tdClass}>{formatQuantity(r.used)}</td>
                <td className={tdClass}>{formatQuantity(r.opened)}</td>
                <td className={tdClass}>{formatQuantity(r.returnedUsed)}</td>
                <td className={tdClass}>{formatQuantity(r.restocked)}</td>
                <td className={tdClass}>{formatQuantity(r.voidedOrWasted)}</td>
                <td className={tdClass}>{formatQuantity(r.convertedOut)}</td>
                <td className={tdClass}>{formatQuantity(r.convertedIn)}</td>
                <td className={tdClass}>{formatQuantity(r.missing)}</td>
                <td className={tdClass}>
                  {formatQuantity(r.closing)}
                  <PackEquivalent quantity={r.closing} unit={r.unit} packSize={r.packSize} />
                </td>
                <td className={tdClass}>
                  {r.unaccounted === null ? (
                    "n/a"
                  ) : r.unaccounted === 0 ? (
                    <Tag tone="ok">0</Tag>
                  ) : (
                    <Tag tone="bad">{formatQuantity(r.unaccounted)}</Tag>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td className={tdClass} colSpan={18}>
                  No movements recorded.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <Pagination
          info={rowPage}
          pathname="/reports/reconciliation"
          params={{ from, to, location: locationId, item: itemId, q: q || undefined }}
          noun="lines"
        />
      </section>
    </div>
  );
}

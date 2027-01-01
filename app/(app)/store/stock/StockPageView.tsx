import { requireSession } from "@/server/auth/session";
import { can, canWorkAtAnyLocation } from "@/server/auth/permissions";
import { listLocations } from "@/server/services/catalog.service";
import { getLocationStock } from "@/server/services/stock.service";
import { stockFlags } from "@/lib/stock-flags";
import { notFound } from "next/navigation";
import type { StockEntry } from "./BulkStock";
import { mergeBatches } from "./merge-batches";
import { StockView } from "./StockView";

export type StockSearchParams = { tab?: string; cpage?: string; cfrom?: string; cto?: string; cstatus?: string; cby?: string };

/**
 * The Stock page: the stock at the location the person is working at. Served at /store/stock (and /outlet/stock), and at
 * /lab/stock for the Lab section, where `basePath` keeps the table's links on that address.
 */
export async function StockPageView({
  basePath = "/store/stock",
}: {
  searchParams: Promise<StockSearchParams>;
  basePath?: string;
}) {
  const session = await requireSession();
  if (!can(session.role, "view_location_stock")) notFound();
  // People who may count stock are the ones who may correct a bulk line's quantity or expiry.
  const mayCount = can(session.role, "count_stock");
  // Where the person is working: set in the app bar (a supervisor's choice, or everyone else's home location).
  const locationId = session.workLocationId;

  if (!locationId) {
    return (
      <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
        {canWorkAtAnyLocation(session.role)
          ? "Choose where you are working, at the top of the page, to see its stock."
          : "Your account has no home location. Ask an admin to set one."}
      </p>
    );
  }

  const stock = await getLocationStock(locationId);
  const place = (await listLocations()).find((l) => l.id === locationId);
  const name = place?.name ?? "this location";

  // Serialized and bulk items in one table, by name. Each line carries what is worth a look (low, expiring, kept cold).
  const entries: StockEntry[] = [];
  const today = new Date().toISOString().slice(0, 10);
  // Low is about the whole item, so a bulk item's batches are added up first: one small batch of three is not a low item.
  const bulkOnHand = new Map<string, number>();
  for (const r of stock.quantity) bulkOnHand.set(r.itemCode, (bulkOnHand.get(r.itemCode) ?? 0) + r.onHand);

  for (const row of stock.serial) {
    entries.push({
      kind: "serial",
      row,
      flags: stockFlags({ onHand: row.inStock, reorderLevel: row.reorderLevel, expiry: row.nextExpiry, cold: row.coldStorage, today }),
    });
  }
  // One line per bulk item, however many batches it has: a new delivery adds to the figure instead of adding a line.
  const byItem = new Map<string, typeof stock.quantity>();
  for (const r of stock.quantity) byItem.set(r.itemCode, [...(byItem.get(r.itemCode) ?? []), r]);
  for (const rows of byItem.values()) {
    const batches = rows.map((row) => ({
      row,
      flags: stockFlags({ onHand: bulkOnHand.get(row.itemCode) ?? row.onHand, reorderLevel: row.reorderLevel, expiry: row.expiryDate, cold: row.coldStorage, today }),
    }));
    entries.push(mergeBatches(batches));
  }
  entries.sort((a, b) => a.row.itemName.localeCompare(b.row.itemName));

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Stock at {name}</h1>

      {/* Keyed by location, so a new working location starts with an empty search and no filters. */}
      <StockView key={locationId} entries={entries} locationName={name} basePath={basePath} adjustAt={mayCount ? locationId : undefined} showUsed={place?.type !== "STORE"} />
    </div>
  );
}

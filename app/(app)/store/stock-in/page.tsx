import Link from "next/link";
import { can, canWorkAtAnyLocation } from "@/server/auth/permissions";
import { listScope, mayUseLocation } from "@/server/domain/location-access";
import { requirePermission } from "@/server/auth/session";
import { listActiveItemTypes, listActiveLocations } from "@/server/services/catalog.service";
import { listDeliveriesPage, listDeliverySuppliers, listBatchesWithoutDeliveryPage } from "@/server/services/delivery.service";
import { ListSearch } from "@/components/ui/ListSearch";
import { ListFilter } from "@/components/ui/ListFilter";
import { Pagination } from "@/components/ui/Pagination";
import { parsePage } from "@/lib/pagination";
import { StockInForm } from "./StockInForm";
import { describeRequestQuantity } from "@/lib/pack-size";
import {
  linkButtonClass,
  panelClass,
  tableClass,
  tdClass,
  thClass,
} from "@/components/ui/styles";

export const metadata = { title: "Stock in" };

export default async function StockInPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; bpage?: string; q?: string; supplier?: string; from?: string; to?: string }>;
}) {
  const session = await requirePermission("view_stock_in");
  // Viewing the deliveries is one permission, recording a new one is another: without stock_in only the lists show.
  const mayRecord = can(session.role, "stock_in");
  const sp = await searchParams;
  const scope = listScope(session);
  const filter = { search: sp.q, supplier: sp.supplier, from: sp.from, to: sp.to };
  const filtering = Boolean(sp.q || sp.supplier || sp.from || sp.to);
  const [itemTypes, locations, deliveryPage, legacyPage, suppliers] = await Promise.all([ mayRecord ? listActiveItemTypes() : [],
    mayRecord ? listActiveLocations() : [],
    listDeliveriesPage(parsePage(sp.page), scope, undefined, filter),
    listBatchesWithoutDeliveryPage(parsePage(sp.bpage), scope),
    listDeliverySuppliers(scope),
  ]);
  const deliveries = deliveryPage.rows;
  const legacyBatches = legacyPage.rows;
  // Only the stores this person is assigned to (every store for a role that works anywhere).
  const stores = locations.filter((l) => l.type === "STORE" && mayUseLocation(session, l.id));
  // Default to the store they are working at. Someone who works anywhere and is elsewhere gets the main store.
  const workStore = stores.find((s) => s.id === session.workLocationId);
  const mainStore = canWorkAtAnyLocation(session.role)
    ? stores.find((s) => s.code === "MAIN-STORE" || s.name.trim().toLowerCase() === "main store")
    : undefined;
  const defaultStore = workStore ?? mainStore ?? stores[0];

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <h1 className="sr-only">Stock in</h1>
      <ListSearch placeholder="Search delivery or supplier" className="w-full max-w-sm" />
      <ListFilter
        filters={[
          {
            param: "supplier",
            label: "Supplier",
            options: [{ value: "", label: "All suppliers" }, ...suppliers.map((s) => ({ value: s, label: s }))],
          },
          { param: "from", label: "From date", kind: "date" },
          { param: "to", label: "To date", kind: "date" },
        ]}
      />
    </div>
  );
  // The same bar without Receive stock, for someone who cannot receive here.
  const bar = (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3">
      <div className="min-w-0 flex-1 basis-80">{header}</div>
      <div data-export-slot className="contents" />
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {!mayRecord ? (
        bar
      ) : itemTypes.length === 0 || stores.length === 0 ? (
        <>
          {bar}
          <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
            {stores.length === 0 ? "You are not assigned to an active store, so you cannot receive a delivery. " : ""}
            {itemTypes.length === 0 ? "No item types exist yet. " : ""}
            Ask an admin to {stores.length === 0 ? "assign you to a store" : ""}
            {stores.length === 0 && itemTypes.length === 0 ? " and " : ""}
            {itemTypes.length === 0 ? "add an item type" : ""} first.
          </p>
        </>
      ) : (
        <StockInForm
          header={header}
          itemTypes={itemTypes.map((i) => ({
            id: i.id,
            name: i.name,
            code: i.code,
            trackingMode: i.trackingMode,
            unit: i.unitOfMeasure,
            packSize: i.packSize,
                    packsPerCarton: i.packsPerCarton,
            testsPerUnit: i.testsPerUnit,
          }))}
          stores={stores.map((s) => ({ id: s.id, name: s.name }))}
          defaultStoreId={defaultStore?.id}
        />
      )}

      <section className={`${panelClass} overflow-x-auto`}>
        <h2 className="mb-3 text-[17px] font-semibold">Recent deliveries</h2>
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Delivery</th>
              <th className={thClass}>Supplier</th>
              <th className={thClass}>Items</th>
              <th className={thClass}>Received</th>
              <th className={`${thClass} text-right`}>
                <span className="sr-only">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {deliveries.map((d) => (
              <tr key={d.code}>
                <td className={`${tdClass} font-mono text-[13px]`}>{d.code}</td>
                <td className={tdClass}>
                  {d.supplier ?? "-"}
                  {d.reference ? <div className="text-xs text-muted">{d.reference}</div> : null}
                </td>
                <td className={tdClass}>
                  <span title={d.itemNames || undefined} className="cursor-default underline decoration-dotted underline-offset-4">
                    {d.itemCount} {d.itemCount === 1 ? "item" : "items"}
                  </span>
                </td>
                <td className={tdClass}>{d.receivedAt.toLocaleString("en-GB")}</td>
                <td className={`${tdClass} text-right`}>
                  <Link href={`/store/stock-in/delivery/${d.code}`} className={linkButtonClass}>
                    Open delivery
                  </Link>
                </td>
              </tr>
            ))}
            {deliveries.length === 0 ? (
              <tr>
                <td className={tdClass} colSpan={5}>
                  {filtering ? "No deliveries match the search or filters." : "Nothing received yet."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <Pagination
          info={deliveryPage}
          pathname="/store/stock-in"
          params={{ bpage: sp.bpage, q: sp.q, supplier: sp.supplier, from: sp.from, to: sp.to }}
          noun="deliveries"
        />
      </section>

      {legacyBatches.length > 0 && !filtering ? (
        <section className={`${panelClass} overflow-x-auto`}>
          <h2 className="text-[17px] font-semibold">Received before deliveries</h2>
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={thClass}>Batch</th>
                <th className={thClass}>Item</th>
                <th className={`${thClass} text-left`}>Quantity</th>
                <th className={thClass}>Received</th>
                <th className={`${thClass} text-right`}>
                  <span className="sr-only">Labels</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {legacyBatches.map((b) => (
                <tr key={b.code}>
                  <td className={`${tdClass} font-mono text-[13px]`}>{b.code}</td>
                  <td className={tdClass}>{b.itemName}</td>
                  <td className={`${tdClass} text-left`}>
                    {b.trackingMode === "SERIAL" ? b.quantity : describeRequestQuantity(b.quantity, b.unit, false)}
                  </td>
                  <td className={tdClass}>{b.createdAt.toLocaleString("en-GB")}</td>
                  <td className={`${tdClass} text-right`}>
                    <Link href={`/store/stock-in/${b.code}`} className={linkButtonClass}>
                      Open labels
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination info={legacyPage} pathname="/store/stock-in" params={{ page: sp.page }} param="bpage" noun="batches" />
        </section>
      ) : null}
    </div>
  );
}

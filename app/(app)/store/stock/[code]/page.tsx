import { EyeLink } from "@/components/ui/EyeLink";
import { notFound } from "next/navigation";
import { requirePermission } from "@/server/auth/session";
import { can, canWorkAtAnyLocation } from "@/server/auth/permissions";
import { getSerialItemAtLocation } from "@/server/services/stock.service";
import { getSerialItemHistory } from "@/server/services/batch-detail.service";
import { PageTitle } from "@/components/nav/PageTitle";
import { BackButton } from "@/components/ui/BackButton";
import { BottleEye } from "../BottleLink";
import { SetReorderLevel } from "../ReorderLevel";
import { getReorderLevelAt } from "@/server/services/reorder-level.service";
import { tableClass, tdClass, thClass } from "@/components/ui/styles";
import { Tabs } from "@/components/ui/Tabs";

export const metadata = { title: "Stock item" };

const OUTCOME_LABEL: Record<string, string> = {
  RETURNED: "Used",
  RETURNED_UNUSED: "Unused, back in stock",
  VOIDED: "Voided",
};

export default async function StockItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ location?: string }>;
}) {
  const session = await requirePermission("view_location_stock");
  const isSupervisor = canWorkAtAnyLocation(session.role);
  const { code } = await params;
  const { location } = await searchParams;
  // The working location from the app bar. A scanned label can link to another location, so a supervisor's
  // ?location= still opens that one (this page only shows stock, it changes nothing).
  const locationId = isSupervisor && location ? location : session.workLocationId;

  if (!locationId) {
    return (
      <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
        Your account has no home location. Ask an admin to set one.
      </p>
    );
  }

  const data = await getSerialItemAtLocation(locationId, decodeURIComponent(code));
  if (!data) notFound();
  const history = await getSerialItemHistory(data.item.code, locationId);
  const reorder = await getReorderLevelAt(data.item.code, locationId);
  // Only for the place being worked at: a label link can open another one.
  const maySetReorder =
    locationId === session.workLocationId && (can(session.role, "count_stock") || can(session.role, "manage_par_levels"));

  const backHref = "/store/stock";
  // A carton or pack opens its own page under this item: a carton lists its packs, a pack lists its bottles.
  const containerHref = (label: string) =>
    `/store/stock/${encodeURIComponent(data.item.code)}/${encodeURIComponent(label)}${location ? `?location=${encodeURIComponent(location)}` : ""}`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <BackButton href={backHref} label="Back to stock" />
        <h1 className="sr-only">{data.item.name}</h1>
      </div>
      <PageTitle title={data.item.name} />
      {reorder && maySetReorder ? <SetReorderLevel locationId={locationId} itemName={data.item.name} {...reorder} /> : null}

      {reorder ? (
        <p className="flex items-center gap-2 text-sm">
          <span className="text-muted">Reorder level here</span>
          <span className="font-semibold">{reorder.level}</span>
        </p>
      ) : null}

      <Tabs
        label="Bottles"
        tabs={[
          {
            id: "available",
            label: "Available",
            count: data.stock.cartons.length + data.stock.packs.length + data.stock.bottles.length,
            content: (
              <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={thClass}>Actions</th>
                      <th className={thClass}>Held as</th>
                      <th className={thClass}>Label</th>
                      <th className={thClass}>Contains</th>
                      <th className={thClass}>Batch</th>
                      <th className={thClass}>Expires</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.stock.cartons.map((c) => (
                      <tr key={c.code}>
                        <td className={tdClass}><EyeLink href={containerHref(c.code)} label={`View carton ${c.code}`} /></td>
                        <td className={tdClass}>Carton</td>
                        <td className={tdClass}>
                          <span className="font-mono">{c.code}</span>
                        </td>
                        <td className={tdClass}>{c.packs.toLocaleString("en-GB")} {c.packs === 1 ? "pack" : "packs"}</td>
                        <td className={`${tdClass} font-mono`}>{c.batchCode}</td>
                        <td className={tdClass}>{c.expiryDate ?? "-"}</td>
                      </tr>
                    ))}
                    {data.stock.packs.map((p) => (
                      <tr key={p.code}>
                        <td className={tdClass}><EyeLink href={containerHref(p.code)} label={`View pack ${p.code}`} /></td>
                        <td className={tdClass}>Pack</td>
                        <td className={tdClass}>
                          <span className="font-mono">{p.code}</span>
                        </td>
                        <td className={tdClass}>{p.bottles < p.total ? `${p.bottles.toLocaleString("en-GB")} of ${p.total.toLocaleString("en-GB")}` : p.bottles.toLocaleString("en-GB")} {p.total === 1 ? "bottle" : "bottles"}</td>
                        <td className={`${tdClass} font-mono`}>{p.batchCode}</td>
                        <td className={tdClass}>{p.expiryDate ?? "-"}</td>
                      </tr>
                    ))}
                    {data.stock.bottles.map((r) => (
                      <tr key={r.serial}>
                        <td className={tdClass}><BottleEye serial={r.serial} role={session.role} /></td>
                        <td className={tdClass}>Bottle</td>
                        <td className={tdClass}>
                          <span className="font-mono">{r.serial}</span>
                        </td>
                        <td className={tdClass}>-</td>
                        <td className={`${tdClass} font-mono`}>{r.batchCode}</td>
                        <td className={tdClass}>{r.expiryDate ?? "-"}</td>
                      </tr>
                    ))}
                    {data.stock.cartons.length + data.stock.packs.length + data.stock.bottles.length === 0 ? (
                      <tr>
                        <td className={tdClass} colSpan={6}>
                          Nothing is on the shelf.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </section>
            ),
          },
          {
            id: "issued",
            label: "Issued, not returned",
            count: data.issued.length,
            content: (
              <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={thClass}>Actions</th>
                      <th className={thClass}>Patient</th>
                      <th className={thClass}>Bottle</th>
                      <th className={thClass}>Batch</th>
                      <th className={thClass}>Issued</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.issued.map((r) => (
                      <tr key={r.serial}>
                        <td className={tdClass}><BottleEye serial={r.serial} role={session.role} /></td>
                        <td className={`${tdClass} font-mono`}>{r.patientHospitalNo ?? "-"}</td>
                        <td className={tdClass}>
                          <span className="font-mono">{r.serial}</span>
                        </td>
                        <td className={`${tdClass} font-mono`}>{r.batchCode}</td>
                        <td className={tdClass}>{r.issuedAt ? r.issuedAt.toLocaleString("en-GB") : "-"}</td>
                      </tr>
                    ))}
                    {data.issued.length === 0 ? (
                      <tr>
                        <td className={tdClass} colSpan={5}>
                          Nothing is out.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </section>
            ),
          },
          {
            id: "returned",
            label: "Returned",
            count: data.returned.length,
            content: (
              <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={thClass}>Actions</th>
                      <th className={thClass}>Patient</th>
                      <th className={thClass}>Bottle</th>
                      <th className={thClass}>What happened</th>
                      <th className={thClass}>Returned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.returned.map((r) => (
                      <tr key={r.eventId}>
                        <td className={tdClass}><BottleEye serial={r.serial} role={session.role} /></td>
                        <td className={`${tdClass} font-mono`}>{r.patientHospitalNo ?? "-"}</td>
                        <td className={tdClass}>
                          <span className="font-mono">{r.serial}</span>
                        </td>
                        <td className={tdClass}>{OUTCOME_LABEL[r.outcome] ?? r.outcome}</td>
                        <td className={tdClass}>{r.returnedAt.toLocaleString("en-GB")}</td>
                      </tr>
                    ))}
                    {data.returned.length === 0 ? (
                      <tr>
                        <td className={tdClass} colSpan={5}>
                          Nothing has been returned yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </section>
            ),
          },
          {
            id: "history",
            label: "Stock history",
            content: (
              <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={thClass}>Time</th>
                      <th className={thClass}>Type</th>
                      <th className={thClass}>Count</th>
                      <th className={thClass}>Batch</th>
                      <th className={thClass}>Reason</th>
                      <th className={thClass}>Staff</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((r, i) => (
                      <tr key={i}>
                        <td className={`${tdClass} whitespace-nowrap`}>{r.at}</td>
                        <td className={tdClass}>{r.type.charAt(0) + r.type.slice(1).toLowerCase().replaceAll("_", " ")}</td>
                        <td className={tdClass}>{r.units.toLocaleString("en-GB")}</td>
                        <td className={`${tdClass} font-mono`}>{r.batch}</td>
                        <td className={tdClass}>{r.reason ?? "-"}</td>
                        <td className={tdClass}>{r.staff ?? "-"}</td>
                      </tr>
                    ))}
                    {history.length === 0 ? (
                      <tr>
                        <td className={tdClass} colSpan={6}>
                          No movements yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </section>
            ),
          },
        ]}
      />
    </div>
  );
}

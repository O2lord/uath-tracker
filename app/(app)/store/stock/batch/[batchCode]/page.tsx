import { notFound } from "next/navigation";
import { RowViewDialog } from "@/components/forms/FormDialog";
import { PageTitle } from "@/components/nav/PageTitle";
import { BackButton } from "@/components/ui/BackButton";
import { bottleText } from "@/lib/units";
import { Tabs } from "@/components/ui/Tabs";
import { tableClass, tdClass, thClass } from "@/components/ui/styles";
import { can } from "@/server/auth/permissions";
import { requireSession } from "@/server/auth/session";
import { getBatchDetail } from "@/server/services/batch-detail.service";
import { getReorderLevelAt } from "@/server/services/reorder-level.service";
import { listBatchLabelsAtLocation, type ShelfLabel } from "@/server/services/stock.service";
import { formatQuantity } from "@/lib/units";
import { SetReorderLevel } from "../../ReorderLevel";

export const metadata = { title: "Stock details" };

const words = (type: string) => type.charAt(0) + type.slice(1).toLowerCase().replaceAll("_", " ");

export default async function BatchDetailPage({ params }: { params: Promise<{ batchCode: string }> }) {
  const session = await requireSession();
  const locationId = session.workLocationId;
  if (!can(session.role, "view_location_stock") || !locationId) notFound();
  const data = await getBatchDetail(decodeURIComponent((await params).batchCode), locationId);
  if (!data) notFound();
  const { batch, history } = data;
  const reorder = await getReorderLevelAt(batch.item_code, locationId);
  const maySetReorder = can(session.role, "count_stock") || can(session.role, "manage_par_levels");

  const labels = await listBatchLabelsAtLocation(batch.code, locationId);
  // What is left in one labelled bottle or pack: an amount for a measured bottle, tests or pieces for the rest.
  const leftIn = (l: ShelfLabel) =>
    l.amountPerLabel !== null
      ? `${formatQuantity(l.amountRemaining ?? 0)} of ${formatQuantity(l.amountPerLabel)} ${batch.unit}`
      : l.piecesPerPack > 1
        ? `${formatQuantity(l.piecesRemaining)} of ${formatQuantity(l.piecesPerPack)}`
        : "-";

  const facts: [string, string][] = [
    ["Item", batch.item],
    // The batch code only stands in when the stock has no labels of its own.
    ...(labels.length === 0 ? ([["Batch", batch.code]] as [string, string][]) : []),
    ["Expiry", batch.expiry ?? "-"],
    [`On the shelf (${batch.unit})`, [String(batch.on_hand), bottleText(batch.on_hand, batch.unit, batch.pack_size)].filter(Boolean).join(" = ")],
    ["Loose pieces", String(batch.loose)],
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <BackButton href="/store/stock" label="Back to stock" />
        <h1 className="sr-only">{batch.item}</h1>
      </div>
      <PageTitle title={batch.item} />
      {reorder && maySetReorder ? <SetReorderLevel locationId={locationId} itemName={batch.item} {...reorder} /> : null}
      <Tabs
        label="Stock details"
        tabs={[
          ...(labels.length > 0
            ? [
                {
                  id: "labels",
                  label: "Available",
                  count: labels.length,
                  content: (
                    <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
                      <table className={tableClass}>
                        <thead>
                          <tr>
                            {["Label", "Left", "Status"].map((h) => (
                              <th key={h} className={thClass}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {labels.map((l) => (
                            <tr key={l.code}>
                              <td className={`${tdClass} font-mono`}>{l.code}</td>
                              <td className={tdClass}>{leftIn(l)}</td>
                              <td className={tdClass}>{l.opened ? "Open" : "Sealed"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </section>
                  ),
                },
              ]
            : []),
          {
            id: "overview",
            label: "Overview",
            content: (
              <dl className="grid gap-4 rounded-xl border border-line bg-surface p-5 text-sm sm:grid-cols-2">
                {facts.map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted">{label}</dt>
                    <dd className="font-semibold">{value}</dd>
                  </div>
                ))}
                {reorder ? (
                  <div>
                    <dt className="text-muted">Reorder level here ({reorder.unit})</dt>
                    <dd className="font-semibold">{reorder.level}</dd>
                  </div>
                ) : null}
              </dl>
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
                      {["Time", "Type", "Change", "Reason", "Staff"].map((h) => (
                        <th key={h} className={thClass}>{h}</th>
                      ))}
                      <th className={thClass}><span className="sr-only">Details</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((r, i) => (
                      <tr key={i}>
                        <td className={`${tdClass} whitespace-nowrap`}>{r.at}</td>
                        <td className={tdClass}>{words(r.type)}</td>
                        <td className={`${tdClass} font-semibold ${r.change.startsWith("-") ? "text-red-600" : r.change.startsWith("+") ? "text-green-700" : ""}`}>{r.change}</td>
                        <td className={tdClass}>{r.reason ?? "-"}</td>
                        <td className={tdClass}>{r.staff ?? "-"}</td>
                        <td className={`${tdClass} text-right`}>
                          {r.usage ? (
                            <RowViewDialog buttonLabel="What it was used for">
                              <dl className="grid gap-4 text-left text-sm sm:grid-cols-2">
                                {(
                                  [
                                    ["Worksheet", r.usage.worksheet],
                                    ["Invoice number", r.usage.invoiceNumber],
                                    ["Tests or sections", r.usage.section ?? (r.usage.worksheet ? null : "Not recorded")],
                                    ["Used for", r.usage.usedFor],
                                    ["Quantity", r.change.replace(/^-/, "")],
                                    ["Date used", r.usage.usedOn],
                                    ["Note", r.usage.note],
                                    ["Label", r.usage.label],
                                    ["Entered by", r.staff],
                                    ["Entered at", r.at],
                                  ] as [string, string | null | undefined][]
                                )
                                  .filter(([, value]) => value)
                                  .map(([label, value]) => (
                                    <div key={label}>
                                      <dt className="text-muted">{label}</dt>
                                      <dd className="font-semibold">{value}</dd>
                                    </div>
                                  ))}
                              </dl>
                            </RowViewDialog>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                    {history.length === 0 ? (
                      <tr>
                        <td className={tdClass} colSpan={6}>No movements yet.</td>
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

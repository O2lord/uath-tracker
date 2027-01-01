import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { listLocations } from "@/server/services/catalog.service";
import { receiveAddressFor } from "@/lib/section";
import { requirePermission } from "@/server/auth/session";
import { findTransferByCode, getReceiptProgress } from "@/server/services/receive.service";
import { getTransferDetail, listReceiptRows } from "@/server/services/transfer.service";
import { RowViewDialog } from "@/components/forms/FormDialog";
import { TRANSFER_STATUS_LABEL } from "@/types/transfers";
import { canSwitchUnit, lineCountUnit } from "@/lib/pack-size";
import { acceptsDecimals, formatQuantity } from "@/lib/units";
import { tableClass, tdClass, thClass } from "@/components/ui/styles";
import { BackButton } from "@/components/ui/BackButton";
import { ColdStorageTag } from "@/components/ui/ColdStorageTag";
import { StatusIcon } from "@/components/ui/StatusIcon";
import { ReceiveSession } from "./ReceiveSession";
import { ExportDetails } from "@/components/ui/ExportDetails";
import { ScanSlipButton } from "./ScanSlipButton";

export const metadata = { title: "Receive transfer" };

const ROWS_SHOWN = 300;

export default async function ReceiveTransferPage({ params }: { params: Promise<{ code: string }> }) {
  const session = await requirePermission("receive");
  const { code } = await params;
  // Checked here as well as in the layout, which does not run again when a link inside the app is clicked.
  const workingAt = (await listLocations()).find((l) => l.id === (session.workLocationId ?? session.homeLocationId));
  const atLab = workingAt?.type === "LAB";
  const path = (await headers()).get("x-pathname");
  const receive = path ? receiveAddressFor(path, atLab) : null;
  if (receive) redirect(receive);
  const backHref = `${atLab ? "/lab" : "/store"}/transfers?tab=incoming`;
  const found = await findTransferByCode(decodeURIComponent(code));
  // A transfer for another location looks the same as one that does not exist.
  if (!found || found.toLocationId !== (session.workLocationId ?? session.homeLocationId)) notFound();

  if (found.status === "DISPATCHED") {
    return (
      <div className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-center justify-center gap-3 text-center">
        <h1 className="flex items-center gap-2 font-mono text-[22px] font-bold tracking-tight">
          {found.code}
          <StatusIcon status="DISPATCHED" />
        </h1>
        <p className="text-sm text-zinc-500">Carried by {found.carriedByName ?? "Not recorded"}</p>
        <p className="text-sm">This transfer has not been opened yet. Scan its slip to start receiving.</p>
        <ScanSlipButton userId={session.userId} />
        <BackButton href={backHref} label="Back to receive" />
      </div>
    );
  }

  if (found.status === "RECEIVING") {
    const p = await getReceiptProgress(found.id);
    return (
      <div className="flex w-full flex-col gap-4">
        <div>
          <p className="text-sm text-zinc-500">Being received</p>
          <h1 className="flex items-center gap-2 font-mono text-[22px] font-bold tracking-tight">
            {p.code}
            <StatusIcon status="RECEIVING" />
          </h1>
          <p className="mt-1 text-sm text-zinc-500">Carried by {p.carriedByName ?? "Not recorded"}</p>
        </div>
        <ReceiveSession
          transferId={p.transferId}
          code={p.code}
          userId={session.userId}
          serialExpected={p.serialExpected}
          serialScanned={p.serialScanned}
          labels={p.labels}
          unscannedLabels={p.unscannedLabels}
          packsOnSlip={p.packsOnSlip}
          packsReceived={p.packsReceived}
          quantityLines={p.quantityLines.map((l) => ({
            batchCode: l.batchCode,
            itemName: l.itemName,
            coldStorage: l.coldStorage,
            counted: l.counted,
            inPieces: l.inPieces,
            canSwitch: canSwitchUnit(l.unit, l.packSize),
            lineUnit: lineCountUnit(l.unit, l.inPieces),
            partsOk: !l.inPieces && acceptsDecimals(l.unit),
            byScan: l.byScan,
            packsScanned: l.packsScanned,
          }))}
        />
      </div>
    );
  }

  // Closed, read-only summary. Drafts and cancelled transfers are not the receiver's business.
  if (found.status === "DRAFT" || found.status === "CANCELLED") notFound();
  const detail = await getTransferDetail(found.code);
  if (!detail) notFound();
  const missingSerials = detail.serialItems.filter((i) => !i.received);
  const shortBatches = detail.quantityItems.filter((i) => i.missing > 0);
  const receivedRows = (await listReceiptRows(found.id)).filter((r) => r.received > 0);
  const withUnit = (n: number, inPieces: boolean) => (inPieces ? `${n.toLocaleString("en-GB")} ${n === 1 ? "piece" : "pieces"}` : formatQuantity(n));

  // What the Export button prints above the table: the code and route sit under the title, the rest is who and when.
  const t = detail.transfer;
  const exportDetails = [
    { label: "Status", value: TRANSFER_STATUS_LABEL[found.status] ?? found.status },
    { label: "Carried by", value: t.carriedByName ?? "Not recorded" },
    ...(t.dispatchedAt ? [{ label: "Dispatched", value: t.dispatchedAt.toLocaleString("en-GB") }] : []),
    ...(detail.receiptStartedByName ? [{ label: "Received by", value: detail.receiptStartedByName }] : []),
    ...(detail.receiptClosedByName && t.receiptClosedAt
      ? [{ label: "Receipt closed", value: t.receiptClosedAt.toLocaleString("en-GB") }]
      : []),
  ];

  return (
    <div className="flex w-full flex-col gap-4">
      <ExportDetails title="Receipt" heading={t.code} route={{ from: detail.fromName, to: detail.toName }} details={exportDetails} />
      <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        {found.status === "RECEIVED" ? null : (
          <p className="text-sm text-zinc-500">{TRANSFER_STATUS_LABEL[found.status] ?? found.status}</p>
        )}
        <h1 className="flex items-center gap-2 font-mono text-[22px] font-bold tracking-tight">
          {detail.transfer.code}
          <StatusIcon status={found.status} />
        </h1>
        <p className="mt-1 text-sm text-zinc-500">
          {detail.fromName} to {detail.toName}
        </p>
        <p className="text-sm text-zinc-500">Carried by {detail.transfer.carriedByName ?? "Not recorded"}</p>
      </div>
      <div data-export-slot className="contents" />
      </div>

      {missingSerials.length === 0 && shortBatches.length === 0 ? (
        <p className="rounded-xl border border-ok bg-ok-soft p-3 text-sm">Everything on this transfer is accounted for.</p>
      ) : (
        <>
          {missingSerials.length > 0 ? (
            <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
              <h2 className="mb-2 font-medium">Bottles reported missing ({missingSerials.length})</h2>
              <table className={tableClass}>
                <thead>
                  <tr>
                    <th className={thClass}>Serial</th>
                    <th className={thClass}>Item</th>
                    <th className={thClass}>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {missingSerials.map((i) => (
                    <tr key={i.itemId}>
                      <td className={`${tdClass} font-mono`}>{i.serial}</td>
                      <td className={tdClass}>{i.itemName}</td>
                      <td className={tdClass}>
                        {i.resolution === "FOUND" ? "Found" : i.resolution === "WRITTEN_OFF" ? "Written off" : "Awaiting supervisor"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
          {shortBatches.length > 0 ? (
            <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
              <h2 className="mb-2 font-medium">Short counts</h2>
              <table className={tableClass}>
                <thead>
                  <tr>
                    <th className={thClass}>Batch</th>
                    <th className={thClass}>Item</th>
                    <th className={thClass}>Sent</th>
                    <th className={thClass}>Counted</th>
                    <th className={thClass}>Short by</th>
                  </tr>
                </thead>
                <tbody>
                  {shortBatches.map((i) => (
                    <tr key={i.itemId}>
                      <td className={`${tdClass} font-mono`}>{i.batchCode}</td>
                      <td className={tdClass}>
                        {i.itemName}
                        <ColdStorageTag cold={i.coldStorage} />
                      </td>
                      <td className={tdClass}>{withUnit(i.dispatched, i.inPieces)}</td>
                      <td className={tdClass}>{withUnit(i.received ?? 0, i.inPieces)}</td>
                      <td className={tdClass}>{withUnit(i.missing, i.inPieces)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
        </>
      )}

      {receivedRows.length > 0 ? (
        <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <h2 className="mb-2 pt-2 font-medium">Received ({receivedRows.length})</h2>
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={thClass}>Actions</th>
                <th className={thClass}>Code</th>
                <th className={thClass}>Item</th>
                <th className={thClass}>Sent</th>
                <th className={thClass}>Received</th>
              </tr>
            </thead>
            <tbody>
              {receivedRows.slice(0, ROWS_SHOWN).map((r) => (
                <tr key={r.key}>
                  <td className={tdClass}>
                    {r.bottles.length > 0 ? (
                      <RowViewDialog buttonLabel={`View bottles in ${r.code}`} title={`${r.itemName}, pack ${r.code}`}>
                        <table className={tableClass}>
                          <thead>
                            <tr>
                              <th className={thClass}>Bottle</th>
                              <th className={thClass}>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {r.bottles.map((b) => (
                              <tr key={b.serial}>
                                <td className={`${tdClass} font-mono`}>{b.serial}</td>
                                <td className={tdClass}>{b.received ? "Received" : "Not received"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </RowViewDialog>
                    ) : null}
                  </td>
                  <td className={`${tdClass} font-mono`}>{r.code}</td>
                  <td className={tdClass}>
                    {r.itemName}
                    <ColdStorageTag cold={r.coldStorage} />
                  </td>
                  <td className={tdClass}>{withUnit(r.sent, r.inPieces)}</td>
                  <td className={tdClass}>{withUnit(r.received, r.inPieces)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {receivedRows.length > ROWS_SHOWN ? (
            <p className="mt-2 text-sm text-zinc-500">
              Showing the first {ROWS_SHOWN} of {receivedRows.length}.
            </p>
          ) : null}
        </section>
      ) : null}

      <BackButton href={backHref} label="Back to receive" />
    </div>
  );
}

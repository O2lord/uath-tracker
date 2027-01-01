import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAnyPermission } from "@/server/auth/session";
import { mayUseLocation } from "@/server/domain/location-access";
import { can } from "@/server/auth/permissions";
import { acceptsDecimals } from "@/lib/units";
import { describeRequestQuantity, isRollUnit } from "@/lib/pack-size";
import {
  getTransferDetail,
  listRecentCarriers,
  listTransferContainers,
  type TransferContainerRow,
  type TransferDetail,
} from "@/server/services/transfer.service";
import { ActionForm } from "@/components/forms/ActionForm";
import { RowViewDialog } from "@/components/forms/FormDialog";
import { BackButton } from "@/components/ui/BackButton";
import { ColdStorageTag } from "@/components/ui/ColdStorageTag";
import { ExportDetails } from "@/components/ui/ExportDetails";
import { TransferRoute, TransferStatusPill } from "@/components/ui/TransferMeta";
import {
  linkButtonClass,
  monoChipClass,
  panelClass,
  tableClass,
  tdClass,
} from "@/components/ui/styles";
import { TRANSFER_STATUS_LABEL } from "@/types/transfers";
import { ConfirmDispatchBar } from "./ConfirmDispatchBar";
import { DraftBuilder } from "./DraftBuilder";
import { cancelTransferAction, removeAllItemsAction, removeContainerAction, removeItemAction } from "./actions";

export const metadata = { title: "Transfer" };

const SERIAL_ROWS_SHOWN = 300;

/** Small uppercase column headings, as in the transfer design. */
const headClass =
  "border-b border-line px-2.5 py-2 text-xs font-semibold uppercase tracking-wider text-side-title";

/** A bulk quantity with its word: "1 bottle", "2 packs", "10 pieces". */
function BulkAmount({ value, item }: { value: number; item: TransferDetail["quantityItems"][number] }) {
  if (item.inPieces) return <>{describeRequestQuantity(value, item.unit, true)}</>;
  // A reagent counted in mL, litres and so on is held in that unit, so its bottles are worked out from the pack size.
  const measured = item.testsPerUnit === null && acceptsDecimals(item.unit) && item.packSize > 1;
  const word = measured || item.testsPerUnit !== null ? "bottle" : isRollUnit(item.unit) ? "roll" : null;
  if (!word) return <>{describeRequestQuantity(value, item.unit, false)}</>;
  const count = measured ? value / item.packSize : value;
  return (
    <>
      {count.toLocaleString("en-GB")} {count === 1 ? word : `${word}s`}
    </>
  );
}

function serialStatus(i: TransferDetail["serialItems"][number], draft: boolean): string {
  if (draft) return "On draft";
  if (i.resolution === "FOUND") return "Missing, then found";
  if (i.resolution === "WRITTEN_OFF") return "Missing, written off";
  if (i.received) return "Received";
  if (i.missing > 0) return "Missing";
  return "In transit";
}

/** How a whole carton or pack of bottles stands: on the draft, in transit, received (or part of it). */
function containerStatus(c: TransferContainerRow, draft: boolean): string {
  if (draft) return "On draft";
  if (c.received >= c.bottles) return "Received";
  if (c.missing > 0) return c.missing >= c.bottles ? "Missing" : `${c.missing.toLocaleString("en-GB")} missing`;
  if (c.received > 0) return `${c.received.toLocaleString("en-GB")} of ${c.bottles.toLocaleString("en-GB")} received`;
  return "In transit";
}

/** One label-over-value pair in the timeline card. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="text-[13px] text-muted">
      {label}
      <b className="mt-0.5 block text-sm font-semibold text-ink">{children}</b>
    </div>
  );
}

export default async function TransferPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const session = await requireAnyPermission("view_transfers", "dispatch");
  // Viewing is open to view_transfers; building, removing items and dispatching need dispatch (the actions check it too).
  const detail = await getTransferDetail(decodeURIComponent(code));
  if (!detail) notFound();
  // Only for the people at either end. Building and dispatching belong to the sending store alone.
  const sender = mayUseLocation(session, detail.transfer.fromLocationId);
  if (!sender && !mayUseLocation(session, detail.transfer.toLocationId)) notFound();
  const mayEdit = can(session.role, "dispatch") && sender;
  const mayCancel = mayEdit && can(session.role, "cancel_transfer");

  const { transfer: t, serialItems, quantityItems, totals } = detail;
  const draft = t.status === "DRAFT";
  // Bottles that went in a whole carton or pack are shown as that carton or pack. Only bottles that went on their
  // own are listed one by one.
  const containers = await listTransferContainers(t.id);
  const looseIds = new Set(containers.looseItemIds);
  const looseItems = serialItems.filter((i) => looseIds.has(i.itemId));
  // A draft can be changed only by someone who may dispatch; everyone else sees it read-only.
  const editing = draft && mayEdit;
  const recentCarriers = editing ? await listRecentCarriers() : [];
  const hasSlip = t.status !== "DRAFT" && t.status !== "CANCELLED";
  const bulkCount = totals.quantityTotal + totals.pieceTotal;

  // How the bottles stand once the receipt has closed. "Received" is what was scanned at the door; a bottle that turned
  // up later through Resolve is counted as found, so a transfer with found bottles does not read as if nothing arrived.
  const bottlesFound = serialItems.filter((i) => i.resolution === "FOUND").length;
  const bottlesWrittenOff = serialItems.filter((i) => i.resolution === "WRITTEN_OFF").length;
  const bottlesStillMissing = serialItems.filter((i) => i.missing > 0 && !i.resolution).length;
  const bottleBreakdown = [
    `${totals.serialReceived.toLocaleString("en-GB")} received`,
    bottlesFound > 0 ? `${bottlesFound.toLocaleString("en-GB")} found later` : null,
    bottlesWrittenOff > 0 ? `${bottlesWrittenOff.toLocaleString("en-GB")} written off` : null,
    bottlesStillMissing > 0 ? `${bottlesStillMissing.toLocaleString("en-GB")} still missing` : null,
  ]
    .filter(Boolean)
    .join(", ");

  // Same rule as the slip: name only the level one step above what was sent. Bottles from a pack -> the pack's
  // part, packs from a carton -> the carton's part, whole cartons -> the batch's part. Lowest level with parts wins.
  const packParts = detail.containerParts.filter((p) => p.level === "pack");
  const cartonParts = detail.containerParts.filter((p) => p.level === "carton");
  const shownParts =
    packParts.length > 0
      ? packParts.map((p) => ({ code: p.code, letter: p.letter }))
      : cartonParts.length > 0
        ? cartonParts.map((p) => ({ code: p.code, letter: p.letter }))
        : detail.parts.map((p) => ({ code: p.batchCode, letter: p.letter }));

  // What the Export button prints above the table: the code and route sit in the title row, so this holds only the
  // rest, in the same order as the timeline card on the page, four to a row. The status leads, so a transfer that was
  // received with a discrepancy says so on the printout too, not only in the pill on the page.
  const exportDetails: { label: string; value: string }[] = [
    { label: "Status", value: TRANSFER_STATUS_LABEL[t.status] ?? t.status },
    { label: "Started by", value: detail.createdByName },
    ...(t.dispatchedAt ? [{ label: "Dispatched", value: t.dispatchedAt.toLocaleString("en-GB") }] : []),
    ...(t.dispatchedAt ? [{ label: "Carried by", value: t.carriedByName ?? "Not recorded" }] : []),
    ...(detail.receiptStartedByName ? [{ label: "Received by", value: detail.receiptStartedByName }] : []),
    ...(detail.receiptClosedByName && t.receiptClosedAt
      ? [{ label: "Receipt closed", value: t.receiptClosedAt.toLocaleString("en-GB") }]
      : []),
    ...(totals.serialCount > 0
      ? [
          {
            label: "Bottles",
            value: draft ? `${totals.serialCount}` : `${totals.serialCount} (${bottleBreakdown})`,
          },
        ]
      : []),
    ...(bulkCount > 0 ? [{ label: "Bulk items", value: `${bulkCount.toLocaleString("en-GB")}` }] : []),
    ...(shownParts.length > 0
      ? [{ label: "Parts", value: shownParts.map((p) => `${p.code} part ${p.letter}`).join(", ") }]
      : []),
    ...(detail.requestCode ? [{ label: "For request", value: detail.requestCode }] : []),
    ...(t.note ? [{ label: "", value: `Note: ${t.note}` }] : []),
  ];

  // Approving a request writes "For request REQ..." as the note, which only repeats the request link in the pop-up.
  const note = t.note && t.note !== `For request ${detail.requestCode}` ? t.note : null;

  // Everything being sent is one list: bulk lines, whole cartons, whole packs, then single bottles.
  const removeLine = (itemId: string) => (
    <ActionForm action={removeItemAction} submitLabel="Remove" compact className="flex gap-2">
      <input type="hidden" name="transferId" value={t.id} />
      <input type="hidden" name="code" value={t.code} />
      <input type="hidden" name="itemId" value={itemId} />
    </ActionForm>
  );
  const containerRows = [
    ...containers.cartons.map((c) => ({ kind: "carton" as const, c })),
    ...containers.packs.map((c) => ({ kind: "pack" as const, c })),
  ];
  const rowCount = quantityItems.length + containerRows.length + looseItems.length;

  return (
    <div className="flex flex-col gap-5">
      <BackButton href="/store/transfers" label="Back to transfers" />
      <ExportDetails
        title="Transfer"
        heading={t.code}
        route={{ from: detail.fromName, to: detail.toName }}
        details={exportDetails}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* One row: the route on the left, the page's buttons on the right. A draft needs no badge: its buttons say so. */}
        <div className="flex flex-wrap items-center gap-3">
          {draft ? null : <TransferStatusPill status={t.status} withIcon />}
          <h1 className="sr-only">{t.code}</h1>
          <div className="flex items-center gap-2 text-[15px]">
            <TransferRoute from={detail.fromName} to={detail.toName} plain={draft} />
            {/* Who and when, the request it is for and any note: in a pop-up, so the page starts at the items. */}
            <RowViewDialog buttonLabel="View details" title="Transfer details">
              <div className="flex flex-col gap-4 text-sm">
                <div className="flex flex-wrap gap-x-8 gap-y-3">
                  <Fact label="Started by">{detail.createdByName}</Fact>
                  {detail.dispatchedByName && t.dispatchedAt ? (
                    <Fact label="Dispatched">{t.dispatchedAt.toLocaleString("en-GB")}</Fact>
                  ) : null}
                  {t.dispatchedAt ? <Fact label="Carried by">{t.carriedByName ?? "Not recorded"}</Fact> : null}
                  {detail.receiptStartedByName ? <Fact label="Received by">{detail.receiptStartedByName}</Fact> : null}
                  {detail.receiptClosedByName && t.receiptClosedAt ? (
                    <Fact label="Receipt closed">
                      {t.receiptClosedAt.toLocaleString("en-GB")} by {detail.receiptClosedByName}
                    </Fact>
                  ) : null}
                  {detail.requestCode ? (
                    <Fact label="For request">
                      <Link href={`/store/requests/${detail.requestCode}`} className="font-mono text-side-title underline">
                        {detail.requestCode}
                      </Link>
                    </Fact>
                  ) : null}
                </div>
                {note ? <p>Note: {note}</p> : null}
              </div>
            </RowViewDialog>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3">
        {editing ? (
          <>
            <DraftBuilder
              transferId={t.id}
              code={t.code}
              fromName={detail.fromName}
              toName={detail.toName}
              bottleCount={totals.serialCount}
              bulkTotal={totals.quantityTotal}
              pieceTotal={totals.pieceTotal}
              bottles={looseItems.map((i) => ({ id: i.itemId, serial: i.serial, itemName: i.itemName }))}
              containers={[
                ...containers.cartons.map((c) => ({ kind: "carton" as const, code: c.code, itemName: c.itemName, bottles: c.bottles })),
                ...containers.packs.map((c) => ({ kind: "pack" as const, code: c.code, itemName: c.itemName, bottles: c.bottles })),
              ]}
              bulk={quantityItems.map((i) => ({
                id: i.itemId,
                batchCode: i.batchCode,
                itemName: i.itemName,
                quantity: i.dispatched,
                inPieces: i.inPieces,
              }))}
            />
            {mayCancel ? (
              <ActionForm
                action={cancelTransferAction}
                submitLabel="Cancel this draft"
                danger
                buttonClassName="rounded-lg border border-red-300 bg-surface px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                confirm="Cancel this draft? Scanned items are released."
              >
                <input type="hidden" name="transferId" value={t.id} />
              </ActionForm>
            ) : null}
          </>
        ) : null}
        {hasSlip ? (
          <>
            <a href={`/api/transfers/${t.code}?format=label`} target="_blank" rel="noreferrer" className={linkButtonClass}>
              Open barcode label (PDF)
            </a>
            <a href={`/api/transfers/${t.code}?format=pdf`} target="_blank" rel="noreferrer" className={linkButtonClass}>
              Open transfer slip (PDF)
            </a>
            {t.status === "RECEIVED_WITH_DISCREPANCY" ? (
              <Link href="/reports/discrepancies?tab=open" className={linkButtonClass}>
                See discrepancies
              </Link>
            ) : null}
          </>
        ) : null}
        {/* The Export button (components/ui/PageExport.tsx) fills this, so it ends the row. */}
        <div data-export-slot className="contents" />
        </div>
      </div>

      {shownParts.length > 0 ? (
        <section className={`${panelClass} flex flex-wrap items-center gap-2 text-sm text-muted`}>
          <span>Parts on this transfer:</span>
          {shownParts.map((p) => (
            <span key={`${p.code}-${p.letter}`} className={monoChipClass}>
              {p.code} part {p.letter}
            </span>
          ))}
        </section>
      ) : null}

      <section className={`${panelClass} overflow-x-auto`}>
        <h2 className="mb-2 text-[17px] font-semibold">{draft ? "Items to send" : "Items"}</h2>
        {editing && rowCount > 0 ? (
          <div className="mb-3 flex justify-end">
            <ActionForm
              action={removeAllItemsAction}
              submitLabel="Remove all"
              compact
              danger
              className="flex gap-2"
              confirm="Remove everything from this draft? It is released and can be scanned again."
            >
              <input type="hidden" name="transferId" value={t.id} />
              <input type="hidden" name="code" value={t.code} />
              <input type="hidden" name="scope" value="all" />
            </ActionForm>
          </div>
        ) : null}
        {!draft && t.status !== "CANCELLED" && serialItems.length > 0 ? (
          <p className="mb-2 text-sm text-muted">{bottleBreakdown}</p>
        ) : null}
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={headClass}>Code</th>
              <th className={headClass}>Item</th>
              <th className={headClass}>Carton</th>
              <th className={headClass}>Quantity</th>
              {!draft ? <th className={headClass}>Received</th> : null}
              {!draft ? <th className={headClass}>Status</th> : null}
              {editing ? (
                <th className={headClass}>
                  <span className="sr-only">Remove</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {quantityItems.map((i) => (
              <tr key={i.itemId}>
                <td className={`${tdClass} font-mono text-[13px]`}>{i.packCodes ?? i.batchCode}</td>
                <td className={tdClass}>
                  {i.itemName}
                  <ColdStorageTag cold={i.coldStorage} />
                </td>
                <td className={`${tdClass} font-mono text-[13px]`}>{i.cartonCode ?? "-"}</td>
                <td className={tdClass}>
                  <BulkAmount value={i.dispatched} item={i} />
                </td>
                {!draft ? (
                  <td className={tdClass}>{i.received != null ? <BulkAmount value={i.received} item={i} /> : "-"}</td>
                ) : null}
                {!draft ? (
                  <td className={tdClass}>
                    {i.missing > 0
                      ? `${i.missing} missing (found ${i.found}, written off ${i.writtenOff})`
                      : i.received != null
                        ? "Received"
                        : t.status === "CANCELLED"
                          ? "-"
                          : "In transit"}
                  </td>
                ) : null}
                {editing ? <td className={tdClass}>{removeLine(i.itemId)}</td> : null}
              </tr>
            ))}
            {containerRows.map(({ kind, c }) => (
              <tr key={c.code}>
                <td className={`${tdClass} font-mono text-[13px]`}>{c.code}</td>
                <td className={tdClass}>{c.itemName}</td>
                <td className={`${tdClass} font-mono text-[13px]`}>
                  {kind === "carton" ? c.code : (c.cartonCode ?? "-")}
                </td>
                <td className={tdClass}>1 {kind}</td>
                {!draft ? (
                  <td className={tdClass}>
                    {c.received >= c.bottles
                      ? `1 ${kind}`
                      : c.received > 0
                        ? `${c.received.toLocaleString("en-GB")} of ${c.bottles.toLocaleString("en-GB")}`
                        : "-"}
                  </td>
                ) : null}
                {!draft ? <td className={tdClass}>{containerStatus(c, draft)}</td> : null}
                {editing ? (
                  <td className={tdClass}>
                    <ActionForm action={removeContainerAction} submitLabel="Remove" compact className="flex gap-2">
                      <input type="hidden" name="transferId" value={t.id} />
                      <input type="hidden" name="code" value={t.code} />
                      <input type="hidden" name="kind" value={kind} />
                      <input type="hidden" name="containerCode" value={c.code} />
                    </ActionForm>
                  </td>
                ) : null}
              </tr>
            ))}
            {looseItems.slice(0, SERIAL_ROWS_SHOWN).map((i) => (
              <tr key={i.itemId}>
                <td className={`${tdClass} font-mono text-[13px]`}>{i.serial}</td>
                <td className={tdClass}>{i.itemName}</td>
                <td className={`${tdClass} font-mono text-[13px]`}>{i.cartonCode ?? "-"}</td>
                <td className={tdClass}>1 bottle</td>
                {!draft ? <td className={tdClass}>{i.received ? "1" : "-"}</td> : null}
                {!draft ? <td className={tdClass}>{serialStatus(i, draft)}</td> : null}
                {editing ? <td className={tdClass}>{removeLine(i.itemId)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
        {rowCount === 0 ? (
          <p className="py-9 text-center text-sm text-muted">
            {draft ? "Nothing added yet." : "Nothing on this transfer."}
          </p>
        ) : null}
        {looseItems.length > SERIAL_ROWS_SHOWN ? (
          <p className="mt-2 text-sm text-muted">
            Showing the first {SERIAL_ROWS_SHOWN} of {looseItems.length} single bottles. The full list is in the transfer
            JSON at /api/transfers/{t.code}.
          </p>
        ) : null}
      </section>

      {editing ? (
        <ConfirmDispatchBar
          transferId={t.id}
          code={t.code}
          total={totals.all}
          pieceTotal={totals.pieceTotal}
          recentCarriers={recentCarriers}
        />
      ) : null}
    </div>
  );
}

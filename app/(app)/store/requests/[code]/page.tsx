import { BackButton } from "@/components/ui/BackButton";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can, canWorkAtAnyLocation } from "@/server/auth/permissions";
import { listActiveItemTypes, listActiveLocations } from "@/server/services/catalog.service";
import { formatQuantity, acceptsDecimals } from "@/lib/units";
import { canSwitchUnit, isPieceUnit } from "@/lib/pack-size";
import { inLab, labScope } from "@/lib/lab-scope";
import { getRequestDetail } from "@/server/services/request.service";
import { getAvailableByItemType, getAvailablePiecesByItemType } from "@/server/services/stock.service";
import { REQUEST_STATUS_LABEL } from "@/types/requests";
import { TRANSFER_STATUS_LABEL } from "@/types/transfers";
import { ActionForm } from "@/components/forms/ActionForm";
import { RowViewDialog } from "@/components/forms/FormDialog";
import { PackEquivalent } from "@/components/ui/PackEquivalent";
import { Tag } from "@/components/ui/Tag";
import { cardClass, ghostButtonClass, inputClass, tableClass, tdClass, thClass } from "@/components/ui/styles";
import {
  anotherTransferAction,
  approveRequestAction,
  cancelRequestAction,
  closeLineAction,
  submitRequestAction,
  updateDraftAction,
} from "../actions";
import { requireRequestsAccess, seesAllRequests, worksAt } from "../access";
import { DraftItems } from "./DraftItems";
import { RejectRequestDialog } from "./RejectRequestDialog";
import { ReviewRequest } from "./ReviewRequest";
import { STATUS_TONE } from "../status";

export const metadata = { title: "Stock request" };

type RequestLine = NonNullable<Awaited<ReturnType<typeof getRequestDetail>>>["lines"][number];

/**
 * A line quantity with its unit beside it ("10 Pack"), plus the piece equivalent for packs, so it is never a guess.
 * A line asked for in loose pieces shows "10 pieces" and no pack equivalent.
 */
function Qty({ value, line }: { value: number; line: RequestLine }) {
  if (line.inPieces) {
    return (
      <>
        {value.toLocaleString("en-GB")}
        <span className="ml-1 text-xs text-muted">{value === 1 ? "piece" : "pieces"}</span>
      </>
    );
  }
  // An item counted in pieces is stored in pieces (1 pack of 100 is saved as 100), so a whole number of packs is
  // shown the way it was asked for: "1 pack", with the pieces beside it.
  if (isPieceUnit(line.unitOfMeasure) && line.packSize > 1 && value % line.packSize === 0) {
    const packs = value / line.packSize;
    return (
      <>
        {packs.toLocaleString("en-GB")}
        <span className="ml-1 text-xs text-muted">{packs === 1 ? "pack" : "packs"}</span>
        <span className="ml-1 text-xs text-muted">({value.toLocaleString("en-GB")} pieces)</span>
      </>
    );
  }
  return (
    <>
      {formatQuantity(value)}
      <span className="ml-1 text-xs text-muted">{line.unitOfMeasure}</span>
      <PackEquivalent quantity={value} unit={line.unitOfMeasure} packSize={line.packSize} />
    </>
  );
}

export default async function RequestPage({ params }: { params: Promise<{ code: string }> }) {
  const session = await requireRequestsAccess();
  const { code } = await params;
  const detail = await getRequestDetail(decodeURIComponent(code));
  if (!detail) notFound();

  const { request: r, lines, transfers: linked } = detail;

  // Lab staff and store keepers only see requests that involve their own location.
  const involved =
    seesAllRequests(session) ||
    (session.homeLocationId !== null &&
      (session.homeLocationId === r.requestingLocationId || session.homeLocationId === r.storeLocationId));
  if (!involved) notFound();
  // Until it is sent, a draft belongs to the asking location only, even by direct link.
  if (r.status === "DRAFT" && !seesAllRequests(session) && session.homeLocationId !== r.requestingLocationId) notFound();

  const labSide = can(session.role, "create_request") && worksAt(session, r.requestingLocationId);
  const storeSide = can(session.role, "review_requests") && worksAt(session, r.storeLocationId);
  const canDispatch = can(session.role, "dispatch");
  // Supervisors and admins may work at any location, so they pass labSide on every request. Withdrawing or editing a
  // sent request is the asking lab's job, so for them it only shows while they are working at the asking location.
  const actingAsLab =
    labSide && (!canWorkAtAnyLocation(session.role) || session.workLocationId === r.requestingLocationId);

  const status = r.status;
  const isDraft = status === "DRAFT";
  const isSubmitted = status === "SUBMITTED";
  const isActive = status === "APPROVED" || status === "PARTIALLY_FULFILLED";
  const reviewed = !isDraft && !isSubmitted;
  const hasOpenBalance = lines.some((l) => l.openBalance > 0);
  const hasDraftTransfer = linked.some((t) => t.status === "DRAFT");
  // A request the store has not acted on yet can be withdrawn by the asking lab. Its items are fixed once it is sent.
  const canWithdraw = isSubmitted && actingAsLab;
  // The store reviews a sent request: the items as a list, with Approve and Reject under it.
  const reviewing = isSubmitted && storeSide && !canWithdraw;

  // A draft offers the asking lab's own items (those with no lab yet stay), plus whatever the draft already lists, so
  // no saved line loses its name. A request from anywhere else that is not a lab sees every item.
  const items = await (async () => {
    if (!(isDraft && labSide)) return [];
    const [all, locs] = await Promise.all([listActiveItemTypes(), listActiveLocations()]);
    const scope = labScope(locs.find((l) => l.id === r.requestingLocationId));
    const listed = new Set(lines.map((l) => l.itemTypeId));
    return all
      .filter((i) => inLab(i.labIds, scope) || listed.has(i.id))
      .map((i) => ({ id: i.id, name: i.name, unit: i.unitOfMeasure, packSize: i.packSize }));
  })();

  // Editing a draft can move it to another store. Supervisors and admins can also change which location is asking.
  const draftLocations = isDraft && labSide ? await listActiveLocations() : [];
  const stores = draftLocations.filter((l) => l.type === "STORE").map((l) => ({ id: l.id, name: l.name }));
  const requestingOptions = canWorkAtAnyLocation(session.role)
    ? draftLocations.filter((l) => l.type !== "STORE").map((l) => ({ id: l.id, name: l.name }))
    : undefined;

  const historySteps = [
    { label: "Created", who: detail.requestedByName, at: r.createdAt, wait: "" },
    { label: "Sent to the store", who: null, at: r.submittedAt, wait: "Not sent yet" },
    { label: "Reviewed", who: detail.reviewedByName, at: r.reviewedAt, wait: "Waiting for the store" },
  ];
  const shortDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const shortTime = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  // What the asked store can send now, shown to the lab on a draft and to the store while it reviews. Lines asked for
  // in pieces are counted in pieces, the same way as the check that runs on sending.
  const showAvailable = isDraft && labSide;
  const [available, availablePieces] = showAvailable || reviewing
    ? await Promise.all([
        getAvailableByItemType(r.storeLocationId, lines.map((l) => l.itemTypeId)),
        getAvailablePiecesByItemType(r.storeLocationId, lines.filter((l) => l.inPieces).map((l) => l.itemTypeId)),
      ])
    : [new Map<string, number>(), new Map<string, number>()];

  const inStoreFor = (l: RequestLine) => (l.inPieces ? availablePieces : available).get(l.itemTypeId) ?? 0;

  const readOnlyItems = (
    <>
      <div className="overflow-x-auto">
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Item</th>
              <th className={thClass}>Requested</th>
              {showAvailable ? <th className={thClass}>Available</th> : null}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const inStore = inStoreFor(l);
              return (
                <tr key={l.id}>
                  <td className={tdClass}>{l.itemName}</td>
                  <td className={tdClass}>
                    <Qty value={l.quantityRequested} line={l} />
                  </td>
                  {showAvailable ? (
                    <td className={`${tdClass} ${inStore < l.quantityRequested ? "text-bad" : ""}`}>
                      <Qty value={inStore} line={l} />
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {r.note ? <p className="text-sm text-zinc-500">Note for the store: {r.note}</p> : null}
    </>
  );
  const initialLines = lines.map((l) => {
    // An item counted in pieces is saved in pieces, so 1 pack of 100 is stored as 100. Reopen a whole number of
    // packs in Pack, the way it was asked for.
    const asPacks =
      !l.inPieces && isPieceUnit(l.unitOfMeasure) && l.packSize > 1 && l.quantityRequested % l.packSize === 0;
    return {
      itemTypeId: l.itemTypeId,
      quantity: asPacks ? l.quantityRequested / l.packSize : l.quantityRequested,
      inPieces: l.inPieces,
      ...(asPacks ? { entry: "alt" as const } : {}),
    };
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <BackButton href="/store/transfers?tab=requests" label="Back to stock requests" />
        <div className="mt-1 flex flex-wrap items-center gap-3">
          {/* A draft needs no badge: "Edit draft" and "Send to the store" already say it has not gone. */}
          {isDraft ? null : <Tag tone={STATUS_TONE[status] ?? "brand"}>{REQUEST_STATUS_LABEL[status] ?? status}</Tag>}
          {/* The top bar shows the code; this h1 is for screen readers and names the export. */}
          <h1 className="sr-only">{r.code}</h1>
        </div>
        {/* The request line and history on the left; Withdraw and Export on the right of the same row. */}
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-zinc-500">
          <p>{storeSide && !actingAsLab ? `Request from ${detail.requestingName}` : `Request to ${detail.storeName}`}</p>
          <RowViewDialog buttonLabel="View history" title="History">
          <ol aria-label="Request history" className="flex flex-col gap-4 text-ink">
            {historySteps.map((s) => (
              <li key={s.label} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${s.at ? "bg-brand" : "border-2 border-line"}`}
                />
                <div>
                  <p className="text-[13px] font-semibold text-muted">{s.label}</p>
                  {s.at ? (
                    <p className="text-sm">
                      {s.who ? <span className="font-medium">{s.who}</span> : null}
                      {s.who ? " · " : ""}
                      <span className="text-muted">
                        {shortDate(s.at)}, {shortTime(s.at)}
                      </span>
                    </p>
                  ) : (
                    <p className="text-sm text-muted">{s.wait}</p>
                  )}
                </div>
              </li>
            ))}
          </ol>
          </RowViewDialog>
        </div>
        {/* The Export button (components/ui/PageExport.tsx) drops into the slot after Withdraw. */}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {canWithdraw ? (
            <ActionForm
              action={cancelRequestAction}
              submitLabel="Withdraw request"
              resetOnSuccess={false}
              danger
              confirm="Withdraw this request?"
              className="flex items-center"
            >
              <input type="hidden" name="requestId" value={r.id} />
              <input type="hidden" name="code" value={r.code} />
            </ActionForm>
          ) : null}
          <div data-export-slot className="contents" />
        </div>
        </div>
        {r.note ? <p className="mt-1 text-sm">Note: {r.note}</p> : null}
        {r.reviewNote ? <p className="mt-1 text-sm">Note from the store: {r.reviewNote}</p> : null}
      </div>

      {/* Lab side: a draft can be edited, sent or withdrawn. */}
      {isDraft && labSide ? (
        <section className={`${cardClass} flex flex-col gap-4`}>
          <DraftItems
            action={updateDraftAction}
            items={items}
            requestId={r.id}
            code={r.code}
            initialNote={r.note ?? ""}
            initialLines={initialLines}
            stores={stores}
            storeLocationId={r.storeLocationId}
            requestingOptions={requestingOptions}
            requestingLocationId={r.requestingLocationId}
            footer={
              <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
                <ActionForm
                  action={cancelRequestAction}
                  submitLabel="Cancel request"
                  resetOnSuccess={false}
                  danger
                  confirm="Cancel this request?"
                  buttonClassName={`${ghostButtonClass} py-2.5 text-bad`}
                  className="flex items-center"
                >
                  <input type="hidden" name="requestId" value={r.id} />
                  <input type="hidden" name="code" value={r.code} />
                </ActionForm>
                <ActionForm action={submitRequestAction} submitLabel="Send to the store" resetOnSuccess={false} className="flex items-center">
                  <input type="hidden" name="requestId" value={r.id} />
                  <input type="hidden" name="code" value={r.code} />
                </ActionForm>
              </div>
            }
          >
            {readOnlyItems}
          </DraftItems>
        </section>
      ) : null}

      {/* Store side: review a submitted request. */}
      {reviewing ? (
        <section className={cardClass}>
          <ReviewRequest
            action={approveRequestAction}
            requestId={r.id}
            code={r.code}
            reject={<RejectRequestDialog requestId={r.id} code={r.code} />}
            rows={lines.map((l) => ({
              id: l.id,
              itemName: l.itemName,
              requested: l.quantityRequested,
              requestedLabel: <Qty value={l.quantityRequested} line={l} />,
              availableLabel: <Qty value={inStoreFor(l)} line={l} />,
              short: inStoreFor(l) < l.quantityRequested,
              decimals: !l.inPieces && acceptsDecimals(l.unitOfMeasure),
              packSize: canSwitchUnit(l.unitOfMeasure, l.packSize) ? l.packSize : null,
              storedInPieces: l.inPieces || isPieceUnit(l.unitOfMeasure),
            }))}
          />
        </section>
      ) : null}

      {/* A draft the lab can edit, or a request the store is reviewing, shows its items in the card above, so this list would repeat it. */}
      {(isDraft && labSide) || reviewing ? null : (
      <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
        <h2 className="mb-2 font-medium">Items</h2>
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Item</th>
              <th className={thClass}>Requested</th>
              {reviewed ? <th className={thClass}>Approved</th> : null}
              {reviewed ? <th className={thClass}>Sent</th> : null}
              {reviewed ? <th className={thClass}>Received</th> : null}
              {reviewed ? <th className={thClass}>Still to send</th> : null}
              {isActive && storeSide ? <th className={thClass}>Close line</th> : null}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td className={tdClass}>{l.itemName}</td>
                <td className={tdClass}>
                  <Qty value={l.quantityRequested} line={l} />
                </td>
                {reviewed ? (
                  <td className={tdClass}>
                    {l.quantityApproved != null ? <Qty value={l.quantityApproved} line={l} /> : "-"}
                  </td>
                ) : null}
                {reviewed ? (
                  <td className={tdClass}>
                    <Qty value={l.quantityDispatched} line={l} />
                  </td>
                ) : null}
                {reviewed ? (
                  <td className={tdClass}>
                    <Qty value={l.quantityReceived} line={l} />
                  </td>
                ) : null}
                {reviewed ? (
                  <td className={tdClass}>
                    {l.closedAt ? (
                      <span title={l.closeReason ?? undefined}>
                        <Tag tone="bad">Closed</Tag>
                        {l.closeReason ? <span className="ml-2 text-xs text-zinc-500">{l.closeReason}</span> : null}
                      </span>
                    ) : l.quantityApproved === 0 ? (
                      "Declined"
                    ) : l.openBalance > 0 ? (
                      <Tag tone="warn">
                        {formatQuantity(l.openBalance)}
                        {l.inPieces ? (l.openBalance === 1 ? " piece" : " pieces") : ""}
                      </Tag>
                    ) : (
                      "-"
                    )}
                  </td>
                ) : null}
                {isActive && storeSide ? (
                  <td className={tdClass}>
                    {l.openBalance > 0 ? (
                      <ActionForm
                        action={closeLineAction}
                        submitLabel="Close"
                        compact
                        resetOnSuccess={false}
                        danger
                confirm={`Close ${l.itemName}? The ${formatQuantity(l.openBalance)}${l.inPieces ? " pieces" : ""} still to send will not be sent.`}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <input type="hidden" name="requestId" value={r.id} />
                        <input type="hidden" name="code" value={r.code} />
                        <input type="hidden" name="lineId" value={l.id} />
                        <input
                          name="reason"
                          required
                          minLength={3}
                          maxLength={500}
                          placeholder="Reason"
                          className={`${inputClass} w-40 py-1 text-sm`}
                          aria-label={`Reason for closing ${l.itemName}`}
                        />
                      </ActionForm>
                    ) : (
                      "-"
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      )}

      {isActive && storeSide && hasOpenBalance && !hasDraftTransfer ? (
        <section className={`${cardClass} flex flex-col gap-2`}>
          <p className="text-sm">There is stock still to send and no draft transfer open for this request.</p>
          <ActionForm action={anotherTransferAction} submitLabel="Start another transfer" resetOnSuccess={false}>
            <input type="hidden" name="requestId" value={r.id} />
            <input type="hidden" name="code" value={r.code} />
          </ActionForm>
        </section>
      ) : null}

      {reviewed && linked.length > 0 ? (
        <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <h2 className="mb-2 font-medium">Transfers for this request</h2>
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={thClass}>Transfer</th>
                <th className={thClass}>Status</th>
                <th className={thClass}>Started</th>
                <th className={thClass}>Dispatched</th>
              </tr>
            </thead>
            <tbody>
              {linked.map((t) => (
                <tr key={t.id}>
                  <td className={`${tdClass} font-mono`}>
                    {canDispatch ? (
                      <Link href={`/store/transfers/${t.code}`} className="underline">
                        {t.code}
                      </Link>
                    ) : (
                      t.code
                    )}
                  </td>
                  <td className={tdClass}>{TRANSFER_STATUS_LABEL[t.status] ?? t.status}</td>
                  <td className={tdClass}>{t.createdAt.toLocaleString("en-GB")}</td>
                  <td className={tdClass}>{t.dispatchedAt ? t.dispatchedAt.toLocaleString("en-GB") : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </div>
  );
}

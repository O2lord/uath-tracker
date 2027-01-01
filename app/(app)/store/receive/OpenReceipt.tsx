"use client";

import { useCallback, useRef, useState, type FormEvent } from "react";
import { ActionForm } from "@/components/forms/ActionForm";
import { useFormDialog } from "@/components/forms/FormDialog";
import { ScanSession } from "@/components/scanner/ScanSession";
import { ProgressDonut } from "@/components/ui/ProgressDonut";
import { inputClass } from "@/components/ui/styles";
import type { CountUnit } from "@/lib/pack-size";
import { describeLabelCounts, labelProgress, singular } from "@/lib/receive-labels";
import { formatQuantity } from "@/lib/units";
import { scannedToShow } from "@/offline/sync-core";
import { useSettledRefresh } from "@/offline/use-settled-refresh";
import { useSyncState } from "@/offline/use-sync-state";
import { CountUnitSelect } from "./CountUnitSelect";
import { ReceiveScanner } from "./ReceiveScanner";
import {
  closeReceiptAction,
  countQuantityAction,
  getReceiptViewAction,
  openReceiptAction,
  type ReceiptView,
} from "./actions";

/**
 * The "Scan transfer slip" pop-up on the Transfers page does the whole receiving job without leaving the page:
 * scan the slip, scan each bottle, count each bulk batch blind, then close the receipt.
 *
 * Leaving the pop-up any other way is safe. Every scan and count is saved as it happens and the
 * receipt stays open, so it carries on from /store/receive/<code> or by scanning the slip again.
 */
export function ReceiveFlow({ userId }: { userId: string }) {
  const [view, setView] = useState<ReceiptView | null>(null);

  if (!view) {
    return (
      <ScanSession
        compact
        label="Scan the barcode on the transfer slip"
        onScan={async (value) => {
          const result = await openReceiptAction(value);
          if (result.kind === "ok" && result.view) setView(result.view);
          return result;
        }}
      />
    );
  }
  return <Receiving view={view} onView={setView} userId={userId} />;
}

function Receiving({ view, onView, userId }: { view: ReceiptView; onView: (v: ReceiptView) => void; userId: string }) {
  const dialog = useFormDialog();
  const sync = useSyncState();
  const { transferId, code, serialExpected, serialScanned, packsOnSlip, packsReceived, quantityLines } = view;

  // Only the newest request may update the screen: an older answer that arrives late was read before the newer one.
  const requestId = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++requestId.current;
    try {
      const fresh = await getReceiptViewAction(transferId);
      if (fresh && mine === requestId.current) onView(fresh);
    } catch {
      // Offline: the numbers below already include scans waiting on this device.
    }
  }, [transferId, onView]);

  // Lines sent pack by pack are received by scanning each pack in, so only the others need a typed count.
  const typedLines = quantityLines.filter((l) => !l.byScan);
  const uncounted = typedLines.filter((l) => l.counted === null).length;
  // What has been typed and not saved yet, by batch. One Save button sends all of it.
  const [drafts, setDrafts] = useState<Record<string, CountDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const unsaved = typedLines.filter((l) => {
    const d = drafts[l.batchCode];
    return d !== undefined && d.value !== "" && (l.counted === null || d.value !== String(l.counted) || d.unit !== l.lineUnit);
  });

  async function saveCounts(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const failed: Record<string, string> = {};
    const saved: string[] = [];
    for (const line of unsaved) {
      const draft = drafts[line.batchCode];
      const data = new FormData();
      data.set("transferId", transferId);
      data.set("code", code);
      data.set("batch", line.batchCode);
      data.set("counted", draft.value);
      if (line.canSwitch) data.set("countedIn", draft.unit);
      try {
        const result = await countQuantityAction({}, data);
        if (result.error) failed[line.batchCode] = result.error;
        else saved.push(line.batchCode);
      } catch {
        failed[line.batchCode] = "Could not save the count. Check the connection and try again";
      }
    }
    await refresh();
    // A count that failed keeps what was typed, so it can be corrected and saved again.
    setDrafts((now) => Object.fromEntries(Object.entries(now).filter(([batch]) => !saved.includes(batch))));
    setErrors(failed);
    setSaving(false);
  }
  const waitingHere = sync.events.filter((e) => e.status === "PENDING" && e.transferId === transferId);
  // Confirmed + waiting on this device. The confirmed part never drops below what the sync loop has already had
  // confirmed, so a refresh that was read before the latest scans landed cannot flip the count back.
  const shownScanned = scannedToShow({
    expected: serialExpected,
    viewScanned: serialScanned,
    confirmedScanned: sync.progress[transferId]?.scanned,
    waiting: waitingHere.length,
  });
  // The receiver scans labels, not every bottle: a whole carton of 1,000 bottles is one scan.
  const progress = labelProgress(view.labels, Math.max(0, shownScanned - serialScanned));
  const missing = progress.left.cartons + progress.left.packs + progress.left.bottles;
  const anyWaiting = sync.summary.pending > 0;
  const canClose = sync.online && !anyWaiting && uncounted === 0 && unsaved.length === 0 && !saving;
  // Fresh numbers are fetched once scanning pauses and everything has been sent, not after every scan.
  const markChanged = useSettledRefresh({ refresh, settled: !sync.syncing && waitingHere.length === 0 });

  let status = "";
  if (!sync.online) status = "Offline. Keep scanning; closing needs a connection.";
  else if (anyWaiting && sync.syncing) status = `Syncing ${sync.summary.pending} scan(s)... Closing opens once they are saved.`;
  else if (anyWaiting) status = `${sync.summary.pending} scan(s) not sent yet. Closing opens once they are.`;
  else if (unsaved.length > 0) status = "Press Save to keep what you typed.";
  else if (uncounted > 0) status = `${uncounted} bulk batch(es) still need a count.`;
  else if (missing > 0) status = "Items not scanned will be reported missing.";

  return (
    <div className="flex flex-col gap-5">
      {progress.total > 0 ? (
        <section className="flex flex-col gap-3 rounded-xl border border-line bg-page p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
            <span className="text-zinc-500">Receiving</span>
            <span className="font-mono font-semibold">{code}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-baseline gap-2">
              <span className="text-5xl font-bold leading-none text-brand">{progress.done.toLocaleString("en-GB")}</span>
              <span className="text-base text-zinc-500">
                of {progress.total.toLocaleString("en-GB")} {progress.total === 1 ? singular(progress.noun) : progress.noun} scanned
              </span>
            </div>
            <ProgressDonut done={progress.done} total={progress.total} label={`${progress.noun} scanned`} />
          </div>
        </section>
      ) : (
        <p className="text-sm text-zinc-500">
          Receiving <span className="font-mono font-semibold text-ink">{code}</span>
        </p>
      )}

      {serialExpected > 0 || packsOnSlip ? (
        <ReceiveScanner
          compact
          transferId={transferId}
          code={code}
          userId={userId}
          label={
            serialExpected > 0 && packsOnSlip
              ? "Scan a bottle, pack, roll or carton label"
              : packsOnSlip
                ? "Scan the next pack or roll"
                : "Scan a carton, pack or bottle label"
          }
          onChanged={markChanged}
        />
      ) : null}

      {typedLines.length > 0 ? (
        <form id="bulk-counts" onSubmit={saveCounts} className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Bulk items: count what arrived</h2>
          <p className="text-xs text-zinc-500">
            Count the boxes first. Enter 0 if none of a batch arrived.
            {sync.online ? "" : " Saving a count needs a connection."}
          </p>
          {typedLines.map((line) => (
            <CountRow
              key={line.batchCode}
              batchCode={line.batchCode}
              itemName={line.itemName}
              counted={line.counted}
              inPieces={line.inPieces}
              canSwitch={line.canSwitch}
              lineUnit={line.lineUnit}
              partsOk={line.partsOk}
              draft={drafts[line.batchCode]}
              onDraft={(draft) => setDrafts((now) => ({ ...now, [line.batchCode]: draft }))}
              disabled={saving}
              error={errors[line.batchCode]}
            />
          ))}
        </form>
      ) : null}

      {missing > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-brand underline">Not scanned yet ({missing.toLocaleString("en-GB")})</summary>
          <ul className="mt-2 flex flex-col gap-1 rounded-xl border border-line bg-page p-4">
            {view.unscannedLabels.map((u) => (
              <li key={u.itemName} className="flex justify-between gap-3">
                <span>{u.itemName}</span>
                <span className="font-medium">{describeLabelCounts(u)}</span>
              </li>
            ))}
            {waitingHere.length > 0 ? (
              <li className="mt-1 text-zinc-500">The list updates once the scans saved on this device are sent.</li>
            ) : null}
          </ul>
        </details>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="min-w-0 flex-1 basis-48 text-sm text-zinc-500">
          {status || "Everything is scanned and counted."}
        </p>
        <div className="flex items-center gap-3">
          {typedLines.length > 0 ? (
            <button
              type="submit"
              form="bulk-counts"
              disabled={saving || !sync.online || unsaved.length === 0}
              className="rounded-lg border border-line bg-surface px-6 py-3 text-base font-medium text-ink hover:bg-brand-soft disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => dialog?.succeeded("")}
              className="rounded-lg border border-line bg-surface px-4 py-3 text-base font-medium text-ink hover:bg-brand-soft"
            >
              Save and exit
            </button>
          )}
          <ActionForm
            action={closeReceiptAction}
            submitLabel="Close receipt"
            resetOnSuccess={false}
            className="flex"
            disabled={!canClose}
            buttonClassName="rounded-lg bg-brand px-5 py-3 text-base font-semibold text-brand-ink hover:brightness-95 disabled:opacity-50"
            confirm="Close the receipt? Anything not scanned or counted short will be reported as a discrepancy. This cannot be undone."
          >
            <input type="hidden" name="transferId" value={transferId} />
            <input type="hidden" name="code" value={code} />
          </ActionForm>
        </div>
      </div>
    </div>
  );
}

interface CountDraft {
  value: string;
  unit: CountUnit;
}

/** One bulk batch: what was counted. The pop-up's Save button saves all the rows together. */
function CountRow({
  batchCode,
  itemName,
  counted,
  inPieces,
  canSwitch,
  lineUnit,
  partsOk,
  draft,
  onDraft,
  disabled,
  error,
}: {
  batchCode: string;
  itemName: string;
  counted: number | null;
  /** This line was sent as loose pieces, so the count is a number of pieces, not packs. */
  inPieces: boolean;
  /** The receiver can count this batch in packs or pieces. */
  canSwitch: boolean;
  /** The unit the line was sent in: the default choice, and the unit the saved count is shown in. */
  lineUnit: CountUnit;
  /** The count can be a part (0.5 litre): an item counted in a measured unit. */
  partsOk?: boolean;
  draft: CountDraft | undefined;
  onDraft: (draft: CountDraft) => void;
  disabled: boolean;
  error?: string;
}) {
  const value = draft?.value ?? (counted === null ? "" : String(counted));
  const countedIn = draft?.unit ?? lineUnit;

  // The saved count is held in the unit the line was sent in, so that is the word shown beside it.
  const savedWord = canSwitch ? lineUnit : inPieces ? "pieces" : null;
  const savedUnit = savedWord === null ? "" : savedWord === "pieces" ? (counted === 1 ? " piece" : " pieces") : counted === 1 ? " pack" : " packs";

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-page p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span>{itemName}</span>
        {counted !== null ? (
          <span className="font-medium text-ok">
            Counted: {formatQuantity(counted)}
            {savedUnit}
          </span>
        ) : null}
      </div>
      {canSwitch ? (
        <p className="text-xs text-zinc-500">Choose Packs or Pieces to match how you counted.</p>
      ) : inPieces ? (
        <p className="text-xs text-zinc-500">Sent as loose pieces: count the pieces, not the packs.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="number"
          min={0}
          step={partsOk ? "any" : 1}
          disabled={disabled}
          inputMode={partsOk ? "decimal" : "numeric"}
          value={value}
          onChange={(e) => onDraft({ value: e.target.value, unit: countedIn })}
          aria-label={`Counted ${canSwitch ? countedIn === "pieces" ? "pieces" : "packs" : inPieces ? "pieces" : "quantity"} for ${batchCode}`}
          className={`${inputClass} w-32`}
        />
        {canSwitch ? (
          <CountUnitSelect batchCode={batchCode} defaultValue={lineUnit} value={countedIn} onChange={(unit) => onDraft({ value, unit })} />
        ) : inPieces ? (
          <span className="text-sm text-muted">pieces</span>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

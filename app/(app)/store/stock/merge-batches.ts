// Kept apart from BulkStock.tsx, which runs in the browser: the server page calls this while building the list.
import { roundQuantity } from "@/lib/units";
import type { BulkBatch, BulkRow, StockEntry } from "./BulkStock";

/** One bulk item's batches as a single line: quantities added up, the soonest expiry of what is still there. */
export function mergeBatches(batches: BulkBatch[]): StockEntry {
  // A used-up batch still has a line for what went out, but its expiry no longer matters.
  const held = batches.filter((b) => b.row.onHand > 0 || b.row.loose > 0);
  const live = held.length > 0 ? held : batches;
  const sum = (pick: (r: BulkRow) => number) => roundQuantity(batches.reduce((total, b) => total + pick(b.row), 0));
  return {
    kind: "bulk",
    batches,
    row: {
      ...batches[0].row,
      onHand: sum((r) => r.onHand),
      loose: sum((r) => r.loose),
      issuedOut: sum((r) => r.issuedOut),
      issuedPieces: sum((r) => r.issuedPieces),
      usedOut: sum((r) => r.usedOut),
      usedPieces: sum((r) => r.usedPieces),
      expiryDate: live.flatMap((b) => (b.row.expiryDate ? [b.row.expiryDate] : [])).sort()[0] ?? null,
    },
    flags: {
      ...batches[0].flags,
      expired: live.some((b) => b.flags.expired),
      expiring: live.some((b) => b.flags.expiring),
    },
  };
}

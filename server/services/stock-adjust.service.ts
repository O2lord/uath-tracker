import "server-only";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { appendEvents, type DbOrTx } from "../audit/events";
import { db } from "../db/client";
import { batches, itemTypes } from "../db/schema";
import { NotFoundError, ValidationError } from "../domain/errors";
import { resolveWorkLocation } from "../domain/issue-rules";
import type { Actor } from "../domain/types";
import { isPackUnit } from "../../lib/pack-size";
import { acceptsDecimals, quantityProblem, roundQuantity } from "../../lib/units";
import { trimOpenBottles } from "./bottle.service";

export interface AdjustStockInput {
  batchId: string;
  locationId?: string;
  /** Signed change in the item's own unit (sealed packs, pieces, mL). 0 for no change. */
  change: number;
  /** Signed change in loose pieces. 0 for no change. */
  piecesChange: number;
  reason: string;
}

/**
 * Adds to or removes from one bulk batch at a location, with a reason, as ADJUSTED events in the ledger.
 * Stock can never go below zero, nor below what draft transfers already hold. Callers check count_stock.
 */
export async function adjustStock(input: AdjustStockInput, actor: Actor, conn: DbOrTx = db()) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new ValidationError("Give a reason (3 to 500 characters)");
  if (!Number.isFinite(input.change) || !Number.isFinite(input.piecesChange)) {
    throw new ValidationError("Enter a number");
  }
  const change = roundQuantity(input.change);
  const piecesChange = roundQuantity(input.piecesChange);
  if (change === 0 && piecesChange === 0) throw new ValidationError("Enter a quantity to add or remove");
  const locationId = resolveWorkLocation(actor, input.locationId);

  return conn.transaction(async (tx) => {
    // Locked so a count, issue or transfer cannot change the balance while it is being checked.
    const [batch] = await tx.select({ id: batches.id, itemTypeId: batches.itemTypeId }).from(batches).where(eq(batches.id, input.batchId)).for("update");
    if (!batch) throw new NotFoundError("Batch");
    const [item] = await tx
      .select({ trackingMode: itemTypes.trackingMode, unit: itemTypes.unitOfMeasure, packSize: itemTypes.packSize, testsPerUnit: itemTypes.testsPerUnit })
      .from(itemTypes)
      .where(eq(itemTypes.id, batch.itemTypeId));
    if (!item || item.trackingMode !== "QUANTITY") throw new ValidationError("Serialized items are tracked by scanning, not adjusted");
    // Only tests can be part pieces.
    if (item.testsPerUnit === null && !Number.isInteger(piecesChange)) throw new ValidationError("Loose pieces are whole numbers");

    const [now] = await tx.execute<{ on_hand: number; loose: number; held: number; held_pieces: number }>(sql`
      select
        coalesce((select on_hand from consumables.v_quantity_balance where location_id = ${locationId} and batch_id = ${batch.id}), 0)::double precision as on_hand,
        coalesce((select loose from consumables.v_loose_pieces where location_id = ${locationId} and batch_id = ${batch.id}), 0)::float8 as loose,
        coalesce(sum(case when ti.in_pieces then 0 else ti.quantity_dispatched end), 0)::double precision as held,
        coalesce(sum(case when ti.in_pieces then ti.quantity_dispatched else 0 end), 0)::float8 as held_pieces
      from consumables.transfer_items ti
      join consumables.transfers t on t.id = ti.transfer_id
      where t.status = 'DRAFT' and t.from_location_id = ${locationId} and ti.batch_id = ${batch.id}
    `);

    if (change !== 0) {
      const problem = quantityProblem(Math.abs(change), acceptsDecimals(item.unit), { allowZero: false });
      if (problem) throw new ValidationError(problem);
      if (change < 0 && roundQuantity(now.on_hand + change) < now.held) {
        throw new ValidationError(`Only ${roundQuantity(Math.max(now.on_hand - now.held, 0))} can be removed (the rest is on hand for draft transfers or not there)`);
      }
    }
    if (piecesChange !== 0) {
      if (!(isPackUnit(item.unit) && item.packSize > 1) && now.loose === 0) {
        throw new ValidationError("This item has no loose pieces");
      }
      if (piecesChange < 0 && now.loose + piecesChange < now.held_pieces) {
        throw new ValidationError(`Only ${Math.max(now.loose - now.held_pieces, 0)} loose pieces can be removed`);
      }
    }

    const occurredAt = new Date();
    const base = {
      unitId: null,
      batchId: batch.id,
      type: "ADJUSTED" as const,
      locationId,
      userId: actor.userId,
      reasonCode: "OTHER",
      note: reason,
      occurredAt,
    };
    const rows: Parameters<typeof appendEvents>[1] = [];
    if (change !== 0) rows.push({ ...base, id: randomUUID(), quantity: change, payload: { source: "STOCK_ADJUSTMENT" } });
    if (piecesChange !== 0) {
      rows.push({
        ...base,
        id: randomUUID(),
        quantity: 0,
        pieces: Math.abs(piecesChange),
        payload: { source: "STOCK_ADJUSTMENT", unit: "PIECES", piecesDirection: piecesChange < 0 ? "REMOVE" : "ADD" },
      });
    }
    await appendEvents(tx, rows);
    await trimOpenBottles(tx, batch.id, locationId);
  });
}

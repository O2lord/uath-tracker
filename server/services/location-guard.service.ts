import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "../audit/events";
import { requirePermission, type Session } from "../auth/session";
import type { Permission } from "../auth/permissions";
import { db } from "../db/client";
import { batches, cartons, deliveries, events, packs, transfers, units } from "../db/schema";
import { normalizeCode } from "../../lib/serial";
import { PermissionDeniedError } from "../domain/errors";
import { mayUseLocation } from "../domain/location-access";

/** A thing with a printed label, by its code. */
export type LabelCode = { delivery: string } | { batch: string } | { carton: string } | { pack: string } | { serial: string };

/**
 * Whether the person may see or print this: a delivery at the store that received it, a batch at any location it has been
 * at, and a carton, pack or bottle where it is now. An unknown code is allowed through so the caller says "not found".
 */
export async function maySeeLabel(session: Session, target: LabelCode, conn: DbOrTx = db()): Promise<boolean> {
  let rows: { at: string | null }[];
  if ("delivery" in target) {
    rows = await conn.select({ at: deliveries.locationId }).from(deliveries).where(eq(deliveries.code, normalizeCode(target.delivery)));
  } else if ("batch" in target) {
    rows = await conn
      .selectDistinct({ at: events.locationId })
      .from(events)
      .innerJoin(batches, eq(batches.id, events.batchId))
      .where(eq(batches.code, normalizeCode(target.batch)));
  } else {
    // A "serial" may also be a carton or pack code, so all three are looked up.
    const codes = [normalizeCode("carton" in target ? target.carton : "pack" in target ? target.pack : target.serial)];
    const found = await Promise.all([
      conn.select({ at: cartons.locationId }).from(cartons).where(inArray(cartons.code, codes)),
      conn.select({ at: packs.locationId }).from(packs).where(and(inArray(packs.code, codes))),
      conn.select({ at: units.currentLocationId }).from(units).where(inArray(units.serial, codes)),
    ]);
    rows = found.flat();
  }
  return rows.length === 0 || rows.some((r) => mayUseLocation(session, r.at));
}

/** The permission, and the transfer's sending store being one of the person's own. For every action that changes what is sent. */
export async function requireSender(transferId: string, permission: Permission, conn: DbOrTx = db()) {
  const session = await requirePermission(permission);
  const [transfer] = await conn
    .select({ from: transfers.fromLocationId })
    .from(transfers)
    .where(eq(transfers.id, transferId));
  if (!transfer || !mayUseLocation(session, transfer.from)) {
    throw new PermissionDeniedError("This transfer is from a store you are not assigned to");
  }
  return session;
}

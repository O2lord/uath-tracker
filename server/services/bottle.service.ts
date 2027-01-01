import "server-only";
import { and, asc, eq, gt, gte, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { DbOrTx, Tx } from "../audit/events";
import { db } from "../db/client";
import { batches, itemTypes, packs } from "../db/schema";
import { quantityOnHand } from "../db/queries/quantity";
import { NotFoundError, ValidationError } from "../domain/errors";
import { resolveWorkLocation } from "../domain/issue-rules";
import type { Actor } from "../domain/types";
import { acceptsDecimals, quantityProblem, roundQuantity } from "../../lib/units";
import { createPacksForBatch } from "./pack.service";
import { parsePackCode } from "../../lib/serial";
import type { ContainerQueue } from "./issue.service";

// Using a reagent measured in mL, litres and so on whose bottles carry their own labels. The ledger still holds the
// amount; each label only remembers what is left in its bottle.

export interface BottleTaken {
  batchId: string;
  code: string;
  quantity: number;
  /** The PK code of the bottle it came out of. */
  packCode: string;
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

/**
 * True for a bottle that has been sent and never scanned in or reported found: still on its way, or missing or written
 * off after the receipt closed. It keeps the sender's location, so every "what is on this shelf" question has to leave
 * it out. A draft has not left the shelf.
 */
export const inTransit = (packId: SQL) => sql`exists (
  select 1 from consumables.transfer_item_packs tip
  join consumables.transfer_items ti on ti.id = tip.transfer_item_id
  join consumables.transfers t on t.id = ti.transfer_id
  where tip.pack_id = ${packId} and tip.received_at is null and t.status not in ('DRAFT', 'CANCELLED')
)`;

/**
 * How much of each measured reagent batch on a shelf has no bottle label yet: what the ledger holds, less what the
 * labels there claim, less amounts already typed on a draft transfer. Batches of other items are left out.
 */
export async function unlabelledAmounts(locationId: string, conn: DbOrTx = db(), batchId?: string): Promise<Map<string, number>> {
  const rows = await conn.execute<{ batch_id: string; unit: string; unlabelled: number }>(sql`
    select q.batch_id, it.unit_of_measure as unit,
      (q.on_hand
        - coalesce((
            select sum(p.amount_remaining) from consumables.packs p
            where p.batch_id = q.batch_id and p.location_id = q.location_id and p.amount_per_label is not null
              and not ${inTransit(sql`p.id`)}
          ), 0)
        - coalesce((
            select sum(ti.quantity_dispatched - coalesce((
              select sum(lp.amount_per_label)
              from consumables.transfer_item_packs tip
              join consumables.packs lp on lp.id = tip.pack_id
              where tip.transfer_item_id = ti.id
            ), 0))
            from consumables.transfer_items ti
            join consumables.transfers t on t.id = ti.transfer_id
            where t.status = 'DRAFT' and t.from_location_id = q.location_id and ti.batch_id = q.batch_id
          ), 0)
      )::double precision as unlabelled
    from consumables.v_quantity_balance q
    join consumables.item_types it on it.id = q.item_type_id
    where q.location_id = ${locationId}
      and it.tracking_mode = 'QUANTITY' and it.pack_size > 1 and it.tests_per_unit is null
      ${batchId ? sql`and q.batch_id = ${batchId}` : sql``}
  `);
  return new Map(
    rows.filter((r) => acceptsDecimals(r.unit)).map((r) => [r.batch_id, Math.max(roundQuantity(r.unlabelled), 0)] as const),
  );
}

/** For each item with bottle labels at a location: how much is in opened bottles, and how many are still sealed. */
export async function bottleStates(locationId: string, conn: DbOrTx = db()): Promise<Map<string, { open: number; sealed: number }>> {
  const rows = await conn.execute<{ item_type_id: string; open: number; sealed: number }>(sql`
    select p.item_type_id,
      coalesce(sum(p.amount_remaining) filter (where p.opened_at is not null or p.amount_remaining < p.amount_per_label), 0)::double precision as open,
      (count(*) filter (where p.opened_at is null and p.amount_remaining = p.amount_per_label))::int as sealed
    from consumables.packs p
    join consumables.batches b on b.id = p.batch_id
    join consumables.v_quantity_balance q on q.batch_id = p.batch_id and q.location_id = p.location_id and q.on_hand > 0
    where p.location_id = ${locationId}
      and p.amount_per_label is not null and p.amount_remaining > 0
      and not ${inTransit(sql`p.id`)}
      and (b.expiry_date is null or b.expiry_date >= ${todayUtc()}::date)
    group by p.item_type_id
  `);
  return new Map(rows.map((r) => [r.item_type_id, { open: roundQuantity(r.open), sealed: r.sealed }] as const));
}

/**
 * Gives labels to bottles that were on the shelf before bottle labels existed. `sealed` bottles start full; each
 * number in `opened` is what is left in one opened bottle, so those are used first. No stock moves: the labels only
 * describe stock the ledger already holds, so together they can never come to more than what has no label yet.
 * Returns the new PK codes. Callers check count_stock.
 */
export async function labelShelfBottles(
  input: { batchId: string; locationId?: string; sealed: number; opened: number[] },
  actor: Actor,
  conn: DbOrTx = db(),
): Promise<string[]> {
  const { sealed, opened } = input;
  if (!Number.isInteger(sealed) || sealed < 0) throw new ValidationError("Sealed bottles must be a whole number");
  if (sealed + opened.length === 0) throw new ValidationError("Enter at least one bottle");
  if (sealed + opened.length > 500) throw new ValidationError("Label at most 500 bottles at a time");
  const locationId = resolveWorkLocation(actor, input.locationId);

  return conn.transaction(async (tx) => {
    // Batch first, the same lock order as transfers and bottle draws.
    const [batch] = await tx.select({ id: batches.id, itemTypeId: batches.itemTypeId }).from(batches).where(eq(batches.id, input.batchId)).for("update");
    if (!batch) throw new NotFoundError("Batch");
    const [item] = await tx.select().from(itemTypes).where(eq(itemTypes.id, batch.itemTypeId));
    const unlabelled = (await unlabelledAmounts(locationId, tx, batch.id)).get(batch.id);
    if (!item || unlabelled === undefined) throw new ValidationError("This batch does not take bottle labels here");

    const size = item.packSize;
    const unit = item.unitOfMeasure;
    for (const left of opened) {
      const problem = quantityProblem(left, true);
      if (problem) throw new ValidationError(problem);
      if (left >= size) throw new ValidationError(`An opened bottle holds less than ${size} ${unit}. Count a full one as sealed`);
    }
    const total = roundQuantity(sealed * size + opened.reduce((sum, n) => sum + n, 0));
    if (total > unlabelled) {
      throw new ValidationError(`Those bottles come to ${total} ${unit}, but only ${unlabelled} ${unit} here has no label`);
    }

    const made = await createPacksForBatch(tx, {
      batchId: batch.id,
      itemTypeId: item.id,
      locationId,
      count: sealed + opened.length,
      piecesPerPack: 1,
      amountPerLabel: size,
    });
    // Labels print in code order, so hand the amounts out in that order too: sealed first, then opened as typed.
    const inPrintOrder = [...made].sort((a, b) => (a.code < b.code ? -1 : 1));
    for (const [i, left] of opened.entries()) {
      await tx.update(packs).set({ amountRemaining: roundQuantity(left) }).where(eq(packs.id, inPrintOrder[sealed + i].id));
    }
    return inPrintOrder.map((p) => p.code);
  });
}

/**
 * Keeps the labels of a batch from claiming more than its shelf holds, after stock left without a bottle being scanned
 * (a count, an adjustment, an issue). Call it after those events are written. The difference comes off opened bottles,
 * the longest open first. A sealed bottle is never changed: nothing says which one is missing. Bottles sent and not
 * received are not on this shelf, so they are left out.
 */
export async function trimOpenBottles(tx: Tx, batchId: string, locationId: string): Promise<void> {
  const here = await tx
    .select()
    .from(packs)
    .where(
      and(
        eq(packs.batchId, batchId),
        eq(packs.locationId, locationId),
        gt(packs.amountRemaining, 0),
        sql`not ${inTransit(sql`${packs.id}`)}`,
      ),
    )
    .orderBy(asc(packs.updatedAt), asc(packs.code))
    .for("update");
  if (here.length === 0) return;
  const claimed = here.reduce((sum, b) => sum + (b.amountRemaining ?? 0), 0);
  let excess = roundQuantity(claimed - Math.max(await quantityOnHand(tx, batchId, locationId), 0));
  for (const bottle of here) {
    if (excess <= 0) break;
    const remaining = bottle.amountRemaining ?? 0;
    if (remaining >= (bottle.amountPerLabel ?? 0)) continue;
    const take = Math.min(remaining, excess);
    await tx.update(packs).set({ amountRemaining: roundQuantity(remaining - take) }).where(eq(packs.id, bottle.id));
    excess = roundQuantity(excess - take);
  }
}

/**
 * What a scanned bottle label is, for a form that picks the item from the scan. Read-only. `sealed` is true for a full,
 * unopened measured bottle: only those are sent with the entry to be opened, since opened ones are used anyway.
 */
export async function bottleByLabel(
  input: string,
  locationId: string,
  conn: DbOrTx = db(),
): Promise<{ code: string; itemTypeId: string; sealed: boolean }> {
  const code = parsePackCode(input);
  if (!code) throw new ValidationError(`${input} is not a bottle label. Scan the PK label on the bottle`);
  const [bottle] = await conn.select().from(packs).where(eq(packs.code, code));
  if (!bottle || bottle.locationId !== locationId) throw new ValidationError(`${code} is not a bottle on the shelf here`);
  const sealed = bottle.amountPerLabel !== null && bottle.openedAt === null && bottle.amountRemaining === bottle.amountPerLabel;
  return { code, itemTypeId: bottle.itemTypeId, sealed };
}

/** Groups scanned bottle labels into one queue per item. A label of any other item is refused. */
export async function queuesByItem(tx: Tx, inputs: readonly string[], itemTypeIds: ReadonlySet<string>): Promise<Map<string, ContainerQueue>> {
  const queues = new Map<string, ContainerQueue>();
  for (const input of inputs) {
    const code = parsePackCode(input);
    if (!code) throw new ValidationError(`${input} is not a bottle label. Scan the PK label on the bottle`);
    const [bottle] = await tx.select({ itemTypeId: packs.itemTypeId }).from(packs).where(eq(packs.code, code));
    if (!bottle || !itemTypeIds.has(bottle.itemTypeId)) throw new ValidationError(`${code} is not a bottle of anything being used here`);
    const queue = queues.get(bottle.itemTypeId) ?? { codes: [], next: 0 };
    if (queue.codes.includes(code)) throw new ValidationError(`${code} was scanned twice`);
    queue.codes.push(code);
    queues.set(bottle.itemTypeId, queue);
  }
  return queues;
}

/** A scanned label that nothing needed was a mistake, so the whole entry is refused. */
export function refuseUnusedLabels(queues: ReadonlyMap<string, ContainerQueue>): void {
  const unused = [...queues.values()].flatMap((q) => q.codes.slice(q.next));
  if (unused.length > 0) {
    throw new ValidationError(`Not needed: ${unused.join(", ")}. What is used fits in what is already open, so remove the extra label`);
  }
}

/** Puts an amount back into the bottle it came out of, when what used it is voided. Never above what the bottle held. */
export async function returnToBottle(tx: Tx, packCode: string, amount: number): Promise<void> {
  const [bottle] = await tx.select().from(packs).where(eq(packs.code, packCode)).for("update");
  if (!bottle || bottle.amountPerLabel === null) return;
  const amountRemaining = Math.min(roundQuantity((bottle.amountRemaining ?? 0) + amount), bottle.amountPerLabel);
  await tx.update(packs).set({ amountRemaining }).where(eq(packs.id, bottle.id));
}

/**
 * Takes `amount` of an item out of labelled bottles at a location. What is left in opened bottles goes first; after
 * that each scanned label opens a new bottle. `taken` can add up to less than `amount`: `left` is the rest, and
 * `needsScan` says whether it is because a sealed labelled bottle still has to be scanned. When `needsScan` is false
 * the rest is stock with no bottle labels (received before they existed), which the caller takes the usual way.
 */
export async function drawFromBottles(
  tx: Tx,
  args: { itemTypeId: string; itemName: string; locationId: string; amount: number; queue: ContainerQueue },
): Promise<{ taken: BottleTaken[]; left: number; needsScan: boolean }> {
  const { itemTypeId, itemName, locationId, queue } = args;
  let left = roundQuantity(args.amount);
  const taken: BottleTaken[] = [];
  // What is left of each batch on the shelf: the events for these draws are only written after this returns.
  const shelf = new Map<string, number>();
  const onShelf = async (batchId: string) => {
    if (!shelf.has(batchId)) shelf.set(batchId, Math.max(await quantityOnHand(tx, batchId, locationId), 0));
    return shelf.get(batchId) as number;
  };

  const draw = async (bottle: { id: string; code: string; amountRemaining: number | null }, batch: { id: string; code: string }) => {
    const remaining = bottle.amountRemaining ?? 0;
    const take = roundQuantity(Math.min(remaining, left, await onShelf(batch.id)));
    if (take <= 0) return 0;
    await tx.update(packs).set({ amountRemaining: roundQuantity(remaining - take) }).where(eq(packs.id, bottle.id));
    shelf.set(batch.id, roundQuantity((await onShelf(batch.id)) - take));
    taken.push({ batchId: batch.id, code: batch.code, quantity: take, packCode: bottle.code });
    left = roundQuantity(left - take);
    return take;
  };

  // Batch rows are locked before bottle rows, the order a transfer uses, so the two cannot deadlock.
  const candidates = await tx
    .select({ id: batches.id, code: batches.code })
    .from(batches)
    .where(and(eq(batches.itemTypeId, itemTypeId), or(isNull(batches.expiryDate), gte(batches.expiryDate, todayUtc()))))
    .orderBy(asc(batches.expiryDate), asc(batches.createdAt), asc(batches.id));
  for (const batch of candidates) {
    if (left <= 0) break;
    await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, batch.id)).for("update");
    const open = await tx
      .select()
      .from(packs)
      .where(
        and(
          eq(packs.batchId, batch.id),
          eq(packs.locationId, locationId),
          gt(packs.amountRemaining, 0),
          // Part used, or opened ahead with nothing taken yet.
          or(lt(packs.amountRemaining, packs.amountPerLabel), isNotNull(packs.openedAt)),
          sql`not ${inTransit(sql`${packs.id}`)}`,
        ),
      )
      .orderBy(asc(packs.updatedAt), asc(packs.code))
      .for("update");
    for (const bottle of open) {
      if (left <= 0) break;
      await draw(bottle, batch);
    }
  }

  while (left > 0 && queue.next < queue.codes.length) {
    const packCode = queue.codes[queue.next];
    const [found] = await tx.select({ batchId: packs.batchId }).from(packs).where(eq(packs.code, packCode));
    if (!found) throw new NotFoundError("Bottle");
    const [batch] = await tx
      .select({ id: batches.id, code: batches.code, expiryDate: batches.expiryDate })
      .from(batches)
      .where(eq(batches.id, found.batchId))
      .for("update");
    const [bottle] = await tx.select().from(packs).where(eq(packs.code, packCode)).for("update");
    if (!batch || !bottle) throw new NotFoundError("Bottle");
    if (bottle.itemTypeId !== itemTypeId || bottle.amountPerLabel === null) {
      throw new ValidationError(`${packCode} is not a bottle of ${itemName}`);
    }
    if (bottle.locationId !== locationId) throw new ValidationError(`${packCode} has not been received at this location`);
    const [sent] = await tx.execute<{ sent: boolean }>(sql`select ${inTransit(sql`${bottle.id}::uuid`)} as sent`);
    if (sent?.sent) throw new ValidationError(`${packCode} was sent to another location and has not been scanned in there`);
    if (bottle.amountRemaining !== bottle.amountPerLabel || bottle.openedAt) {
      throw new ValidationError(
        bottle.amountRemaining === 0 ? `${packCode} is already finished` : `${packCode} is already open, so it is not a new bottle`,
      );
    }
    if (batch.expiryDate && batch.expiryDate < todayUtc()) {
      throw new ValidationError(`${packCode} is from batch ${batch.code}, which has expired`);
    }
    if ((await draw(bottle, batch)) === 0) {
      throw new ValidationError(`No ${itemName} from batch ${batch.code} is in stock here, so ${packCode} cannot be opened`);
    }
    queue.next += 1;
  }

  if (left <= 0) return { taken, left: 0, needsScan: false };
  const [sealed] = await tx.execute<{ found: number }>(sql`
    select 1 as found
    from consumables.packs p
    join consumables.batches b on b.id = p.batch_id
    join consumables.v_quantity_balance q on q.batch_id = p.batch_id and q.location_id = p.location_id
    where p.item_type_id = ${itemTypeId}
      and p.location_id = ${locationId}
      and p.amount_remaining = p.amount_per_label
      and p.opened_at is null
      and not ${inTransit(sql`p.id`)}
      and q.on_hand > 0
      and (b.expiry_date is null or b.expiry_date >= ${todayUtc()}::date)
    limit 1
  `);
  return { taken, left, needsScan: Boolean(sealed) };
}

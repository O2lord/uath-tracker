import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Tx } from "../../server/audit/events";
import { db, sql as pg } from "../../server/db/client";
import { itemTypes, locations, testCatalog, users, worksheetResults } from "../../server/db/schema";
import { listOwedReagents, openContainer, returnReagents, setTestReagents, settleOwedReagents, useReagents } from "../../server/services/reagent.service";
import { stockIn } from "../../server/services/stock-in.service";

// Saving a result takes its reagents off the shelf and voiding puts them back. Talks to the dev database but ALWAYS
// rolls back. Skipped when DATABASE_URL is not set.
const hasDb = Boolean(process.env.DATABASE_URL);

class Rollback extends Error {}

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  try {
    await db().transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

/** A test using 1.5 mL of a reagent, with 2 mL of it on the shelf. */
async function fixture(tx: Tx) {
  const tag = randomUUID().slice(0, 8);
  const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, staffId: `adm-${tag}`, name: "Test Admin", role: "ADMIN", homeLocationId: store.id });
  const [reagent] = await tx
    .insert(itemTypes)
    .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL" })
    .returning();
  const [test] = await tx.insert(testCatalog).values({ code: `T-${tag}`, name: "Test glucose" }).returning();
  await stockIn({ itemTypeId: reagent.id, locationId: store.id, quantity: 2 }, userId, tx);
  await setTestReagents(test.id, [{ itemTypeId: reagent.id, quantity: 1.5 }], tx);

  const use = (resultId: string) =>
    useReagents(tx, { testCodes: [test.code], locationId: store.id, resultId, userId, day: "2000-01-01" });
  const onHand = async () => {
    const [row] = await tx.execute<{ on_hand: string }>(sql`
      select sum(q.on_hand) as on_hand from consumables.v_quantity_balance q
      join consumables.batches b on b.id = q.batch_id
      where b.item_type_id = ${reagent.id} and q.location_id = ${store.id}
    `);
    return Number(row.on_hand);
  };
  // A shortfall points at the result it was used for, so each use needs a saved one.
  const result = async () => {
    const [row] = await tx
      .insert(worksheetResults)
      .values({ worksheetCode: `W-${tag}`, locationId: store.id, day: "2000-01-01", invoiceNumber: `IN-${tag}`, resultValues: {}, enteredBy: userId })
      .returning();
    return row.id;
  };
  return { userId, result, use, onHand };
}

afterAll(async () => {
  if (hasDb) await pg().end();
});

describe.skipIf(!hasDb)("reagents used per test", () => {
  it("takes stock off per result, reports a shortfall, and puts it back on void", async () => {
    await inRollback(async (tx) => {
      const { userId, result, use, onHand } = await fixture(tx);
      const first = await result();

      expect(await use(first)).toEqual([]);
      expect(await onHand()).toBe(0.5);

      const short = await use(await result());
      expect(short).toHaveLength(1);
      expect(short[0]).toContain("Test acid");
      expect(await onHand()).toBe(0);

      await returnReagents(tx, { resultId: first, userId, day: "2000-01-01" });
      expect(await onHand()).toBe(1.5);
    });
  });

  // 100 tests in a bottle and a catalog test that uses half of one. Needs 20261231000900_fractional_pieces.sql.
  it("takes half a test from a bottle counted in tests, and gives it back on void", async () => {
    await inRollback(async (tx) => {
      const { userId, result } = await fixture(tx);
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `S2-${tag}`, name: "Test Store 2", type: "STORE" }).returning();
      const [reagent] = await tx
        .insert(itemTypes)
        .values({ code: `HALF-${tag}`, name: "Test half", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "Bottle", packSize: 100, testsPerUnit: 100, benchSupply: true })
        .returning();
      const [test] = await tx.insert(testCatalog).values({ code: `TH-${tag}`, name: "Half test" }).returning();
      await stockIn({ itemTypeId: reagent.id, locationId: store.id, quantity: 1 }, userId, tx);
      await setTestReagents(test.id, [{ itemTypeId: reagent.id, quantity: 0.5 }], tx);
      const [pack] = await tx.execute<{ code: string }>(sql`select code from consumables.packs where item_type_id = ${reagent.id}`);
      const loose = async () => {
        const [row] = await tx.execute<{ loose: number | null }>(sql`
          select sum(l.loose) as loose from consumables.v_loose_pieces l
          join consumables.batches b on b.id = l.batch_id
          where b.item_type_id = ${reagent.id} and l.location_id = ${store.id}
        `);
        return Number(row?.loose ?? 0);
      };

      // No bottle is open yet, so the half test waits until the label is scanned.
      const first = await result();
      await useReagents(tx, { testCodes: [test.code], locationId: store.id, resultId: first, userId, day: "2000-01-01" });
      const [owed] = await listOwedReagents(store.id, "2000-01-01", tx);
      await settleOwedReagents({ ids: [owed.id], locationId: store.id, how: "DEDUCT", userId, day: "2000-01-01", containerCodes: [pack.code] }, tx);
      expect(await loose()).toBe(99.5);

      const second = await result();
      await useReagents(tx, { testCodes: [test.code], locationId: store.id, resultId: second, userId, day: "2000-01-01" });
      expect(await loose()).toBe(99);

      await returnReagents(tx, { resultId: second, userId, day: "2000-01-01" });
      expect(await loose()).toBe(99.5);
      const [after] = await tx.execute<{ left: string }>(sql`select pieces_remaining as left from consumables.packs where code = ${pack.code}`);
      expect(Number(after.left)).toBe(99.5);
    });
  });

  // Needs 20261231001000_pack_opened_at.sql.
  it("opens a bottle by its label, then takes a saved result from it", async () => {
    await inRollback(async (tx) => {
      const { userId, result } = await fixture(tx);
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `S3-${tag}`, name: "Test Store 3", type: "STORE" }).returning();
      const [reagent] = await tx
        .insert(itemTypes)
        .values({ code: `OPEN-${tag}`, name: "Test open", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "Bottle", packSize: 100, testsPerUnit: 100, benchSupply: true })
        .returning();
      const [test] = await tx.insert(testCatalog).values({ code: `TO-${tag}`, name: "Open test" }).returning();
      await stockIn({ itemTypeId: reagent.id, locationId: store.id, quantity: 1 }, userId, tx);
      await setTestReagents(test.id, [{ itemTypeId: reagent.id, quantity: 0.5 }], tx);
      const [pack] = await tx.execute<{ code: string }>(sql`select code from consumables.packs where item_type_id = ${reagent.id}`);
      const open = () => openContainer({ code: pack.code, locationId: store.id, userId, day: "2000-01-01" }, tx);

      expect((await open()).loose).toBe(100);
      await expect(open()).rejects.toThrow("already open");
      const id = await result();
      expect(await useReagents(tx, { testCodes: [test.code], locationId: store.id, resultId: id, userId, day: "2000-01-01" })).toEqual([]);
      const [after] = await tx.execute<{ left: string }>(sql`select pieces_remaining as left from consumables.packs where code = ${pack.code}`);
      expect(Number(after.left)).toBe(99.5);
    });
  });
});

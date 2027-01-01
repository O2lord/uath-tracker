import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { generatePackCode } from "../../lib/serial";
import type { Tx } from "../../server/audit/events";
import { db, sql as pg } from "../../server/db/client";
import { quantityOnHand } from "../../server/db/queries/quantity";
import { itemTypes, locations, packs, reagentShortfalls, testCatalog, testReagents, transferItems, users, worksheetResults } from "../../server/db/schema";
import { resolveDiscrepancy } from "../../server/services/discrepancy.service";
import { returnReagents, settleOwedReagents, useReagents } from "../../server/services/reagent.service";
import type { Actor } from "../../server/domain/types";
import { closeReceipt, openReceipt, receivePack } from "../../server/services/receive.service";
import { recordLabUsage } from "../../server/services/lab-usage.service";
import { adjustStock } from "../../server/services/stock-adjust.service";
import { stockIn } from "../../server/services/stock-in.service";
import { addPackToDraft, confirmTransfer, createTransfer, removePackFromDraft, setBatchQuantity } from "../../server/services/transfer.service";
import { drawFromBottles, labelShelfBottles, unlabelledAmounts } from "../../server/services/bottle.service";
import { useRole, type TestRole } from "./test-role";

// Bottle labels of a reagent measured in mL: one label moves its bottle's mL. Talks to the dev database but ALWAYS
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

async function makeUser(tx: Tx, tag: string, name: TestRole, homeLocationId: string): Promise<Actor> {
  const userId = randomUUID();
  const { code, actor: role } = await useRole(tx, name);
  await tx.insert(users).values({ id: userId, staffId: `${name.slice(0, 3)}-${tag}`, name: `Test ${name}`, role: code, homeLocationId });
  return { userId, role, homeLocationId };
}

afterAll(async () => {
  if (hasDb) await pg().end();
});

describe.skipIf(!hasDb)("bottle labels of a reagent in mL", () => {
  it("uses the opened bottle first and asks for a scan before opening another", async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
      const keeper = await makeUser(tx, tag, "store", store.id);
      const [acid] = await tx
        .insert(itemTypes)
        .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 100, benchSupply: true })
        .returning();
      const { batch } = await stockIn({ itemTypeId: acid.id, locationId: store.id, quantity: 200 }, keeper.userId, tx);
      const [a, b] = await tx
        .insert(packs)
        .values(
          [0, 1].map(() => ({
            code: generatePackCode(),
            batchId: batch.id,
            itemTypeId: acid.id,
            locationId: store.id,
            piecesPerPack: 1,
            piecesRemaining: 1,
            amountPerLabel: 100,
            amountRemaining: 100,
          })),
        )
        .returning();
      const use = (quantity: number, containerCodes: string[] = []) =>
        recordLabUsage({ locationId: store.id, items: [{ itemTypeId: acid.id, quantity, containerCodes }] }, keeper, tx);
      const left = async (id: string) => (await tx.select().from(packs).where(eq(packs.id, id)))[0].amountRemaining;

      await expect(use(5)).rejects.toThrow(/Scan the label/);
      await use(99.5, [a.code]);
      expect(await left(a.id)).toBe(0.5);
      await expect(use(3)).rejects.toThrow(/Scan the label/);
      expect(await left(a.id)).toBe(0.5);
      await use(3, [b.code]);
      expect(await left(a.id)).toBe(0);
      expect(await left(b.id)).toBe(97.5);
      expect(await quantityOnHand(tx, batch.id, store.id)).toBe(97.5);
    });
  });
  it("takes saved results from the opened bottle, owes the rest until a bottle is scanned, and refills on void", async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
      const keeper = await makeUser(tx, tag, "store", store.id);
      const [acid] = await tx
        .insert(itemTypes)
        .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 100 })
        .returning();
      const [test] = await tx.insert(testCatalog).values({ code: `T-${tag}`, name: "Test" }).returning();
      await tx.insert(testReagents).values({ testId: test.id, itemTypeId: acid.id, quantity: 5 });
      const { batch } = await stockIn({ itemTypeId: acid.id, locationId: store.id, quantity: 200 }, keeper.userId, tx);
      const bottle = { batchId: batch.id, itemTypeId: acid.id, locationId: store.id, piecesPerPack: 1, piecesRemaining: 1, amountPerLabel: 100 };
      const [open, sealed] = await tx
        .insert(packs)
        .values([
          { ...bottle, code: generatePackCode(), amountRemaining: 2 },
          { ...bottle, code: generatePackCode(), amountRemaining: 100 },
        ])
        .returning();
      const left = async (id: string) => (await tx.select().from(packs).where(eq(packs.id, id)))[0].amountRemaining;
      const [{ id: resultId }] = await tx
        .insert(worksheetResults)
        .values({ worksheetCode: `W-${tag}`, locationId: store.id, day: "2000-01-01", invoiceNumber: `IN-${tag}`, resultValues: {}, enteredBy: keeper.userId })
        .returning();
      const day = "2000-01-01";

      const short = await useReagents(tx, { testCodes: [test.code], locationId: store.id, resultId, userId: keeper.userId, day });
      expect(short).toHaveLength(1);
      expect(await left(open.id)).toBe(0);
      expect(await left(sealed.id)).toBe(100);

      const [owed] = await tx.select().from(reagentShortfalls).where(eq(reagentShortfalls.resultId, resultId));
      const settle = { ids: [owed.id], locationId: store.id, how: "DEDUCT" as const, userId: keeper.userId, day };
      await settleOwedReagents({ ...settle, containerCodes: [sealed.code] }, tx);
      expect(await left(sealed.id)).toBe(97);

      await returnReagents(tx, { resultId, userId: keeper.userId, day });
      expect(await left(open.id)).toBe(2);
      expect(await left(sealed.id)).toBe(100);
    });
  });
  it("takes a shortage off the opened bottle and never off a sealed one", async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
      const keeper = await makeUser(tx, tag, "store", store.id);
      const [acid] = await tx
        .insert(itemTypes)
        .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 100 })
        .returning();
      // Stock-in takes whole bottles only, so the 130 is what is left of 200 before these two labels existed.
      const { batch } = await stockIn({ itemTypeId: acid.id, locationId: store.id, quantity: 200 }, keeper.userId, tx);
      await tx.delete(packs).where(eq(packs.batchId, batch.id));
      await adjustStock({ batchId: batch.id, locationId: store.id, change: -70, piecesChange: 0, reason: "Already used" }, keeper, tx);
      const bottle = { batchId: batch.id, itemTypeId: acid.id, locationId: store.id, piecesPerPack: 1, piecesRemaining: 1, amountPerLabel: 100 };
      const [open, sealed] = await tx
        .insert(packs)
        .values([
          { ...bottle, code: generatePackCode(), amountRemaining: 30 },
          { ...bottle, code: generatePackCode(), amountRemaining: 100 },
        ])
        .returning();
      const left = async (id: string) => (await tx.select().from(packs).where(eq(packs.id, id)))[0].amountRemaining;
      const remove = (change: number) =>
        adjustStock({ batchId: batch.id, locationId: store.id, change, piecesChange: 0, reason: "Spilled" }, keeper, tx);

      await remove(-10);
      expect(await left(open.id)).toBe(20);
      await remove(-50);
      expect(await left(open.id)).toBe(0);
      expect(await left(sealed.id)).toBe(100);
    });
  });
  it("labels bottles already on the shelf, never more than has no label, and uses the opened one first", async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
      const keeper = await makeUser(tx, tag, "store", store.id);
      const [acid] = await tx
        .insert(itemTypes)
        .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 100, benchSupply: true })
        .returning();
      const { batch } = await stockIn({ itemTypeId: acid.id, locationId: store.id, quantity: 300 }, keeper.userId, tx);
      // Stock-in labels its own bottles. Removing them gives stock from before labels existed.
      await tx.delete(packs).where(eq(packs.batchId, batch.id));
      const label = (sealed: number, opened: number[]) =>
        labelShelfBottles({ batchId: batch.id, locationId: store.id, sealed, opened }, keeper, tx);

      await expect(label(3, [10])).rejects.toThrow("has no label");
      await expect(label(0, [100])).rejects.toThrow("Count a full one as sealed");
      const [full, opened] = await label(1, [40]);
      expect((await unlabelledAmounts(store.id, tx, batch.id)).get(batch.id)).toBe(160);
      await recordLabUsage({ locationId: store.id, items: [{ itemTypeId: acid.id, quantity: 5 }] }, keeper, tx);
      const left = async (code: string) => (await tx.select().from(packs).where(eq(packs.code, code)))[0].amountRemaining;
      expect(await left(opened)).toBe(35);
      expect(await left(full)).toBe(100);
    });
  });
  it("sends and receives each label as its bottle's mL, and counts a bottle not scanned as short", async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
      const [lab] = await tx.insert(locations).values({ code: `LAB-${tag}`, name: "Test Lab", type: "LAB" }).returning();
      const keeper = await makeUser(tx, tag, "store", store.id);
      const receiver = await makeUser(tx, tag, "lab", lab.id);
      const [acid] = await tx
        .insert(itemTypes)
        .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 100 })
        .returning();
      const { batch } = await stockIn({ itemTypeId: acid.id, locationId: store.id, quantity: 300 }, keeper.userId, tx);
      const batchId = batch.id;
      // Only the two labels made below: the other 100 mL has none.
      await tx.delete(packs).where(eq(packs.batchId, batchId));
      const bottles = await tx
        .insert(packs)
        .values(
          [0, 1].map(() => ({
            code: generatePackCode(),
            batchId,
            itemTypeId: acid.id,
            locationId: store.id,
            piecesPerPack: 1,
            piecesRemaining: 1,
            amountPerLabel: 100,
            amountRemaining: 100,
          })),
        )
        .returning();

      const draft = await createTransfer({ fromLocationId: store.id, toLocationId: lab.id }, keeper.userId, tx);
      // Only 100 mL here has no label, so a typed amount cannot cover more.
      await expect(setBatchQuantity(draft.id, batch.code, 150, tx)).rejects.toThrow("scan each bottle");
      expect((await addPackToDraft(draft.id, bottles[0].code, tx)).quantity).toBe(100);
      expect((await addPackToDraft(draft.id, bottles[1].code, tx)).quantity).toBe(200);
      await removePackFromDraft(draft.id, bottles[1].code, tx);
      expect((await addPackToDraft(draft.id, bottles[1].code, tx)).quantity).toBe(200);
      await confirmTransfer(draft.id, keeper.userId, { carriedByName: "Test Porter" }, tx);
      expect(await quantityOnHand(tx, batchId, store.id)).toBe(100);
      // Sent and not received: the sender cannot open it.
      const queue = { codes: [bottles[0].code], next: 0 };
      await expect(
        drawFromBottles(tx, { itemTypeId: acid.id, itemName: acid.name, locationId: store.id, amount: 10, queue }),
      ).rejects.toThrow("not been scanned in");

      await openReceipt(draft.code, receiver, tx);
      await receivePack(draft.id, bottles[0].code, receiver, tx);
      const { transfer } = await closeReceipt(draft.id, receiver, tx);

      expect(transfer.status).toBe("RECEIVED_WITH_DISCREPANCY");
      expect(await quantityOnHand(tx, batchId, lab.id)).toBe(100);
      const [moved] = await tx.select().from(packs).where(eq(packs.id, bottles[0].id));
      expect(moved.locationId).toBe(lab.id);

      // The bottle not scanned in is still not on the sender's shelf after the receipt closed.
      const missing = () =>
        drawFromBottles(tx, { itemTypeId: acid.id, itemName: acid.name, locationId: store.id, amount: 10, queue: { codes: [bottles[1].code], next: 0 } });
      await expect(missing()).rejects.toThrow("not been scanned in");
      const again = await createTransfer({ fromLocationId: store.id, toLocationId: lab.id }, keeper.userId, tx);
      await expect(addPackToDraft(again.id, bottles[1].code, tx)).rejects.toThrow("not been scanned in");
      // Only the 100 mL never labelled is left to label.
      expect((await unlabelledAmounts(store.id, tx, batchId)).get(batchId)).toBe(100);

      // Reported found back at the store by its own label, it can be used there again.
      const [line] = await tx.select().from(transferItems).where(eq(transferItems.transferId, draft.id));
      await resolveDiscrepancy(
        { transferItemId: line.id, resolution: "FOUND", quantity: 100, foundLocationId: store.id, scannedCode: bottles[1].code, note: "never left" },
        keeper.userId,
        tx,
      );
      expect((await missing()).taken).toHaveLength(1);
    });
  });
  it("asks for the bottle's label when part of the missing amount was written off", async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
      const [lab] = await tx.insert(locations).values({ code: `LAB-${tag}`, name: "Test Lab", type: "LAB" }).returning();
      const keeper = await makeUser(tx, tag, "store", store.id);
      const receiver = await makeUser(tx, tag, "lab", lab.id);
      const [acid] = await tx
        .insert(itemTypes)
        .values({ code: `ACID-${tag}`, name: "Test acid", category: "REAGENT", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 100 })
        .returning();
      const { batch } = await stockIn({ itemTypeId: acid.id, locationId: store.id, quantity: 200 }, keeper.userId, tx);
      const bottles = await tx.select().from(packs).where(eq(packs.batchId, batch.id));
      const draft = await createTransfer({ fromLocationId: store.id, toLocationId: lab.id }, keeper.userId, tx);
      for (const b of bottles) await addPackToDraft(draft.id, b.code, tx);
      await confirmTransfer(draft.id, keeper.userId, { carriedByName: "Test Porter" }, tx);
      await openReceipt(draft.code, receiver, tx);
      await closeReceipt(draft.id, receiver, tx);

      const [line] = await tx.select().from(transferItems).where(eq(transferItems.transferId, draft.id));
      const resolve = (resolution: "FOUND" | "WRITTEN_OFF", scannedCode?: string) =>
        resolveDiscrepancy({ transferItemId: line.id, resolution, quantity: 100, scannedCode, note: "checked" }, keeper.userId, tx);
      await resolve("WRITTEN_OFF");
      await expect(resolve("FOUND", batch.code)).rejects.toThrow("Scan the label of the bottle");
      await resolve("FOUND", bottles[1].code);
      const [found] = await tx.select().from(packs).where(eq(packs.id, bottles[1].id));
      const [gone] = await tx.select().from(packs).where(eq(packs.id, bottles[0].id));
      expect(found.locationId).toBe(lab.id);
      expect(gone.locationId).toBe(store.id);
    });
  });
});

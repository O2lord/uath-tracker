import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Tx } from "../../server/audit/events";
import { db, sql as pg } from "../../server/db/client";
import { itemTypes, locations, packs, users } from "../../server/db/schema";
import type { Actor } from "../../server/domain/types";
import { recordConversion } from "../../server/services/conversion.service";
import { loadLabels } from "../../server/services/labels.service";
import { stockIn } from "../../server/services/stock-in.service";
import { useRole } from "./test-role";

// A conversion whose output is split into bottles. Talks to the dev database but ALWAYS rolls back. Skipped when
// DATABASE_URL is not set.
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

async function setUp(tx: Tx) {
  const tag = randomUUID().slice(0, 8);
  const [store] = await tx.insert(locations).values({ code: `STORE-${tag}`, name: "Test Store", type: "STORE" }).returning();
  const userId = randomUUID();
  const { code, actor: role } = await useRole(tx, "store");
  await tx.insert(users).values({ id: userId, staffId: `sto-${tag}`, name: "Test store", role: code, homeLocationId: store.id });
  const actor: Actor = { userId, role, homeLocationId: store.id };
  const [stock] = await tx
    .insert(itemTypes)
    .values({ code: `CHEM-${tag}`, name: `Test chemical ${tag}`, category: "CONVERSION", trackingMode: "QUANTITY", unitOfMeasure: "mL", packSize: 1 })
    .returning();
  await stockIn({ itemTypeId: stock.id, locationId: store.id, quantity: 500 }, userId, tx);
  const convert = (output: { name: string; bottles?: number; testsPerBottle?: number }) =>
    recordConversion(
      { locationId: store.id, inputs: [{ itemTypeId: stock.id, quantity: 50, unit: "mL" }], outputs: [{ quantity: 50, unit: "mL", ...output }] },
      actor,
      tx,
    );
  return { tag, convert };
}

afterAll(async () => {
  if (hasDb) await pg().end();
});

describe.skipIf(!hasDb)("a conversion split into bottles", () => {
  it("makes a label for each bottle of 10 mL", async () => {
    await inRollback(async (tx) => {
      const { tag, convert } = await setUp(tx);
      const result = await convert({ name: `Test solution ${tag}`, bottles: 5 });
      const { labels } = await loadLabels({ batch: result.outputs[0].batchCode, only: "packs" }, tx);
      expect(labels).toHaveLength(5);
      expect(new Set(labels.map((l) => (l.kind === "serial" ? l.serial : ""))).size).toBe(5);
    });
  });

  it("counts the bottles in tests when tests per bottle is given", async () => {
    await inRollback(async (tx) => {
      const { tag, convert } = await setUp(tx);
      const name = `Test kit ${tag}`;
      await convert({ name, bottles: 5, testsPerBottle: 20 });
      const [item] = await tx.select().from(itemTypes).where(eq(itemTypes.name, name));
      expect(item).toMatchObject({ testsPerUnit: 20, containerAmount: 10, unitOfMeasure: "Bottle" });
      const bottles = await tx.select().from(packs).where(eq(packs.itemTypeId, item.id));
      expect(bottles.map((b) => b.piecesRemaining)).toEqual([20, 20, 20, 20, 20]);
    });
  });

  it("refuses tests per bottle without a number of bottles", async () => {
    await inRollback(async (tx) => {
      const { tag, convert } = await setUp(tx);
      await expect(convert({ name: `Test kit ${tag}`, testsPerBottle: 20 })).rejects.toThrow(/number of bottles/);
    });
  });
});

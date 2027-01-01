import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { appendEvents, type DbOrTx, type NewEvent, type Tx } from "../audit/events";
import { db } from "../db/client";
import { batches, events, itemTypes, reagentShortfalls, testCatalog, testReagents, testStandardItems, users, worksheetDefinitions, worksheetResults } from "../db/schema";
import { findWorksheet } from "@/lib/worksheets";
import { NotFoundError, ValidationError } from "../domain/errors";
import { acceptsDecimals, formatQuantity, quantityProblem, roundQuantity } from "../../lib/units";
import { drawFromBottles, inTransit, queuesByItem, refuseUnusedLabels, returnToBottle } from "./bottle.service";
import { quantityLoose, quantityOnHand } from "../db/queries/quantity";
import { allocateTestsFromContainers, hasLabelledSealedContainer, type ContainerQueue } from "./issue.service";
import { parsePackCode } from "../../lib/serial";
import { packs } from "../db/schema";

// Reagents used per test. Saving a worksheet result (or a control row) takes them off the shelf at that location,
// earliest expiry first, as USED events, so nobody types them in again under Used for test. Items measured in mL,
// litres, kg... are listed by amount, and reagents counted in tests by number of tests (one loose piece each). A new
// labelled container is never opened without its label: those tests stay owed until it is scanned.
// A shortfall never stops a result: what is there is taken and the rest is reported. Voiding a result puts its
// reagents back with USED events of the same size and a negative quantity, since the ledger is append-only.

export interface ReagentLine {
  itemTypeId: string;
  name: string;
  unitOfMeasure: string;
  quantity: number;
}

/** The reagents of every test, by test id. */
export async function listReagentsByTest(conn: DbOrTx = db()): Promise<Map<string, ReagentLine[]>> {
  const rows = await conn
    .select({
      testId: testReagents.testId,
      itemTypeId: testReagents.itemTypeId,
      name: itemTypes.name,
      unitOfMeasure: itemTypes.unitOfMeasure,
      quantity: testReagents.quantity,
      testsPerUnit: itemTypes.testsPerUnit,
    })
    .from(testReagents)
    .innerJoin(itemTypes, eq(itemTypes.id, testReagents.itemTypeId))
    .orderBy(asc(itemTypes.name));
  const byTest = new Map<string, ReagentLine[]>();
  for (const { testId, testsPerUnit, ...line } of rows) {
    const unitOfMeasure = testsPerUnit === null ? line.unitOfMeasure : "tests";
    byTest.set(testId, [...(byTest.get(testId) ?? []), { ...line, unitOfMeasure }]);
  }
  return byTest;
}

/** Replaces a test's reagents. Call it after the test's items are saved: one item cannot be in both lists. */
export async function setTestReagents(testId: string, lines: { itemTypeId: string; quantity: number }[], conn: DbOrTx = db()) {
  await conn.transaction(async (tx) => {
    if (lines.length > 0) {
      if (new Set(lines.map((l) => l.itemTypeId)).size !== lines.length) throw new ValidationError("A reagent is listed twice");
      const found = await tx
        .select({
          id: itemTypes.id,
          name: itemTypes.name,
          trackingMode: itemTypes.trackingMode,
          unit: itemTypes.unitOfMeasure,
          testsPerUnit: itemTypes.testsPerUnit,
        })
        .from(itemTypes)
        .where(inArray(itemTypes.id, lines.map((l) => l.itemTypeId)));
      if (found.length !== lines.length) throw new NotFoundError("Item type");
      const issued = await tx
        .select({ itemTypeId: testStandardItems.itemTypeId })
        .from(testStandardItems)
        .where(eq(testStandardItems.testId, testId));
      for (const line of lines) {
        const f = found.find((x) => x.id === line.itemTypeId)!;
        const counted = f.testsPerUnit !== null;
        if (f.trackingMode !== "QUANTITY" || (!counted && !acceptsDecimals(f.unit))) {
          throw new ValidationError(`${f.name} is not measured in volume or weight, so it cannot be listed as a reagent`);
        }
        if (issued.some((i) => i.itemTypeId === f.id)) {
          throw new ValidationError(`${f.name} is under both Items used and Reagents used. Remove it from one, or it leaves stock twice`);
        }
        const problem = quantityProblem(roundQuantity(line.quantity), true);
        if (problem) throw new ValidationError(`${f.name}: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`);
      }
    }
    await tx.delete(testReagents).where(eq(testReagents.testId, testId));
    if (lines.length > 0) {
      await tx
        .insert(testReagents)
        .values(lines.map((l) => ({ testId, itemTypeId: l.itemTypeId, quantity: roundQuantity(l.quantity) })));
    }
  });
}

/**
 * What useReagents would report as short if a result were saved now, so the form can warn first. Read-only: the shelf
 * may still change before the save, which checks again.
 */
export async function previewShortReagents(
  args: { testCodes: readonly string[]; locationId: string; day: string },
  conn: DbOrTx = db(),
): Promise<string[]> {
  if (args.testCodes.length === 0) return [];
  const lines = await conn
    .select({
      itemTypeId: testReagents.itemTypeId,
      name: itemTypes.name,
      unit: itemTypes.unitOfMeasure,
      quantity: testReagents.quantity,
      testsPerUnit: itemTypes.testsPerUnit,
    })
    .from(testReagents)
    .innerJoin(testCatalog, eq(testCatalog.id, testReagents.testId))
    .innerJoin(itemTypes, eq(itemTypes.id, testReagents.itemTypeId))
    .where(inArray(testCatalog.code, [...args.testCodes]));

  const needed = new Map<string, { name: string; unit: string; quantity: number; testsPerUnit: number | null }>();
  for (const l of lines) {
    const so = needed.get(l.itemTypeId)?.quantity ?? 0;
    const unit = l.testsPerUnit === null ? l.unit : "tests";
    needed.set(l.itemTypeId, { name: l.name, unit, testsPerUnit: l.testsPerUnit, quantity: roundQuantity(so + l.quantity) });
  }

  const short: string[] = [];
  for (const [itemTypeId, need] of [...needed].sort(([a], [b]) => a.localeCompare(b))) {
    if (need.testsPerUnit !== null) {
      const { loose, sealed } = await testStock(conn, itemTypeId, args.locationId, args.day);
      // A sealed labelled container cannot be opened by a save, so only the open ones count then.
      const labelled = await hasLabelledSealedContainer(conn as Tx, itemTypeId, args.locationId);
      const missing = roundQuantity(need.quantity - loose - (labelled ? 0 : sealed * need.testsPerUnit));
      if (missing > 0) short.push(`${formatQuantity(missing)} ${need.unit} of ${need.name}`);
      continue;
    }
    // In-date batches only, and a batch below zero counts as empty, as in useReagents.
    const [held] = await conn.execute<{ on_hand: string | number | null }>(sql`
      select sum(greatest(s.on_hand, 0)) as on_hand from (
        select b.id, sum(q.on_hand) as on_hand
        from consumables.v_quantity_balance q
        join consumables.batches b on b.id = q.batch_id
        where b.item_type_id = ${itemTypeId} and q.location_id = ${args.locationId}
          and (b.expiry_date is null or b.expiry_date >= ${args.day}::date)
        group by b.id
      ) s
    `);
    const missing = roundQuantity(need.quantity - Number(held?.on_hand ?? 0));
    if (missing > 0) short.push(`${formatQuantity(missing)} ${need.unit} of ${need.name}`);
  }
  return short;
}

/** Takes the reagents of these tests off the shelf for one saved result. Returns a note for each one that ran short. */
export async function useReagents(
  tx: Tx,
  args: { testCodes: readonly string[]; locationId: string; resultId: string; userId: string; day: string },
): Promise<string[]> {
  if (args.testCodes.length === 0) return [];
  const lines = await tx
    .select({
      itemTypeId: testReagents.itemTypeId,
      name: itemTypes.name,
      unit: itemTypes.unitOfMeasure,
      quantity: testReagents.quantity,
      testsPerUnit: itemTypes.testsPerUnit,
    })
    .from(testReagents)
    .innerJoin(testCatalog, eq(testCatalog.id, testReagents.testId))
    .innerJoin(itemTypes, eq(itemTypes.id, testReagents.itemTypeId))
    .where(inArray(testCatalog.code, [...args.testCodes]));

  const needed = new Map<string, { name: string; unit: string; quantity: number }>();
  for (const l of lines) {
    const so = needed.get(l.itemTypeId)?.quantity ?? 0;
    needed.set(l.itemTypeId, { name: l.name, unit: l.testsPerUnit === null ? l.unit : "tests", quantity: roundQuantity(so + l.quantity) });
  }

  const rows: NewEvent[] = [];
  const short: string[] = [];
  const owed: (typeof reagentShortfalls.$inferInsert)[] = [];
  // A fixed order, so two people saving at the same time lock the batches in the same order.
  for (const [itemTypeId, need] of [...needed].sort(([a], [b]) => a.localeCompare(b))) {
    const taken = await takeFromShelf(tx, { ...args, itemTypeId, itemName: need.name, quantity: need.quantity, queue: { codes: [], next: 0 } });
    rows.push(...taken.rows);
    if (taken.remaining > 0) {
      short.push(`${formatQuantity(taken.remaining)} ${need.unit} of ${need.name}`);
      owed.push({ resultId: args.resultId, locationId: args.locationId, itemTypeId, quantity: taken.remaining, usedOn: args.day });
    }
  }
  await appendEvents(tx, rows);
  if (owed.length > 0) await tx.insert(reagentShortfalls).values(owed);
  return short;
}

/**
 * Opens one labelled container of a reagent counted in tests or measured (litre, mL), taking nothing from it. Later
 * use then comes out of it. The label must be a sealed container, in date, with stock at this location.
 */
export async function openContainer(args: { code: string; locationId: string; userId: string; day: string }, conn: DbOrTx = db()) {
  const packCode = parsePackCode(args.code);
  if (!packCode) throw new ValidationError("That is not a bottle label. Scan the PK label on the bottle");
  return conn.transaction(async (tx) => {
    const [found] = await tx.select({ batchId: packs.batchId }).from(packs).where(eq(packs.code, packCode));
    if (!found) throw new NotFoundError("Bottle");
    // Batch first, then the bottle, the order a transfer uses, so the two cannot deadlock.
    await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, found.batchId)).for("update");
    const [pack] = await tx.select().from(packs).where(eq(packs.code, packCode)).for("update");
    const [batch] = await tx.select().from(batches).where(eq(batches.id, found.batchId));
    const [item] = await tx.select().from(itemTypes).where(eq(itemTypes.id, batch.itemTypeId));
    // A measured bottle (litre, mL) only has its label marked as opened: the amount stays on the shelf until it is used.
    if (item.testsPerUnit === null) {
      if (pack.amountPerLabel === null) throw new ValidationError(`${item.name} is opened by recording what was used`);
      if (pack.amountRemaining === 0) throw new ValidationError(`${pack.code} is already finished`);
      if (pack.openedAt || (pack.amountRemaining ?? 0) < pack.amountPerLabel) throw new ValidationError(`${pack.code} is already open`);
      if (batch.expiryDate && batch.expiryDate < args.day) throw new ValidationError(`${pack.code} has expired`);
      const [sent] = await tx.execute<{ sent: boolean }>(sql`select ${inTransit(sql`${pack.id}::uuid`)} as sent`);
      if (pack.locationId !== args.locationId || sent?.sent || (await quantityOnHand(tx, batch.id, args.locationId)) <= 0) {
        throw new ValidationError(`${pack.code} is not in stock here, so it cannot be opened`);
      }
      await tx.update(packs).set({ openedAt: new Date() }).where(eq(packs.id, pack.id));
      return { name: item.name, code: pack.code, holds: `${formatQuantity(pack.amountPerLabel)} ${item.unitOfMeasure}` };
    }
    if (pack.piecesRemaining === 0) throw new ValidationError(`${pack.code} is already finished`);
    if (pack.openedAt || pack.piecesRemaining < pack.piecesPerPack) throw new ValidationError(`${pack.code} is already open`);
    if (batch.expiryDate && batch.expiryDate < args.day) throw new ValidationError(`${pack.code} has expired`);
    if ((await quantityOnHand(tx, batch.id, args.locationId)) < 1) {
      throw new ValidationError(`No sealed ${item.name} from this batch is in stock here, so ${pack.code} cannot be opened`);
    }
    await tx.update(packs).set({ openedAt: new Date() }).where(eq(packs.id, pack.id));
    await appendEvents(tx, [
      {
        id: randomUUID(),
        unitId: null,
        batchId: batch.id,
        locationId: args.locationId,
        userId: args.userId,
        occurredAt: new Date(),
        quantity: 1,
        pieces: pack.piecesPerPack,
        type: "OPENED",
        payload: { reason: "OPENED_FOR_PIECES", source: "MANUAL", packCode: pack.code },
      },
    ]);
    return {
      name: item.name,
      code: pack.code,
      holds: `${pack.piecesPerPack} tests`,
      tests: pack.piecesPerPack,
      loose: await quantityLoose(tx, batch.id, args.locationId),
    };
  });
}

/** Tests left in opened containers, and sealed containers, of an in-date reagent counted in tests at a location. */
async function testStock(conn: DbOrTx, itemTypeId: string, locationId: string, day: string) {
  const [row] = await conn.execute<{ sealed: string | number | null; loose: string | number | null }>(sql`
    select sum(greatest(q.on_hand, 0)) as sealed, sum(greatest(coalesce(l.loose, 0), 0)) as loose
    from consumables.batches b
    left join consumables.v_quantity_balance q on q.batch_id = b.id and q.location_id = ${locationId}
    left join consumables.v_loose_pieces l on l.batch_id = b.id and l.location_id = ${locationId}
    where b.item_type_id = ${itemTypeId} and (b.expiry_date is null or b.expiry_date >= ${day}::date)
  `);
  return { sealed: Number(row?.sealed ?? 0), loose: Number(row?.loose ?? 0) };
}

/**
 * Takes up to this many tests of a reagent counted in tests, writing the events at once. Open containers go first,
 * then each scanned label, then stock that has no labels. What is left over is returned.
 */
async function takeTests(
  tx: Tx,
  args: Parameters<typeof takeFromShelf>[1],
  packSize: number,
): Promise<{ rows: NewEvent[]; remaining: number }> {
  const { itemTypeId, locationId, queue } = args;
  const written: NewEvent[] = [];
  const base = { unitId: null, locationId, userId: args.userId, occurredAt: new Date() };
  const take = async (pieces: number) => {
    if (pieces <= 0) return 0;
    const taken = await allocateTestsFromContainers(tx, { itemTypeId, itemName: args.itemName, locationId, pieces, packSize, queue });
    const rows: NewEvent[] = [];
    for (const t of taken) {
      const packCode = t.packCode ? { packCode: t.packCode } : {};
      if (t.opened > 0) {
        rows.push({ ...base, id: randomUUID(), batchId: t.batchId, quantity: t.opened, pieces: t.opened * packSize, type: "OPENED", payload: { reason: "OPENED_FOR_PIECES", source: "RESULT", ...packCode } });
      }
      rows.push({ ...base, id: randomUUID(), batchId: t.batchId, quantity: 0, pieces: t.quantity, type: "USED", payload: { source: "RESULT", usedOn: args.usedOn ?? args.day, resultId: args.resultId, ...packCode } });
    }
    await appendEvents(tx, rows);
    written.push(...rows);
    return pieces;
  };

  // Written before the rest is allocated, so the same open tests are not counted twice.
  let remaining = args.quantity;
  const open = await testStock(tx, itemTypeId, locationId, args.day);
  remaining = roundQuantity(remaining - (await take(Math.min(remaining, open.loose))));
  const { sealed } = await testStock(tx, itemTypeId, locationId, args.day);
  const labelled = await hasLabelledSealedContainer(tx, itemTypeId, locationId);
  const openable = labelled ? Math.min(sealed, queue.codes.length - queue.next) : sealed;
  remaining = roundQuantity(remaining - (await take(Math.min(remaining, openable * packSize))));
  return { rows: written, remaining };
}

/** The USED events that take up to this much of an item from a location, earliest expiry first, and what was not there. */
async function takeFromShelf(
  tx: Tx,
  args: {
    itemTypeId: string;
    itemName: string;
    quantity: number;
    locationId: string;
    resultId: string;
    userId: string;
    day: string;
    usedOn?: string;
    /** Labels scanned for new bottles. Empty when a result is saved: only opened bottles are used then. */
    queue: ContainerQueue;
  },
) {
    const rows: NewEvent[] = [];
    const { itemTypeId } = args;
    const [item] = await tx.select({ testsPerUnit: itemTypes.testsPerUnit }).from(itemTypes).where(eq(itemTypes.id, itemTypeId));
    // Already written by takeTests, so there are no rows left for the caller to append.
    if (item && item.testsPerUnit !== null) {
      const counted = await takeTests(tx, args, item.testsPerUnit);
      return { rows, remaining: counted.remaining, taken: counted.rows.length > 0 };
    }
    const used = (batchId: string, quantity: number, packCode?: string): NewEvent => ({
      id: randomUUID(),
      unitId: null,
      batchId,
      quantity,
      type: "USED",
      locationId: args.locationId,
      userId: args.userId,
      occurredAt: new Date(),
      // No patient and no IN: only which result row used it, and the bottle it came out of.
      payload: { source: "RESULT", usedOn: args.usedOn ?? args.day, resultId: args.resultId, ...(packCode ? { packCode } : {}) },
    });
    // Labelled bottles first. When a new bottle would have to be opened and none was scanned, the rest stays owed.
    const drawn = await drawFromBottles(tx, {
      itemTypeId,
      itemName: args.itemName,
      locationId: args.locationId,
      amount: args.quantity,
      queue: args.queue,
    });
    for (const t of drawn.taken) rows.push(used(t.batchId, t.quantity, t.packCode));
    if (drawn.needsScan) return { rows, remaining: drawn.left, taken: rows.length > 0 };
    const candidates = await tx
      .select({ id: batches.id })
      .from(batches)
      .where(and(eq(batches.itemTypeId, itemTypeId), or(isNull(batches.expiryDate), gte(batches.expiryDate, args.day))))
      .orderBy(asc(batches.expiryDate), asc(batches.createdAt), asc(batches.id));
    let remaining = drawn.left;
    for (const c of candidates) {
      if (remaining <= 0) break;
      await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, c.id)).for("update");
      const [balance] = await tx.execute<{ on_hand: string | number | null }>(sql`
        select sum(on_hand) as on_hand from consumables.v_quantity_balance
        where batch_id = ${c.id} and location_id = ${args.locationId}
      `);
      // The bottle draws above are not written yet, so they come off the balance here.
      const fromBottles = drawn.taken.filter((t) => t.batchId === c.id).reduce((sum, t) => sum + t.quantity, 0);
      const take = Math.min(roundQuantity(Number(balance?.on_hand ?? 0) - fromBottles), remaining);
      if (take <= 0) continue;
      rows.push(used(c.id, take));
      remaining = roundQuantity(remaining - take);
    }
    return { rows, remaining, taken: rows.length > 0 };
}

export interface ResultUsage {
  resultId: string;
  testName: string;
  /** The result's IN; null on a control row. */
  invoiceNumber: string | null;
  usedOn: string;
  /** Who last took stock for it: whoever saved the result, or pressed Deduct selected. */
  enteredByName: string;
  reagents: { name: string; unit: string; quantity: number }[];
  /** When stock was last taken for it. */
  at: number;
}

/**
 * What results at a location have taken off the shelf, on saving or by Deduct selected: one entry per result, newest
 * first. A voided result puts everything back, so it sums to nothing and is left out.
 */
export async function listResultUsage(
  locationId: string,
  filter: { search?: string; from?: string; to?: string } = {},
  conn: DbOrTx = db(),
): Promise<ResultUsage[]> {
  const resultId = sql<string>`${events.payload} ->> 'resultId'`;
  const rows = await conn
    .select({
      resultId,
      worksheetCode: worksheetResults.worksheetCode,
      definedName: worksheetDefinitions.name,
      invoiceNumber: worksheetResults.invoiceNumber,
      name: itemTypes.name,
      unit: sql<string>`case when ${itemTypes.testsPerUnit} is null then ${itemTypes.unitOfMeasure} else 'tests' end`,
      // Tests are pieces; a voided result gives them back as an adjustment.
      quantity: sql<string>`sum(case when ${events.type} = 'ADJUSTED' then -${events.pieces} else ${events.quantity} + ${events.pieces} end)`,
      usedOn: sql<string>`min(${events.payload} ->> 'usedOn')`,
      at: sql<string>`max(${events.recordedAt})`,
      enteredByName: sql<string>`(array_agg(${users.name} order by ${events.recordedAt} desc))[1]`,
    })
    .from(events)
    .innerJoin(batches, eq(batches.id, events.batchId))
    .innerJoin(itemTypes, eq(itemTypes.id, batches.itemTypeId))
    .innerJoin(users, eq(users.id, events.userId))
    .innerJoin(worksheetResults, sql`${worksheetResults.id}::text = ${events.payload} ->> 'resultId'`)
    .leftJoin(worksheetDefinitions, eq(worksheetDefinitions.code, worksheetResults.worksheetCode))
    .where(and(inArray(events.type, ["USED", "ADJUSTED"]), eq(events.locationId, locationId), sql`${events.payload} ->> 'source' = 'RESULT'`))
    .groupBy(
      resultId,
      worksheetResults.worksheetCode,
      worksheetDefinitions.name,
      worksheetResults.invoiceNumber,
      itemTypes.id,
      itemTypes.name,
      itemTypes.unitOfMeasure,
      itemTypes.testsPerUnit,
    )
    .having(sql`sum(case when ${events.type} = 'ADJUSTED' then -${events.pieces} else ${events.quantity} + ${events.pieces} end) > 0`)
    .orderBy(sql`max(${events.recordedAt}) desc`, resultId, asc(itemTypes.name));

  const results = new Map<string, ResultUsage>();
  for (const r of rows) {
    let result = results.get(r.resultId);
    if (!result) {
      result = {
        resultId: r.resultId,
        testName: findWorksheet(r.worksheetCode)?.name ?? r.definedName ?? r.worksheetCode,
        invoiceNumber: r.invoiceNumber,
        usedOn: r.usedOn,
        enteredByName: r.enteredByName,
        reagents: [],
        at: new Date(r.at).getTime(),
      };
      results.set(r.resultId, result);
    }
    result.reagents.push({ name: r.name, unit: r.unit, quantity: roundQuantity(Number(r.quantity)) });
  }

  // Filtered here, not in the query, so a match on one reagent keeps the whole result, and built-in test names count.
  const like = filter.search?.toLowerCase();
  return [...results.values()]
    .filter((r) => !filter.from || r.usedOn >= filter.from)
    .filter((r) => !filter.to || r.usedOn <= filter.to)
    .filter(
      (r) =>
        !like ||
        [r.testName, r.invoiceNumber, r.enteredByName, ...r.reagents.map((x) => x.name)].some((v) => v?.toLowerCase().includes(like)),
    )
    .sort((a, b) => b.at - a.at);
}

export interface OwedReagent {
  id: string;
  resultId: string;
  worksheetCode: string;
  /** The worksheet's name, e.g. HbA1c. */
  testName: string;
  /** The result's IN; null on a control row. */
  invoiceNumber: string | null;
  usedOn: string;
  itemTypeId: string;
  name: string;
  unit: string;
  quantity: number;
  /** In-date stock at the location now. */
  onHand: number;
}

/** What saved results at a location still owe the shelf, one line per result and reagent, oldest result first. */
export async function listOwedReagents(locationId: string, day: string, conn: DbOrTx = db()): Promise<OwedReagent[]> {
  const open = await conn
    .select({
      id: reagentShortfalls.id,
      resultId: reagentShortfalls.resultId,
      worksheetCode: worksheetResults.worksheetCode,
      definedName: worksheetDefinitions.name,
      invoiceNumber: worksheetResults.invoiceNumber,
      itemTypeId: reagentShortfalls.itemTypeId,
      name: itemTypes.name,
      unit: itemTypes.unitOfMeasure,
      testsPerUnit: itemTypes.testsPerUnit,
      quantity: reagentShortfalls.quantity,
      usedOn: reagentShortfalls.usedOn,
    })
    .from(reagentShortfalls)
    .innerJoin(itemTypes, eq(itemTypes.id, reagentShortfalls.itemTypeId))
    .innerJoin(worksheetResults, eq(worksheetResults.id, reagentShortfalls.resultId))
    .leftJoin(worksheetDefinitions, eq(worksheetDefinitions.code, worksheetResults.worksheetCode))
    .where(and(eq(reagentShortfalls.locationId, locationId), isNull(reagentShortfalls.settledAt)))
    .orderBy(asc(reagentShortfalls.createdAt), asc(itemTypes.name));

  const stock = new Map<string, number>();
  for (const line of open) {
    if (stock.has(line.itemTypeId)) continue;
    if (line.testsPerUnit !== null) {
      const { loose, sealed } = await testStock(conn, line.itemTypeId, locationId, day);
      stock.set(line.itemTypeId, loose + sealed * line.testsPerUnit);
      continue;
    }
    const [held] = await conn.execute<{ on_hand: string | number | null }>(sql`
      select sum(greatest(s.on_hand, 0)) as on_hand from (
        select b.id, sum(q.on_hand) as on_hand
        from consumables.v_quantity_balance q
        join consumables.batches b on b.id = q.batch_id
        where b.item_type_id = ${line.itemTypeId} and q.location_id = ${locationId}
          and (b.expiry_date is null or b.expiry_date >= ${day}::date)
        group by b.id
      ) s
    `);
    stock.set(line.itemTypeId, roundQuantity(Number(held?.on_hand ?? 0)));
  }
  return open.map(({ definedName, testsPerUnit, ...o }) => ({
    ...o,
    unit: testsPerUnit === null ? o.unit : "tests",
    testName: findWorksheet(o.worksheetCode)?.name ?? definedName ?? o.worksheetCode,
    onHand: stock.get(o.itemTypeId) ?? 0,
  }));
}

/**
 * Settles the ticked shortfalls at a location. DEDUCT takes what the shelf holds, oldest result first, and leaves the
 * rest open. DISMISS closes them without moving stock (a stock count already covers them).
 */
export async function settleOwedReagents(
  args: { ids: string[]; locationId: string; how: "DEDUCT" | "DISMISS"; userId: string; day: string; containerCodes?: string[] },
  conn: DbOrTx = db(),
): Promise<void> {
  if (args.ids.length === 0) return;
  await conn.transaction(async (tx) => {
    const open = await tx
      .select()
      .from(reagentShortfalls)
      .where(
        and(
          inArray(reagentShortfalls.id, args.ids),
          eq(reagentShortfalls.locationId, args.locationId),
          isNull(reagentShortfalls.settledAt),
        ),
      )
      // Items in the same order as a save, so the two lock batches alike.
      .orderBy(asc(reagentShortfalls.itemTypeId), asc(reagentShortfalls.createdAt))
      // Two people pressing at once must not deduct twice.
      .for("update");
    const names = new Map(
      (open.length === 0
        ? []
        : await tx
            .select({ id: itemTypes.id, name: itemTypes.name })
            .from(itemTypes)
            .where(inArray(itemTypes.id, open.map((o) => o.itemTypeId)))
      ).map((i) => [i.id, i.name]),
    );
    // One queue of scanned bottle labels per item.
    const queues = await queuesByItem(tx, args.how === "DEDUCT" ? (args.containerCodes ?? []) : [], new Set(names.keys()));
    for (const o of open) {
      const done = { settledAt: new Date(), settledBy: args.userId };
      if (args.how === "DISMISS") {
        await tx.update(reagentShortfalls).set({ ...done, settledHow: "DISMISSED" }).where(eq(reagentShortfalls.id, o.id));
        continue;
      }
      const taken = await takeFromShelf(tx, {
        itemTypeId: o.itemTypeId,
        itemName: names.get(o.itemTypeId) ?? "reagent",
        queue: queues.get(o.itemTypeId) ?? { codes: [], next: 0 },
        quantity: o.quantity,
        locationId: o.locationId,
        resultId: o.resultId,
        userId: args.userId,
        day: args.day,
        usedOn: o.usedOn,
      });
      if (!taken.taken) continue;
      await appendEvents(tx, taken.rows);
      await tx
        .update(reagentShortfalls)
        .set(taken.remaining > 0 ? { quantity: taken.remaining } : { ...done, settledHow: "DEDUCTED" })
        .where(eq(reagentShortfalls.id, o.id));
    }
    refuseUnusedLabels(queues);
  });
}

/** Puts back what a voided result took. Safe only once per result: the caller refuses to void a voided row. */
export async function returnReagents(tx: Tx, args: { resultId: string; userId: string; day: string }): Promise<void> {
  await tx
    .update(reagentShortfalls)
    .set({ settledAt: new Date(), settledBy: args.userId, settledHow: "VOIDED" })
    .where(and(eq(reagentShortfalls.resultId, args.resultId), isNull(reagentShortfalls.settledAt)));
  const used = await tx
    .select({
      batchId: events.batchId,
      quantity: events.quantity,
      pieces: events.pieces,
      locationId: events.locationId,
      packCode: sql<string | null>`${events.payload} ->> 'packCode'`,
    })
    .from(events)
    .where(and(eq(events.type, "USED"), sql`${events.payload} ->> 'resultId' = ${args.resultId}`));
  for (const u of used) {
    if (!u.packCode) continue;
    if (u.pieces === 0) {
      await returnToBottle(tx, u.packCode, u.quantity);
      continue;
    }
    // The bottle stays opened even if this fills it again: the ledger has it as opened.
    await tx
      .update(packs)
      .set({ piecesRemaining: sql`least(${packs.piecesRemaining} + ${u.pieces}, ${packs.piecesPerPack})`, openedAt: sql`coalesce(${packs.openedAt}, now())` })
      .where(eq(packs.code, u.packCode));
  }
  await appendEvents(
    tx,
    used.map((u) => ({
      id: randomUUID(),
      unitId: null,
      batchId: u.batchId,
      // The ledger does not allow negative pieces, so tests come back as an adjustment that adds them.
      quantity: u.pieces > 0 ? 0 : -u.quantity,
      pieces: u.pieces,
      type: u.pieces > 0 ? ("ADJUSTED" as const) : ("USED" as const),
      locationId: u.locationId,
      userId: args.userId,
      occurredAt: new Date(),
      payload: { source: "RESULT", usedOn: args.day, resultId: args.resultId, reversal: true },
    })),
  );
}

import "server-only";
import { and, asc, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { DbOrTx } from "../audit/events";
import { db } from "../db/client";
import { batches, cartons, deliveries, events, itemTypes, locations, packs, users } from "../db/schema";
import { generateDeliveryCode, parseDeliveryCode } from "../../lib/serial";
import { NotFoundError, ValidationError } from "../domain/errors";
import { PAGE_SIZE, pageInfo, type Paged } from "../../lib/pagination";

// A delivery is everything that arrived from one supplier together. It owns the code you quote for the whole
// delivery; each item line stays a batch (own lot, expiry, quantity, label) that points back at it.
// The caller checks `stock_in` and that the person may use the location.

/** A list's location filter: undefined is every location, null is none. */
type Scope = string | null | undefined;

const deliveredTo = (scope: Scope) =>
  scope === undefined ? undefined : scope === null ? sql`false` : eq(deliveries.locationId, scope);

/** What the delivery list's search box and filters ask for. Days are yyyy-mm-dd and both ends are included. */
export interface DeliveryFilter {
  /** Part of the delivery code, the supplier or the reference. */
  search?: string;
  supplier?: string;
  from?: string;
  to?: string;
}

function startOfDay(day: string | undefined, addDays = 0): Date | undefined {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const d = new Date(`${day}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  d.setDate(d.getDate() + addDays);
  return d;
}

function deliveriesWhere(scope: Scope, filter: DeliveryFilter) {
  const text = filter.search?.trim();
  // % and _ are typed as ordinary characters, not as wildcards.
  const like = text ? `%${text.replace(/[\\%_]/g, "\\$&")}%` : undefined;
  const from = startOfDay(filter.from);
  const before = startOfDay(filter.to, 1);
  return and(
    deliveredTo(scope),
    like ? or(ilike(deliveries.code, like), ilike(deliveries.supplier, like), ilike(deliveries.reference, like)) : undefined,
    filter.supplier ? eq(deliveries.supplier, filter.supplier) : undefined,
    from ? gte(deliveries.receivedAt, from) : undefined,
    before ? lt(deliveries.receivedAt, before) : undefined,
  );
}

/** Every supplier named on a delivery the person can see, A to Z, for the filter's list. */
export async function listDeliverySuppliers(scope?: Scope, conn: DbOrTx = db()): Promise<string[]> {
  const rows = await conn
    .selectDistinct({ supplier: deliveries.supplier })
    .from(deliveries)
    .where(and(deliveredTo(scope), isNotNull(deliveries.supplier)))
    .orderBy(asc(deliveries.supplier));
  return rows.flatMap((r) => (r.supplier ? [r.supplier] : []));
}

// A batch with no delivery has no location of its own: the STOCKED event says where it was received.
const batchReceivedAt = (scope: Scope) =>
  scope === undefined
    ? undefined
    : scope === null
      ? sql`false`
      : sql`exists (select 1 from ${events} where ${events.batchId} = ${batches.id} and ${events.type} = 'STOCKED' and ${events.locationId} = ${scope})`;

/** The store a batch was received into, or null when the code is unknown. */
export async function getBatchReceivedLocationId(batchCode: string, conn: DbOrTx = db()): Promise<string | null> {
  const [row] = await conn
    .select({ locationId: events.locationId })
    .from(events)
    .innerJoin(batches, eq(batches.id, events.batchId))
    .where(and(eq(batches.code, batchCode), eq(events.type, "STOCKED")))
    .limit(1);
  return row?.locationId ?? null;
}

/** Creates the delivery record. Call it inside the same transaction that stocks in the lines. */
export async function createDelivery(
  input: { supplier?: string | null; locationId: string; userId: string; reference?: string | null },
  conn: DbOrTx,
) {
  const [location] = await conn.select().from(locations).where(eq(locations.id, input.locationId));
  if (!location || !location.active) throw new NotFoundError("Location");
  if (location.type !== "STORE") throw new ValidationError("Stock can only be received into a store location");

  const [row] = await conn
    .insert(deliveries)
    .values({
      code: generateDeliveryCode(),
      supplier: input.supplier ?? null,
      locationId: input.locationId,
      reference: input.reference ?? null,
      receivedBy: input.userId,
    })
    .returning();
  return row;
}

export interface DeliveryLine {
  batchCode: string;
  itemName: string;
  trackingMode: "SERIAL" | "QUANTITY";
  unit: string;
  quantity: number;
  lotNo: string | null;
  expiryDate: string | null;
  /** Carton labels (CN...) made for this line. Zero for a line not counted in cartons. */
  cartonCount: number;
  /** Pack and roll labels (PK...) made for this line. Zero when the item has no pack level. */
  packCount: number;
}

export interface DeliverySummary {
  code: string;
  supplier: string | null;
  reference: string | null;
  receivedAt: Date;
  locationName: string;
  itemCount: number;
  /** Item names, alphabetical, one per line, for the hover text on the delivery list. */
  itemNames: string;
}

/** One page of deliveries, newest first, with how many item lines each one has. */
export async function listDeliveriesPage(
  page: number,
  scope?: Scope,
  conn: DbOrTx = db(),
  filter: DeliveryFilter = {},
): Promise<Paged<DeliverySummary>> {
  const [{ total }] = await conn
    .select({ total: sql<number>`count(*)::int` })
    .from(deliveries)
    .where(deliveriesWhere(scope, filter));
  const info = pageInfo(page, total);
  const rows = await listRecentDeliveries(info.pageSize, conn, info.offset, scope, filter);
  return { ...info, rows };
}

/** The most recent deliveries, newest first, with how many item lines each one has. */
export async function listRecentDeliveries(
  limit = PAGE_SIZE,
  conn: DbOrTx = db(),
  offset = 0,
  scope?: Scope,
  filter: DeliveryFilter = {},
): Promise<DeliverySummary[]> {
  const rows = await conn
    .select({
      code: deliveries.code,
      supplier: deliveries.supplier,
      reference: deliveries.reference,
      receivedAt: deliveries.receivedAt,
      locationName: locations.name,
      itemCount: sql<number>`count(${batches.id})::int`,
      itemNames: sql<string | null>`string_agg(${itemTypes.name}, chr(10) order by ${itemTypes.name})`,
    })
    .from(deliveries)
    .innerJoin(locations, eq(locations.id, deliveries.locationId))
    .leftJoin(batches, eq(batches.deliveryId, deliveries.id))
    .leftJoin(itemTypes, eq(itemTypes.id, batches.itemTypeId))
    .where(deliveriesWhere(scope, filter))
    .groupBy(deliveries.id, locations.name)
    .orderBy(desc(deliveries.receivedAt), desc(deliveries.id))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => ({ ...r, itemNames: r.itemNames ?? "" }));
}

/** One page of batches received before deliveries existed. */
export async function listBatchesWithoutDeliveryPage(page: number, scope?: Scope, conn: DbOrTx = db()) {
  const [{ total }] = await conn
    .select({ total: sql<number>`count(*)::int` })
    .from(batches)
    .where(and(isNull(batches.deliveryId), batchReceivedAt(scope)));
  const info = pageInfo(page, total);
  const rows = await listRecentBatchesWithoutDelivery(info.pageSize, conn, info.offset, scope);
  return { ...info, rows };
}

/** Batches received before deliveries existed. They have no DV code, so they keep a link straight to their labels. */
export async function listRecentBatchesWithoutDelivery(
  limit = PAGE_SIZE,
  conn: DbOrTx = db(),
  offset = 0,
  scope?: Scope,
) {
  return conn
    .select({
      code: batches.code,
      quantity: batches.quantity,
      createdAt: batches.createdAt,
      itemName: itemTypes.name,
      trackingMode: itemTypes.trackingMode,
      unit: itemTypes.unitOfMeasure,
    })
    .from(batches)
    .innerJoin(itemTypes, eq(itemTypes.id, batches.itemTypeId))
    .where(and(isNull(batches.deliveryId), batchReceivedAt(scope)))
    .orderBy(desc(batches.createdAt), desc(batches.id))
    .limit(limit)
    .offset(offset);
}

export interface DeliveryView {
  id: string;
  code: string;
  supplier: string | null;
  reference: string | null;
  receivedAt: Date;
  locationId: string;
  locationName: string;
  receivedByName: string;
  lines: DeliveryLine[];
}

/** One delivery with its item lines, or null when the code is malformed or unknown. */
export async function getDeliveryByCode(codeInput: string, conn: DbOrTx = db()): Promise<DeliveryView | null> {
  const code = parseDeliveryCode(codeInput);
  if (!code) return null;

  const [d] = await conn
    .select({
      id: deliveries.id,
      code: deliveries.code,
      supplier: deliveries.supplier,
      reference: deliveries.reference,
      receivedAt: deliveries.receivedAt,
      locationId: deliveries.locationId,
      locationName: locations.name,
      receivedByName: users.name,
    })
    .from(deliveries)
    .innerJoin(locations, eq(locations.id, deliveries.locationId))
    .innerJoin(users, eq(users.id, deliveries.receivedBy))
    .where(eq(deliveries.code, code));
  if (!d) return null;

  const lines = await conn
    .select({
      batchCode: batches.code,
      itemName: itemTypes.name,
      trackingMode: itemTypes.trackingMode,
      unit: itemTypes.unitOfMeasure,
      quantity: batches.quantity,
      lotNo: batches.lotNo,
      expiryDate: batches.expiryDate,
      cartonCount: sql<number>`(select count(*)::int from ${cartons} where ${cartons.batchId} = ${batches.id})`,
      packCount: sql<number>`(select count(*)::int from ${packs} where ${packs.batchId} = ${batches.id})`,
    })
    .from(batches)
    .innerJoin(itemTypes, eq(itemTypes.id, batches.itemTypeId))
    .where(eq(batches.deliveryId, d.id))
    .orderBy(asc(itemTypes.name), asc(batches.code));

  return { ...d, lines };
}

import "server-only";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import type { DbOrTx } from "../audit/events";
import { batches, events, itemTypes, locations, stockRequests, transfers, units, users } from "../db/schema";
import { can } from "../auth/permissions";
import type { Session } from "../auth/session";
import { reportScope } from "../domain/location-access";
import type { EventType } from "../domain/types";
import { formatQuantity } from "../../lib/units";

// The notification bell. Nothing is written when something happens: the list is worked out from the records the app
// already keeps (the events ledger, stock requests and transfers), so every action that is recorded there shows up,
// including ones added later. What is stored is only what has been read: users.notifications_seen_at (the last "Mark all
// as read") and users.notifications_read_ids (lines opened one by one since).

/** How far back the bell looks. */
const WINDOW_DAYS = 14;
/** How many items the bell lists. */
const LIST_SIZE = 30;
/** How many rows each source contributes before they are merged. */
const PER_SOURCE = 40;

/** How many opened lines are remembered. Far more than the bell lists, so a listed one is never forgotten. */
const READ_KEPT = 200;

export interface Notification {
  /** Stable, for React keys. */
  id: string;
  /** ISO time the thing happened. */
  at: string;
  text: string;
  /** The page it is about. Always a /store, /reports or /lab address; the layout moves Outlet staff to /outlet. */
  href: string;
  /** "warn" for things that went wrong or need a look (rejections, discrepancies, missing stock). */
  tone: "info" | "warn";
  /** Not opened yet, and newer than the last "Mark all as read". */
  unread: boolean;
}

type Item = Omit<Notification, "unread"> & { actorId: string | null };

const part = encodeURIComponent;

// --- the events ledger: stock movements ---------------------------------------------

const EVENT_VERB: Record<EventType, string> = {
  STOCKED: "stocked in",
  DISPATCHED: "dispatched",
  RECEIVED: "received",
  ISSUED: "issued",
  USED: "recorded as used",
  RETURNED: "returned",
  RETURNED_UNUSED: "returned unused",
  VOIDED: "voided",
  WASTED: "wasted",
  ADJUSTED: "adjusted after a count:",
  MISSING_IN_TRANSIT: "marked missing in transit:",
  FOUND: "found",
  WRITTEN_OFF: "wrote off",
  OPENED: "opened",
  CONVERTED_OUT: "used in a conversion:",
  CONVERTED_IN: "made in a conversion:",
  CONVERTED_OUT_VOIDED: "put back after voiding a conversion:",
  CONVERTED_IN_VOIDED: "took off the shelf after voiding a conversion:",
};

const WARN_EVENTS = new Set<EventType>(["MISSING_IN_TRANSIT", "WASTED", "WRITTEN_OFF", "VOIDED"]);

interface EventRow {
  type: EventType;
  userId: string;
  userName: string;
  locationName: string;
  itemName: string | null;
  batchCode: string | null;
  transferCode: string | null;
  serial: string | null;
  count: number;
  total: string | null;
  at: string;
}

function eventHref(e: EventRow, canDispatch: boolean): string {
  switch (e.type) {
    case "STOCKED":
      return e.batchCode ? `/store/stock-in/${part(e.batchCode)}` : "/store/stock";
    case "MISSING_IN_TRANSIT":
    case "FOUND":
    case "WRITTEN_OFF":
      return e.transferCode ? `/store/${canDispatch ? "transfers" : "receive"}/${part(e.transferCode)}` : "/store/stock";
    case "CONVERTED_OUT":
    case "CONVERTED_IN":
    case "CONVERTED_OUT_VOIDED":
    case "CONVERTED_IN_VOIDED":
      return "/lab/conversion";
    case "USED":
      return "/lab/usage/used";
    case "ADJUSTED":
      return "/store/stock";
    default:
      if (e.serial) return `/reports/bottle/${part(e.serial)}`;
      if (e.batchCode) return `/reports/batch/${part(e.batchCode)}`;
      return "/store/stock";
  }
}

function eventItem(e: EventRow): Item {
  const total = e.total === null ? 0 : Number(e.total);
  const amount = e.count > 1 ? String(e.count) : total > 0 && total !== 1 ? formatQuantity(total) : "";
  const item = e.itemName ?? "an item";
  const what = amount ? `${amount} × ${item}` : item;
  return {
    id: `e:${e.type}:${e.userId}:${e.at}:${e.batchCode ?? ""}:${e.itemName ?? ""}`,
    at: new Date(e.at).toISOString(),
    text: `${e.userName} ${EVENT_VERB[e.type]} ${what} at ${e.locationName}`,
    href: "",
    tone: WARN_EVENTS.has(e.type) ? "warn" : "info",
    actorId: e.userId,
  };
}

async function eventItems(me: Session, scope: string[], since: Date, conn: DbOrTx): Promise<Item[]> {
  const canDispatch = can(me.role, "dispatch");
  const minute = sql`date_trunc('minute', ${events.recordedAt})`;
  const rows = await conn
    .select({
      type: events.type,
      userId: events.userId,
      userName: users.name,
      locationName: locations.name,
      itemName: itemTypes.name,
      batchCode: batches.code,
      transferCode: transfers.code,
      serial: sql<string | null>`min(${units.serial})`,
      count: sql<number>`count(*)::int`,
      total: sql<string | null>`sum(${events.quantity})`,
      at: sql<string>`to_char(max(${events.recordedAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    })
    .from(events)
    .innerJoin(locations, eq(locations.id, events.locationId))
    .innerJoin(users, eq(users.id, events.userId))
    .leftJoin(units, eq(units.id, events.unitId))
    .leftJoin(batches, eq(batches.id, sql`coalesce(${events.batchId}, ${units.batchId})`))
    .leftJoin(itemTypes, eq(itemTypes.id, sql`coalesce(${units.itemTypeId}, ${batches.itemTypeId})`))
    .leftJoin(transfers, eq(transfers.id, events.transferId))
    .where(
      and(
        inArray(events.locationId, scope),
        ne(events.userId, me.userId),
        gt(events.recordedAt, since),
        // What a transfer's dispatch and receipt moved is told by the transfer's own notifications, not once per item.
        or(isNull(events.transferId), inArray(events.type, ["MISSING_IN_TRANSIT", "FOUND", "WRITTEN_OFF"])),
      ),
    )
    // One notification per person, action, item and minute: a scan session of 40 bottles is one line, not forty.
    .groupBy(events.type, events.userId, users.name, locations.name, itemTypes.name, batches.code, transfers.code, minute)
    .orderBy(desc(sql`max(${events.recordedAt})`))
    .limit(PER_SOURCE);

  return rows.map((r) => ({ ...eventItem(r as EventRow), href: eventHref(r as EventRow, canDispatch) }));
}

// --- transfers ----------------------------------------------------------------------

async function transferItems(me: Session, scope: string[], since: Date, conn: DbOrTx): Promise<Item[]> {
  const fromLoc = alias(locations, "from_loc");
  const toLoc = alias(locations, "to_loc");
  const dispatcher = alias(users, "dispatcher");
  const receiver = alias(users, "receiver");
  const closer = alias(users, "closer");
  const latest = sql`greatest(${transfers.dispatchedAt}, ${transfers.receiptStartedAt}, ${transfers.receiptClosedAt})`;

  const rows = await conn
    .select({
      code: transfers.code,
      status: transfers.status,
      toId: transfers.toLocationId,
      fromName: fromLoc.name,
      toName: toLoc.name,
      dispatchedAt: transfers.dispatchedAt,
      dispatchedBy: transfers.dispatchedBy,
      dispatcherName: dispatcher.name,
      receiptStartedAt: transfers.receiptStartedAt,
      receiptStartedBy: transfers.receiptStartedBy,
      receiverName: receiver.name,
      receiptClosedAt: transfers.receiptClosedAt,
      receiptClosedBy: transfers.receiptClosedBy,
      closerName: closer.name,
    })
    .from(transfers)
    .innerJoin(fromLoc, eq(fromLoc.id, transfers.fromLocationId))
    .innerJoin(toLoc, eq(toLoc.id, transfers.toLocationId))
    .leftJoin(dispatcher, eq(dispatcher.id, transfers.dispatchedBy))
    .leftJoin(receiver, eq(receiver.id, transfers.receiptStartedBy))
    .leftJoin(closer, eq(closer.id, transfers.receiptClosedBy))
    .where(
      and(
        or(inArray(transfers.fromLocationId, scope), inArray(transfers.toLocationId, scope)),
        or(
          gt(transfers.dispatchedAt, since),
          gt(transfers.receiptStartedAt, since),
          gt(transfers.receiptClosedAt, since),
        ),
      ),
    )
    .orderBy(desc(latest))
    .limit(PER_SOURCE);

  const canDispatch = can(me.role, "dispatch");
  const out: Item[] = [];
  for (const t of rows) {
    const code = t.code;
    // Someone at the receiving end opens the receive page while stock is still on its way; everyone else the transfer.
    const arriving = scope.includes(t.toId) && (t.status === "DISPATCHED" || t.status === "RECEIVING");
    const href = arriving || !canDispatch ? `/store/receive/${part(code)}` : `/store/transfers/${part(code)}`;
    if (t.dispatchedAt && t.dispatchedAt > since) {
      out.push({
        id: `t:${code}:dispatched`,
        at: t.dispatchedAt.toISOString(),
        text: `${t.dispatcherName ?? "The store"} dispatched transfer ${code} from ${t.fromName} to ${t.toName}`,
        href,
        tone: "info",
        actorId: t.dispatchedBy,
      });
    }
    if (t.receiptStartedAt && t.receiptStartedAt > since) {
      out.push({
        id: `t:${code}:receiving`,
        at: t.receiptStartedAt.toISOString(),
        text: `${t.receiverName ?? "Someone"} started receiving transfer ${code} at ${t.toName}`,
        href,
        tone: "info",
        actorId: t.receiptStartedBy,
      });
    }
    if (t.receiptClosedAt && t.receiptClosedAt > since) {
      const short = t.status === "RECEIVED_WITH_DISCREPANCY";
      out.push({
        id: `t:${code}:closed`,
        at: t.receiptClosedAt.toISOString(),
        text: `${t.closerName ?? "Someone"} finished receiving transfer ${code} at ${t.toName}${short ? " with a discrepancy" : ""}`,
        href,
        tone: short ? "warn" : "info",
        actorId: t.receiptClosedBy,
      });
    }
  }
  return out;
}

// --- stock requests -----------------------------------------------------------------

async function requestItems(scope: string[], since: Date, conn: DbOrTx): Promise<Item[]> {
  const askLoc = alias(locations, "ask_loc");
  const storeLoc = alias(locations, "store_loc");
  const requester = alias(users, "requester");
  const reviewer = alias(users, "reviewer");

  const rows = await conn
    .select({
      code: stockRequests.code,
      status: stockRequests.status,
      askName: askLoc.name,
      storeName: storeLoc.name,
      requestedBy: stockRequests.requestedBy,
      requesterName: requester.name,
      submittedAt: stockRequests.submittedAt,
      reviewedBy: stockRequests.reviewedBy,
      reviewerName: reviewer.name,
      reviewedAt: stockRequests.reviewedAt,
      updatedAt: stockRequests.updatedAt,
    })
    .from(stockRequests)
    .innerJoin(askLoc, eq(askLoc.id, stockRequests.requestingLocationId))
    .innerJoin(storeLoc, eq(storeLoc.id, stockRequests.storeLocationId))
    .innerJoin(requester, eq(requester.id, stockRequests.requestedBy))
    .leftJoin(reviewer, eq(reviewer.id, stockRequests.reviewedBy))
    .where(
      and(
        ne(stockRequests.status, "DRAFT"),
        or(inArray(stockRequests.requestingLocationId, scope), inArray(stockRequests.storeLocationId, scope)),
        or(gt(stockRequests.submittedAt, since), gt(stockRequests.reviewedAt, since)),
      ),
    )
    .orderBy(desc(sql`coalesce(${stockRequests.reviewedAt}, ${stockRequests.submittedAt})`))
    .limit(PER_SOURCE);

  const out: Item[] = [];
  for (const r of rows) {
    const href = `/store/requests/${part(r.code)}`;
    if (r.submittedAt && r.submittedAt > since) {
      out.push({
        id: `r:${r.code}:sent`,
        at: r.submittedAt.toISOString(),
        text: `${r.requesterName} at ${r.askName} sent request ${r.code} to ${r.storeName}`,
        href,
        tone: "info",
        actorId: r.requestedBy,
      });
    }
    if (r.reviewedAt && r.reviewedAt > since) {
      const rejected = r.status === "REJECTED";
      out.push({
        id: `r:${r.code}:reviewed`,
        at: r.reviewedAt.toISOString(),
        text: `${r.reviewerName ?? r.storeName} ${rejected ? "rejected" : "approved"} request ${r.code} from ${r.askName}`,
        href,
        tone: rejected ? "warn" : "info",
        actorId: r.reviewedBy,
      });
    }
    // A request has no withdrawn time of its own; a withdrawn request is not touched again, so its last update is it.
    if (r.status === "CANCELLED" && r.submittedAt && r.updatedAt > since) {
      out.push({
        id: `r:${r.code}:withdrawn`,
        at: r.updatedAt.toISOString(),
        text: `${r.requesterName} at ${r.askName} withdrew request ${r.code}`,
        href,
        tone: "warn",
        actorId: r.requestedBy,
      });
    }
  }
  return out;
}

// --- the bell -----------------------------------------------------------------------

/**
 * What the bell shows: recent activity at the place the person works (everywhere, for supervisors, admins and
 * auditors), newest first, without their own actions. `unread` counts the listed lines not yet read.
 */
export async function getNotifications(
  session: Session,
  conn: DbOrTx = db(),
): Promise<{ items: Notification[]; unread: number }> {
  const scope = reportScope(session);
  // Someone with no location to work at has nothing to be told about.
  if (scope && scope.length === 0) return { items: [], unread: 0 };

  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 3600 * 1000);
  const [seen] = await conn
    .select({ at: users.notificationsSeenAt, readIds: users.notificationsReadIds })
    .from(users)
    .where(eq(users.id, session.userId));
  const seenAt = seen?.at ?? new Date();
  const readIds = new Set(seen?.readIds ?? []);

  // `undefined` means every location: look the ids up once so the three sources share one filter.
  const places = scope ?? (await conn.select({ id: locations.id }).from(locations)).map((l) => l.id);

  const [fromEvents, fromTransfers, fromRequests] = await Promise.all([
    eventItems(session, places, since, conn),
    transferItems(session, places, since, conn),
    requestItems(places, since, conn),
  ]);

  const all = [...fromEvents, ...fromTransfers, ...fromRequests]
    .filter((i) => i.actorId !== session.userId)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, LIST_SIZE);

  const listed = all.map((i) => ({
    id: i.id,
    at: i.at,
    text: i.text,
    href: i.href,
    tone: i.tone,
    unread: new Date(i.at) > seenAt && !readIds.has(i.id),
  }));
  return { items: listed, unread: listed.filter((i) => i.unread).length };
}

/** "Mark all as read": everything up to now counts as read. */
export async function markNotificationsSeen(userId: string, conn: DbOrTx = db()): Promise<void> {
  await conn.update(users).set({ notificationsSeenAt: new Date(), notificationsReadIds: [] }).where(eq(users.id, userId));
}

/** The person opened one line. Added in the database, so two opened at once are both kept. */
export async function markNotificationRead(userId: string, id: string, conn: DbOrTx = db()): Promise<void> {
  await conn
    .update(users)
    .set({
      notificationsReadIds: sql`(array_append(array_remove(${users.notificationsReadIds}, ${id}::text), ${id}::text))[greatest(1, cardinality(array_remove(${users.notificationsReadIds}, ${id}::text)) + 2 - ${READ_KEPT}::int):]`,
    })
    .where(eq(users.id, userId));
}

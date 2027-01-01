import "server-only";
import { sql } from "drizzle-orm";
import { db } from "../db/client";
import { NotFoundError, ValidationError } from "../domain/errors";
import { resolveWorkLocation } from "../domain/issue-rules";
import type { Actor } from "../domain/types";
import { acceptsDecimals, formatQuantity, roundQuantity } from "../../lib/units";
import { USAGE_REASONS } from "../../lib/usage-reasons";
import { findWorksheet } from "../../lib/worksheets";

/** Changes a batch's expiry date (shared by every location holding it) and logs who, when and why. Callers check count_stock. */
export async function updateBatchExpiry(input: { batchId: string; locationId?: string; expiry: string; reason: string }, actor: Actor) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new ValidationError("Give a reason (3 to 500 characters)");
  const parsed = new Date(`${input.expiry}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expiry) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input.expiry) {
    throw new ValidationError("Choose a valid expiry date");
  }
  const locationId = resolveWorkLocation(actor, input.locationId);

  await db().transaction(async (tx) => {
    const [batch] = await tx.execute<{ old: string | null }>(sql`
      select expiry_date::text as old from consumables.batches
      where id = ${input.batchId}
        and exists (select 1 from consumables.events e where e.batch_id = ${input.batchId} and e.location_id = ${locationId})
      for update
    `);
    if (!batch) throw new NotFoundError("Batch");
    if (batch.old === input.expiry) throw new ValidationError("That is already the expiry date");
    await tx.execute(sql`update consumables.batches set expiry_date = ${input.expiry} where id = ${input.batchId}`);
    await tx.execute(sql`
      insert into consumables.batch_expiry_changes (batch_id, location_id, user_id, old_expiry, new_expiry, reason)
      values (${input.batchId}, ${locationId}, ${actor.userId}, ${batch.old}, ${input.expiry}, ${reason})
    `);
  });
}

export interface HistoryRow {
  [key: string]: unknown;
  at: string;
  type: string;
  change: string;
  reason: string | null;
  staff: string | null;
  /** For an entry saved as several movements: what each part of the total was. */
  parts?: string[];
  /** What a Used for test entry was for. Null on every other movement. */
  usage?: {
    usedOn: string | null;
    section: string | null;
    /** "Patient test" or the reason, for a reagent counted in tests. Null for other items. */
    usedFor: string | null;
    note: string | null;
    label: string | null;
    /** Set when the stock came off on saving a worksheet result. */
    worksheet?: string | null;
    invoiceNumber?: string | null;
  } | null;
}

/**
 * Every movement of a serialized item's units at one location, newest first. Units moved together (same minute, kind,
 * person, batch and note) are one line with their count, so a delivery of 100 tubes does not read as 100 lines.
 */
export async function getSerialItemHistory(itemCode: string, locationId: string) {
  const rows = await db().execute<{ at: string; type: string; units: number; batch: string; reason: string | null; staff: string | null }>(sql`
    select to_char(date_trunc('minute', e.occurred_at) at time zone 'Africa/Lagos', 'DD Mon YYYY, HH24:MI') as at,
      e.type::text as type, count(*)::int as units, b.code as batch, e.note as reason, u.name as staff
    from consumables.events e
    join consumables.units un on un.id = e.unit_id
    join consumables.batches b on b.id = un.batch_id
    join consumables.item_types it on it.id = b.item_type_id
    left join consumables.users u on u.id = e.user_id
    where it.code = ${itemCode} and e.location_id = ${locationId}
    group by date_trunc('minute', e.occurred_at), e.type, b.code, e.note, u.id, u.name
    order by date_trunc('minute', e.occurred_at) desc
    limit 200
  `);
  return [...rows];
}

/** A figure in the history with what it counts: "1 bottle", "2 tests", "0.5 mL". */
function worded(n: number, unit: string): string {
  // A measured unit (mL and so on) is written as it is.
  if (acceptsDecimals(unit)) return `${formatQuantity(n)} ${unit}`;
  const word = unit.toLowerCase().replace(/(?<=x)es$|(?<!x|e)s$|(?<=piece)s$/, "");
  return `${formatQuantity(n)} ${n === 1 ? word : word.endsWith("x") ? `${word}es` : `${word}s`}`;
}

/** One batch at one location: its details, and every movement and expiry change, newest first. */
export async function getBatchDetail(batchCode: string, locationId: string) {
  const [batch] = await db().execute<{ id: string; code: string; expiry: string | null; item: string; item_code: string; unit: string; pack_size: number; tests_per_unit: number | null; on_hand: number; loose: number }>(sql`
    select b.id, b.code, b.expiry_date::text as expiry, it.name as item, it.code as item_code, it.unit_of_measure as unit, it.pack_size, it.tests_per_unit,
      coalesce((select on_hand from consumables.v_quantity_balance where location_id = ${locationId} and batch_id = b.id), 0)::double precision as on_hand,
      coalesce((select loose from consumables.v_loose_pieces where location_id = ${locationId} and batch_id = b.id), 0)::float8 as loose
    from consumables.batches b join consumables.item_types it on it.id = b.item_type_id
    where b.code = ${batchCode} and it.tracking_mode = 'QUANTITY'
  `);
  if (!batch) return null;

  const history = await db().execute<HistoryRow & { sign: string; quantity: number; pieces: number; payload: Record<string, string | boolean | undefined> | null; worksheet_code: string | null; worksheet_name: string | null; invoice_number: string | null; moment: string }>(sql`
    select h.at::text as moment, to_char(h.at at time zone 'Africa/Lagos', 'DD Mon YYYY, HH24:MI') as at, h.type, h.change, h.sign, h.quantity, h.pieces, h.reason, h.payload, u.name as staff,
      wr.worksheet_code, wd.name as worksheet_name, wr.invoice_number
    from (
      select e.occurred_at as at, e.type::text as type, e.note as reason, e.user_id,
        null::text as change,
        case
          when e.type::text in ('DISPATCHED', 'ISSUED', 'USED', 'OPENED', 'CONVERTED_OUT', 'CONVERTED_IN_VOIDED')
            or (e.type::text = 'WASTED' and coalesce(e.payload ->> 'source', '') <> 'RETURN')
            or e.payload ->> 'piecesDirection' = 'REMOVE' then '-'
          when e.type::text in ('STOCKED', 'RECEIVED', 'FOUND', 'RETURNED_UNUSED', 'ADJUSTED', 'CONVERTED_IN', 'CONVERTED_OUT_VOIDED') and e.quantity >= 0 then '+'
          else ''
        end as sign,
        coalesce(e.quantity, 0)::float8 as quantity,
        coalesce(e.pieces, 0)::float8 as pieces,
        e.payload::jsonb as payload
      from consumables.events e
      where e.batch_id = ${batch.id} and e.location_id = ${locationId} and e.unit_id is null
      union all
      select c.changed_at, 'EXPIRY_CHANGED', c.reason, c.user_id, coalesce(c.old_expiry::text, 'none') || ' to ' || c.new_expiry::text, '', 0, 0, null::jsonb      from consumables.batch_expiry_changes c
      where c.batch_id = ${batch.id}
    ) h
    left join consumables.users u on u.id = h.user_id
    left join consumables.worksheet_results wr on wr.id::text = h.payload ->> 'resultId'
    left join consumables.worksheet_definitions wd on wd.code = wr.worksheet_code
    order by h.at desc
    limit 200
  `);
  // What was used from an open bottle moves no whole bottle, only tests (or pieces), so say which is which.
  const piecesUnit = batch.tests_per_unit === null ? "piece" : "test";
  // One submission is saved as several movements (each reason, and each container it draws from) with the same time.
  // They are shown as one line.
  const groups = new Map<string, { row: HistoryRow; total: number; unit: string; sign: string; parts: Map<string, number>; notes: Set<string>; labels: Set<string> }>();
  const rows: HistoryRow[] = [];
  for (const { sign, quantity, pieces, payload, worksheet_code, worksheet_name, invoice_number, moment, ...row } of history) {
    if (row.change !== null) {
      rows.push(row);
      continue;
    }
    const inPieces = quantity === 0 && pieces !== 0;
    const value = inPieces ? pieces : quantity;
    const unit = inPieces ? piecesUnit : batch.unit;
    const text = (key: string) => (typeof payload?.[key] === "string" ? (payload[key] as string) : null);
    const reason = text("reason");
    const usage =
      payload?.source === "LAB_USAGE"
        ? {
            usedOn: text("usedOn"),
            section: text("section"),
            usedFor:
              payload.kind === "TESTS"
                ? "Patient test"
                : reason
                  ? (USAGE_REASONS.find((r) => r.code === reason)?.label ?? reason)
                  : null,
            note: text("note"),
            label: text("packCode"),
          }
        : payload?.source === "RESULT"
          ? {
              usedOn: text("usedOn"),
              section: null,
              // A voided result puts its stock back under the same source.
              usedFor: payload.reversal ? "Returned, result voided" : invoice_number ? "Patient result" : "Control result",
              note: null,
              label: text("packCode"),
              worksheet: worksheet_code ? (findWorksheet(worksheet_code)?.name ?? worksheet_name ?? worksheet_code) : null,
              invoiceNumber: invoice_number,
            }
          : null;
    const signed = value < 0 ? "-" : sign;
    const line: HistoryRow = { ...row, usage, change: `${signed}${worded(Math.abs(value), unit)}` };
    if (!usage) {
      rows.push(line);
      continue;
    }
    const key = [moment, row.type, row.staff, unit, signed, text("resultId")].join("|");
    let group = groups.get(key);
    if (!group) {
      group = { row: line, total: 0, unit, sign: signed, parts: new Map(), notes: new Set(), labels: new Set() };
      groups.set(key, group);
      rows.push(line);
    }
    group.total = roundQuantity(group.total + Math.abs(value));
    const what = usage.usedFor ?? "";
    group.parts.set(what, roundQuantity((group.parts.get(what) ?? 0) + Math.abs(value)));
    if (usage.note) group.notes.add(usage.note);
    if (usage.label) group.labels.add(usage.label);
  }
  for (const { row, total, unit, sign, parts, notes, labels } of groups.values()) {
    row.change = `${sign}${worded(total, unit)}`;
    // A single use is named in the pop-up; several are listed with their amounts.
    if (parts.size > 1) row.parts = [...parts].map(([what, n]) => `${formatQuantity(n)} ${what}`);
    if (row.usage) {
      row.usage.usedFor = parts.size > 1 ? (row.parts ?? []).join(", ") : row.usage.usedFor;
      row.usage.note = [...notes].join("; ") || null;
      row.usage.label = [...labels].join(", ") || null;
    }
  }
  return { batch, history: rows };
}

import "server-only";
import { sql } from "drizzle-orm";
import { acceptsDecimals, quantityProblem, roundQuantity } from "../../lib/units";
import { db } from "../db/client";
import { NotFoundError, ValidationError } from "../domain/errors";
import { resolveWorkLocation } from "../domain/issue-rules";
import type { Actor } from "../domain/types";

// Each place may set its own reorder level for an item; until it does, the item type's level applies.

export interface ReorderLevelAt {
  itemTypeId: string;
  unit: string;
  /** The level in force at this place. */
  level: number;
  /** The item type's level, used by places that have not set their own. */
  standard: number;
  /** True when this place has set its own. */
  own: boolean;
}

export async function getReorderLevelAt(itemCode: string, locationId: string): Promise<ReorderLevelAt | null> {
  const [row] = await db().execute<{ id: string; unit: string; standard: number; own_level: number | null }>(sql`
    select it.id, it.unit_of_measure as unit, it.reorder_level::double precision as standard,
           lr.reorder_level::double precision as own_level
    from consumables.item_types it
    left join consumables.location_reorder_levels lr on lr.item_type_id = it.id and lr.location_id = ${locationId}::uuid
    where it.code = ${itemCode}
  `);
  if (!row) return null;
  return {
    itemTypeId: row.id,
    unit: row.unit,
    level: row.own_level ?? row.standard,
    standard: row.standard,
    own: row.own_level !== null,
  };
}

/** Sets this place's level, or with null goes back to the item's level. Callers check the permission. */
export async function setReorderLevelAt(
  input: { itemTypeId: string; locationId?: string; level: number | null },
  actor: Actor,
) {
  const locationId = resolveWorkLocation(actor, input.locationId);
  const [item] = await db().execute<{ unit: string }>(sql`
    select unit_of_measure as unit from consumables.item_types where id = ${input.itemTypeId}::uuid
  `);
  if (!item) throw new NotFoundError("Item type");

  if (input.level === null) {
    await db().execute(sql`
      delete from consumables.location_reorder_levels
      where location_id = ${locationId}::uuid and item_type_id = ${input.itemTypeId}::uuid
    `);
    return;
  }

  const level = roundQuantity(input.level);
  if (!Number.isFinite(level) || level > 1_000_000) throw new ValidationError("Reorder level: enter a number up to 1,000,000");
  const problem = quantityProblem(level, acceptsDecimals(item.unit), { allowZero: true });
  if (problem) throw new ValidationError(`Reorder level: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`);

  await db().execute(sql`
    insert into consumables.location_reorder_levels (location_id, item_type_id, reorder_level, updated_by)
    values (${locationId}::uuid, ${input.itemTypeId}::uuid, ${level}, ${actor.userId})
    on conflict (location_id, item_type_id)
    do update set reorder_level = excluded.reorder_level, updated_by = excluded.updated_by, updated_at = now()
  `);
}

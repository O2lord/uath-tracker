import { sql } from "drizzle-orm";
import type { Tx } from "../../server/audit/events";
import { registerRole, scopedRole, type SectionKind } from "../../server/auth/permissions";
import { roles } from "../../server/db/schema";

/**
 * The roles this database really has, by name, and the kind of place each test user works at. Lab, Store and Outlet
 * each work only at their own kind of place; Admin does everything.
 */
const WORKS_AT = { store: "store", lab: "lab", outlet: "outlet", admin: "store" } as const satisfies Record<string, SectionKind>;
export type TestRole = keyof typeof WORKS_AT;

/** A role's row, found by name. */
export async function findRole(tx: Tx, name: string) {
  const [row] = await tx
    .select({ code: roles.code, permissions: roles.permissions })
    .from(roles)
    .where(sql`lower(btrim(${roles.name})) = ${name}`);
  if (!row) throw new Error(`This database has no role named "${name}"`);
  return row;
}

/**
 * `code` goes on the user's row; `actor` is what the services are given, as a signed-in session would hold it, with
 * the permissions ticked for that role in the database. Admin keeps the permissions in code, as it is locked.
 */
export async function useRole(tx: Tx, name: TestRole) {
  const { code, permissions } = await findRole(tx, name);
  if (code !== "ADMIN") registerRole(code, permissions);
  return { code, actor: scopedRole(code, WORKS_AT[name]) };
}

import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db, resetSql } from "../db/client";
import { locations, roles, users } from "../db/schema";
import type { UserRole } from "../domain/types";
import {
  ADMIN_PERMISSIONS,
  can,
  canWorkAtAnyLocation,
  placesAllowing,
  registerRole,
  combineRoles,
  scopedRole,
  sectionKindOf,
  type Permission,
  type SectionKind,
} from "./permissions";
import {
  checkCredentials,
  createSession,
  findSession,
  hashToken,
  revokeSession,
  rotateRefreshToken,
  slideSession,
  type CredentialCheck,
  type SessionKind,
} from "./session-store";
import { REMEMBER_COOKIE, SESSION_COOKIE, sessionCookieOptions } from "../../lib/session-cookies";

// Login and sessions. Staff sign in with their staff ID and password (server/auth/session-store.ts). The browser
// holds a random token in an httpOnly cookie, the Chrome extension sends one as `Authorization: Bearer`, and both
// are looked up in the sessions table, then matched to the person's `users` row for role and active status.
//
// How long they last (see server/env-schema.ts):
//   * web, without "Keep me logged in": 1 hour from signing in;
//   * web, with it: 30 days, pushed forward while in use;
//   * extension: a 1 hour access token, renewed with a refresh token that is replaced each time it is used.

/**
 * Short-lived memory of sessions that were just verified, keyed by the token's hash. Without it every request pays
 * two queries before it does any work.
 *
 * Trade-off: for up to SESSION_CACHE_TTL_MS, an edited role or a changed work location is not noticed by this server
 * process. Signing out clears the entry at once, and so does `forgetSession`, which disabling an account and
 * resetting a password call.
 */
const SESSION_CACHE_TTL_MS = 30_000;
const SESSION_CACHE_MAX = 500;

/**
 * Outage fallback. When the database cannot be reached, a session that was verified within this long is trusted
 * instead of failing the page, so a flaky network does not lock staff out mid-shift. It is only used when the check
 * itself cannot be made. The session's own expiry is still honoured.
 */
const SESSION_STALE_GRACE_MS = 5 * 60_000;

type CachedSession = { session: Session; expires: number; verifiedAt: number; tokenExpiresAt: number };
// Kept on globalThis so a hot reload in development does not empty it.
const globalCache = globalThis as typeof globalThis & { __ctSessionCache?: Map<string, CachedSession> };
const sessionCache = (globalCache.__ctSessionCache ??= new Map<string, CachedSession>());

function cachedSession(key: string): Session | null {
  const hit = sessionCache.get(key);
  if (!hit) return null;
  if (hit.expires > Date.now() && hit.tokenExpiresAt > Date.now()) return hit.session;
  // Past the fresh window but kept for the outage fallback, until the grace period ends too.
  if (Date.now() - hit.verifiedAt > SESSION_STALE_GRACE_MS) sessionCache.delete(key);
  return null;
}

/** A session verified within the grace period, for use only when the database cannot be reached. */
function staleSession(key: string): Session | null {
  const hit = sessionCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.verifiedAt > SESSION_STALE_GRACE_MS || hit.tokenExpiresAt <= Date.now()) {
    sessionCache.delete(key);
    return null;
  }
  return hit.session;
}

function cacheKey(from: "cookie" | "bearer", token: string): string {
  return `${from}:${hashToken(token)}`;
}

function rememberSession(key: string, session: Session, tokenExpiresAt: number) {
  if (sessionCache.size >= SESSION_CACHE_MAX) {
    const now = Date.now();
    for (const [key, value] of sessionCache) if (now - value.verifiedAt > SESSION_STALE_GRACE_MS) sessionCache.delete(key);
    // Still full of live entries: drop the oldest.
    if (sessionCache.size >= SESSION_CACHE_MAX) {
      const oldest = sessionCache.keys().next().value;
      if (oldest !== undefined) sessionCache.delete(oldest);
    }
  }
  const now = Date.now();
  sessionCache.set(key, { session, expires: now + SESSION_CACHE_TTL_MS, verifiedAt: now, tokenExpiresAt });
}

/** Drops every remembered session, so the next request of each person is checked afresh. */
export function forgetSession(userId?: string) {
  if (!userId) {
    sessionCache.clear();
    return;
  }
  for (const [key, value] of sessionCache) if (value.session.userId === userId) sessionCache.delete(key);
}

/**
 * The user only ever sees a generic message, so log the real reason (ECONNREFUSED, ENOTFOUND, ETIMEDOUT,
 * a timeout, a bad DB connection string...) on the server where it can be diagnosed.
 * The useful code is often in `err.cause`.
 */
function logUnreachable(context: string, err: unknown) {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  console.error(`[auth] ${context}`, {
    name: err instanceof Error ? err.name : typeof err,
    message: err instanceof Error ? err.message : String(err),
    code: (err as { code?: string } | null)?.code,
    cause,
  });
}

/** Thrown when the database cannot be reached. Not the same as "not signed in". */
export class ServiceUnavailableError extends Error {
  constructor(message = "Cannot reach the server. Check your connection and try again.") {
    super(message);
    this.name = "ServiceUnavailableError";
  }
}

interface ExtraRole {
  code: string;
  name: string;
  permissions: string[];
  locked: boolean;
}

export interface Session {
  userId: string;
  staffId: string;
  name: string;
  /**
   * What the permission checks use: the role's code with the kind of place being worked at, for example
   * DISTRIBUTOR@lab, so only that section's ticks count. Admin is plain ADMIN. Use baseRole() for the code alone.
   */
  role: UserRole;
  /** The role's name as admins have written it, for showing to people. */
  roleName: string;
  /**
   * Where the person belongs, and what several checks (receiving, requests, access to a page) compare against. For a
   * role that can work at any location it is their real home location. For anyone else it is the location they are
   * working at right now: their home location, or another of their assigned locations once they have switched to it
   * in the app bar. That way every "own location only" check follows the switch without being changed.
   */
  homeLocationId: string | null;
  /**
   * Where the person is working right now. For someone who may work at any location it is the one they chose in
   * the app bar, as long as that location is still active; otherwise, and for everyone else, it is their home
   * location (for a person with several assigned locations, the one they switched to). Issue, Return, Void, Used for
   * test, Stock and the Chrome extension all work at this location.
   */
  workLocationId: string | null;
  /**
   * For someone who cannot work at any location but has been given several: every location they may switch between
   * (home first). Empty for everyone else, who have nothing to switch.
   */
  locationChoices: string[];
  /**
   * The kinds of place this person can work at, from their assigned locations. The sidebar lists a section for each.
   * Not set for someone who may work at any location, who gets all of them.
   */
  placeKinds?: SectionKind[];
  /**
   * True while the person's PIN is one that was generated for them (new account, admin reset). requireSession sends
   * them to /change-pin, so nothing else opens until they have chosen their own.
   */
  mustChangePassword: boolean;
}

export type SignInResult = { ok: true; role: string; mustChangePassword: boolean } | { ok: false; message: string };

const CREDENTIAL_MESSAGES: Record<Exclude<CredentialCheck["status"], "ok">, string> = {
  bad: "Staff ID or PIN is incorrect.",
  inactive: "This account is not active in the tracker.",
  limited: "Too many attempts for this staff ID. Wait 15 minutes, or use Forgot PIN.",
};
const UNAVAILABLE_MESSAGE = "Cannot reach the server. Check your connection and try again.";

/** Checks the password and loads the person. Database trouble comes back as "unavailable", not as an error. */
async function authenticate(
  staffIdInput: string,
  password: string,
): Promise<{ ok: true; profile: Session } | { ok: false; message: string; reason: "refused" | "limited" | "unavailable" }> {
  try {
    const check = await checkCredentials(staffIdInput, password);
    if (check.status !== "ok") {
      const reason = check.status === "limited" ? "limited" : "refused";
      return { ok: false, message: CREDENTIAL_MESSAGES[check.status], reason };
    }
    const profile = await loadProfile(check.userId);
    if (!profile) return { ok: false, message: CREDENTIAL_MESSAGES.inactive, reason: "refused" };
    return { ok: true, profile };
  } catch (err) {
    logUnreachable("sign-in failed", err);
    return { ok: false, message: UNAVAILABLE_MESSAGE, reason: "unavailable" };
  }
}

/** Verifies the staff ID and password and starts a session. Call from a server action. */
export async function signIn(staffIdInput: string, password: string, remember = false): Promise<SignInResult> {
  const result = await authenticate(staffIdInput, password);
  if (!result.ok) return { ok: false, message: result.message };

  let started: Awaited<ReturnType<typeof createSession>>;
  try {
    started = await createSession(result.profile.userId, remember ? "WEB_REMEMBER" : "WEB");
  } catch (err) {
    logUnreachable("sign-in: could not save the session", err);
    return { ok: false, message: UNAVAILABLE_MESSAGE };
  }
  const jar = await cookies();
  jar.set(SESSION_COOKIE, started.token, sessionCookieOptions(started.expiresIn));
  if (remember) jar.set(REMEMBER_COOKIE, "1", sessionCookieOptions(started.expiresIn));
  else jar.delete(REMEMBER_COOKIE);
  return { ok: true, role: result.profile.role, mustChangePassword: result.profile.mustChangePassword };
}

/** How long one sign-in query may take before the connection is treated as dead. */
const PROFILE_QUERY_TIMEOUT_MS = 8000;
/** The single attempt made when a recently verified session is available as a fallback. */
const PROFILE_QUICK_TIMEOUT_MS = 4000;

/** Rejects if `work` has not finished in `ms`. The work itself is not cancelled; the pool reset below drops its socket. */
function withTimeout<T>(work: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Database query timed out after ${ms}ms`)), ms);
    Promise.resolve(work).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Runs a query with a time limit. If it stalls or fails (usually a socket the network dropped while idle), the pool
 * is reset and the query is tried once more on a fresh connection. Throws ServiceUnavailableError if that fails too.
 */
async function resilient<T>(context: string, query: () => PromiseLike<T>, quick = false): Promise<T> {
  // `quick` is for a caller that has a recently verified session to fall back on: one shorter attempt, then fail,
  // instead of waiting out two long ones. The pool is still reset so the next request starts on a fresh connection.
  const timeoutMs = quick ? PROFILE_QUICK_TIMEOUT_MS : PROFILE_QUERY_TIMEOUT_MS;
  try {
    return await withTimeout(query(), timeoutMs);
  } catch (err) {
    logUnreachable(`${context}: first attempt failed`, err);
    await resetSql();
    if (quick) throw new ServiceUnavailableError();
  }
  try {
    return await withTimeout(query(), timeoutMs);
  } catch (err) {
    logUnreachable(`${context}: database query failed`, err);
    throw new ServiceUnavailableError();
  }
}

async function loadProfile(userId: string, quick = false): Promise<Session | null> {
  const [row] = await resilient("loadProfile", () => queryProfile(userId), quick);
  if (!row || !row.active) return null;
  return toSession(row);
}

function queryProfile(userId: string) {
  return db()
    .select({
      id: users.id,
      staffId: users.staffId,
      name: users.name,
      role: users.role,
      active: users.active,
      mustChangePassword: users.mustChangePassword,
      homeLocationId: users.homeLocationId,
      chosenLocationId: users.workLocationId,
      chosenLocationActive: locations.active,
      // The other locations this person was given, only the ones still active, as one comma-separated text so they
      // arrive in the same trip as the rest of the row (an array column would need a second query to check "active").
      activeExtraLocations: sql<string>`coalesce((select string_agg(l.id::text, ',') from consumables.locations l where l.id = any(${users.extraLocationIds}) and l.active), '')`,
      // The type of each place this person could be working at, as "id:TYPE" pairs, for the role's section.
      locationTypes: sql<string>`coalesce((select string_agg(l.id::text || ':' || l.type::text, ',') from consumables.locations l where l.id = ${users.homeLocationId} or l.id = ${users.workLocationId} or l.id = any(${users.extraLocationIds})), '')`,
      roleName: roles.name,
      rolePermissions: roles.permissions,
      roleLocked: roles.locked,
      // Any further roles the person holds, in the same trip.
      extraRoles: sql<ExtraRole[]>`coalesce((select json_agg(json_build_object('code', r.code, 'name', r.name, 'permissions', r.permissions, 'locked', r.locked) order by r.name) from consumables.roles r where r.code = any(${users.extraRoleCodes})), '[]'::json)`,
    })
    .from(users)
    .innerJoin(roles, eq(roles.code, users.role))
    .leftJoin(locations, eq(locations.id, users.workLocationId))
    .where(eq(users.id, userId))
    .limit(1);
}

function toSession(row: Awaited<ReturnType<typeof queryProfile>>[number]): Session {
  // Read on every request, so editing a role takes effect the next time its people load a page.
  // A locked role (Admin) ignores the stored list, so it can never be edited into a lockout.
  registerRole(row.role, row.roleLocked ? ADMIN_PERMISSIONS : row.rolePermissions);
  for (const extra of row.extraRoles) registerRole(extra.code, extra.locked ? ADMIN_PERMISSIONS : extra.permissions);
  // The chosen location only counts for someone who may work anywhere (a role change can take that away) and
  // while it is still active (an admin may have switched it off). Otherwise the person is at their home location.
  if (!canWorkAtAnyLocation(rolesOf(row))) return toRestrictedSession(row);
  const chosen = row.chosenLocationId && row.chosenLocationActive ? row.chosenLocationId : null;
  const at = chosen ?? row.homeLocationId;
  return {
    userId: row.id,
    staffId: row.staffId,
    name: row.name,
    role: roleAt(row, at),
    roleName: roleNamesOf(row),
    homeLocationId: row.homeLocationId,
    workLocationId: at,
    locationChoices: [],
    mustChangePassword: row.mustChangePassword,
  };
}

/** The role as it applies at a location: only that kind of place's ticks count. */
function roleAt(row: Awaited<ReturnType<typeof queryProfile>>[number], locationId: string | null): string {
  return scopedRole(rolesOf(row), sectionKindOf(typeOfLocation(row, locationId)));
}

/** All the person's roles as the one value the permission checks take. */
function rolesOf(row: Awaited<ReturnType<typeof queryProfile>>[number]): string {
  return combineRoles([row.role, ...row.extraRoles.map((r) => r.code)]);
}

function roleNamesOf(row: Awaited<ReturnType<typeof queryProfile>>[number]): string {
  return [row.roleName, ...row.extraRoles.map((r) => r.name)].join(", ");
}

function typeOfLocation(row: Awaited<ReturnType<typeof queryProfile>>[number], locationId: string | null): string | undefined {
  return row.locationTypes
    .split(",")
    .map((pair) => pair.split(":"))
    .find(([id]) => id === locationId)?.[1];
}

/**
 * A role that cannot work at any location works at home, or at one of the other locations an admin gave the person
 * (Admin > Users > "Also works at"). The one they picked in the app bar counts only while it is still one of theirs and
 * active. Both homeLocationId and workLocationId are set to where they are working now, so every check that compares
 * against "their location" follows the switch (see the note on Session.homeLocationId).
 */
function toRestrictedSession(row: Awaited<ReturnType<typeof queryProfile>>[number]): Session {
  const extras = row.activeExtraLocations ? row.activeExtraLocations.split(",") : [];
  const choices = [...new Set([row.homeLocationId, ...extras].filter((id): id is string => Boolean(id)))];
  const chosen = row.chosenLocationId && choices.includes(row.chosenLocationId) ? row.chosenLocationId : null;
  const at = chosen ?? choices[0] ?? null;
  return {
    userId: row.id,
    staffId: row.staffId,
    name: row.name,
    role: roleAt(row, at),
    roleName: roleNamesOf(row),
    homeLocationId: at,
    workLocationId: at,
    locationChoices: choices.length > 1 ? choices : [],
    placeKinds: [...new Set(choices.map((id) => sectionKindOf(typeOfLocation(row, id))))],
    mustChangePassword: row.mustChangePassword,
  };
}

/** The signed-in user, or null. Memoised per request. Accepts the cookie, or `Authorization: Bearer` (the Chrome extension). */
export const getSession = cache(async (): Promise<Session | null> => {
  // The session belongs to one request (cookie or bearer token), so it can never be prerendered. Waiting for a
  // real request here stops Next.js querying the database at build time.
  await connection();
  const bearer = (await headers()).get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const token = bearer || (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  // An extension token only works as a bearer token, and a browser's only as a cookie.
  const kinds: SessionKind[] = bearer ? ["EXT_ACCESS"] : ["WEB", "WEB_REMEMBER"];
  const key = cacheKey(bearer ? "bearer" : "cookie", token);

  const remembered = cachedSession(key);
  if (remembered) return remembered;

  // A session verified a few minutes ago, if there is one. It is only used when the check below cannot be made, and
  // its existence shortens the attempts, because there is something to fall back on.
  const fallback = staleSession(key);
  const quick = Boolean(fallback);

  try {
    const found = await resilient("getSession", () => findSession(token, kinds), quick);
    // Signed out, expired or revoked. Never fall back on that, and forget what was remembered.
    const session = found ? await loadProfile(found.userId, quick) : null;
    if (!found || !session) {
      sessionCache.delete(key);
      return null;
    }
    let expiresAt = found.expiresAt;
    if (found.kind === "WEB_REMEMBER") {
      // Best effort: failing to push the expiry forward must not fail the request.
      expiresAt = await slideSession(found).catch(() => found.expiresAt);
    }
    rememberSession(key, session, expiresAt.getTime());
    return session;
  } catch (err) {
    if (err instanceof ServiceUnavailableError && fallback) {
      console.warn("[auth] getSession: the database is unreachable; using a session verified less than 5 minutes ago");
      return fallback;
    }
    throw err;
  }
});

/** Ends the session. Call from a server action. */
export async function signOut(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  jar.delete(SESSION_COOKIE);
  jar.delete(REMEMBER_COOKIE);
  if (!token) return;
  sessionCache.delete(cacheKey("cookie", token));
  try {
    await revokeSession(token);
  } catch (err) {
    // The cookie is already gone; revoking it in the database is best effort.
    logUnreachable("signOut: could not revoke the session", err);
  }
}

export interface TokenSignIn {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  profile: Session;
}

type TokenResult =
  | { ok: true; value: TokenSignIn }
  | { ok: false; message: string; reason: "refused" | "limited" | "unavailable" };

async function issueTokens(profile: Session): Promise<TokenSignIn> {
  const access = await createSession(profile.userId, "EXT_ACCESS");
  const refresh = await createSession(profile.userId, "EXT_REFRESH");
  return { accessToken: access.token, refreshToken: refresh.token, expiresIn: access.expiresIn, profile };
}

/** Like signIn, but hands the tokens back instead of setting a cookie. For the Chrome extension. */
export async function signInForToken(staffIdInput: string, password: string): Promise<TokenResult> {
  const result = await authenticate(staffIdInput, password);
  if (!result.ok) return result;
  // The PIN choosing page is on the website, so the extension cannot sign in until that has been done there.
  if (result.profile.mustChangePassword) {
    return {
      ok: false,
      message: "Sign in on the UATH Tracker website first and choose your own PIN, then sign in here.",
      reason: "refused",
    };
  }
  try {
    return { ok: true, value: await issueTokens(result.profile) };
  } catch (err) {
    logUnreachable("extension sign-in: could not save the session", err);
    return { ok: false, message: UNAVAILABLE_MESSAGE, reason: "unavailable" };
  }
}

/** Trades a refresh token for a new pair, so a shift is not cut off every hour. */
export async function refreshForToken(refreshToken: string): Promise<TokenResult> {
  const signInAgain: TokenResult = { ok: false, message: "Sign in again.", reason: "refused" };
  if (!refreshToken) return signInAgain;
  try {
    const userId = await rotateRefreshToken(refreshToken);
    if (!userId) return signInAgain;
    const profile = await loadProfile(userId);
    if (!profile) return { ok: false, message: CREDENTIAL_MESSAGES.inactive, reason: "refused" };
    return { ok: true, value: await issueTokens(profile) };
  } catch (err) {
    logUnreachable("extension refresh failed", err);
    return { ok: false, message: UNAVAILABLE_MESSAGE, reason: "unavailable" };
  }
}

/**
 * For pages and layouts: the session, or a redirect to the login page. A person who still has a generated PIN is sent
 * to /change-pin instead, which covers pages, server actions and route handlers alike, because they all come through
 * here (or through requirePermission, which calls this).
 */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-pin");
  return session;
}

/**
 * Sends away someone who holds none of the permissions where they are working. Someone who holds one at another kind of
 * place they can work at is asked to change place; everyone else goes to Home. Not the dashboard: it needs a
 * permission of its own (a lab has none), so sending a refused person there could loop.
 */
async function refuse(session: Session, permissions: Permission[]): Promise<never> {
  const kinds: readonly SectionKind[] = canWorkAtAnyLocation(session.role) ? ["lab", "outlet", "store"] : (session.placeKinds ?? []);
  const allowed = permissions.flatMap((p) => placesAllowing(session.role, p)).filter((k) => kinds.includes(k));
  if (allowed.length > 0) {
    const from = (await headers()).get("x-pathname") ?? "";
    // Prefer the section the address is in.
    const wanted = from.startsWith("/outlet") ? "outlet" : from.startsWith("/lab") ? "lab" : "store";
    const place = allowed.includes(wanted) ? wanted : allowed[0];
    redirect(`/change-place?to=${place}&from=${encodeURIComponent(from)}`);
  }
  redirect("/home");
}

/** For pages, actions and route handlers: the session, if the role may do this. */
export async function requirePermission(permission: Permission): Promise<Session> {
  const session = await requireSession();
  if (!can(session.role, permission)) await refuse(session, [permission]);
  return session;
}

/** Like requirePermission, but holding any one of the permissions is enough (a read-only permission and the one that edits). */
export async function requireAnyPermission(...permissions: Permission[]): Promise<Session> {
  const session = await requireSession();
  if (!permissions.some((p) => can(session.role, p))) await refuse(session, permissions);
  return session;
}

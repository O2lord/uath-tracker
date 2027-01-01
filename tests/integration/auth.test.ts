import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Tx } from "../../server/audit/events";
import { db, sql as pg } from "../../server/db/client";
import { sessions, users } from "../../server/db/schema";
import { changeOwnPassword, checkCredentials, createSession, findSession, hashToken, rotateRefreshToken } from "../../server/auth/session-store";
import { createPasswordResetMail, resetPasswordWithToken } from "../../server/services/password-reset.service";
import { resetUserPassword, setUserActive } from "../../server/services/users.service";
import { findRole } from "./test-role";

// The cookie side of sessions needs a Next.js request; the services only use this one function from it.
vi.mock("../../server/auth/session", () => ({ forgetSession: vi.fn() }));

// Always rolled back. Skipped when DATABASE_URL is not set.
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

async function person(tx: Tx) {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const staffId = `T/AUTH/${tag}`;
  const [row] = await tx
    .insert(users)
    .values({ staffId, name: "Test Person", email: `${tag}@example.test`, role: (await findRole(tx, "store")).code })
    .returning();
  // Gives the person a PIN the same way an admin reset does.
  await resetUserPassword(row.id, "AB12cd", tx);
  return { id: row.id, staffId };
}

async function signedInEverywhere(tx: Tx, userId: string) {
  const web = await createSession(userId, "WEB_REMEMBER", tx);
  const ext = await createSession(userId, "EXT_REFRESH", tx);
  return async () =>
    Boolean(await findSession(web.token, ["WEB_REMEMBER"], tx)) || Boolean(await findSession(ext.token, ["EXT_REFRESH"], tx));
}

afterAll(async () => {
  if (hasDb) await pg().end();
});

describe.skipIf(!hasDb)("own auth", () => {
  it("checks the PIN, whatever the punctuation of the staff ID", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const dotted = p.staffId.toLowerCase().replaceAll("/", ".");
      expect(await checkCredentials(dotted, "AB12cd", tx)).toEqual({ status: "ok", userId: p.id });
      expect(await checkCredentials(p.staffId, "ZZ99zz", tx)).toEqual({ status: "bad" });
    });
  });

  it("ignores the case of the PIN", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      for (const typed of ["AB12cd", "ab12cd", "AB12CD", "aB12Cd"]) {
        expect(await checkCredentials(p.staffId, typed, tx)).toEqual({ status: "ok", userId: p.id });
      }
    });
  });

  it("refuses to store a PIN that is not 6 letters or numbers", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      for (const bad of ["12345", "1234567", "ab 123", "first-password"]) {
        await expect(resetUserPassword(p.id, bad, tx)).rejects.toThrow("6 letters or numbers");
      }
    });
  });

  it("stores only a hash of the token, and ignores other kinds and expired sessions", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const { token } = await createSession(p.id, "WEB", tx);
      const [row] = await tx.select().from(sessions).where(eq(sessions.userId, p.id));
      expect(row.tokenHash).toBe(hashToken(token));
      expect(await findSession(token, ["EXT_ACCESS"], tx)).toBeNull();
      expect(await findSession(token, ["WEB"], tx)).not.toBeNull();
      await tx.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, row.id));
      expect(await findSession(token, ["WEB"], tx)).toBeNull();
    });
  });

  it("disabling an account revokes its sessions, and enabling does not bring them back", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const alive = await signedInEverywhere(tx, p.id);
      await setUserActive(p.id, false, randomUUID(), tx);
      expect(await alive()).toBe(false);
      expect(await checkCredentials(p.staffId, "AB12cd", tx)).toEqual({ status: "inactive" });
      await setUserActive(p.id, true, randomUUID(), tx);
      expect(await alive()).toBe(false);
    });
  });

  it("an admin PIN reset revokes sessions and replaces the PIN", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const alive = await signedInEverywhere(tx, p.id);
      await resetUserPassword(p.id, "K7M3QX", tx);
      expect(await alive()).toBe(false);
      expect(await checkCredentials(p.staffId, "AB12cd", tx)).toEqual({ status: "bad" });
      expect(await checkCredentials(p.staffId, "k7m3qx", tx)).toEqual({ status: "ok", userId: p.id });
    });
  });

  it("a generated PIN must be changed: the flag is set, choosing your own clears it and keeps only this session", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const mustChange = async () => (await tx.select({ v: users.mustChangePassword }).from(users).where(eq(users.id, p.id)))[0].v;
      expect(await mustChange()).toBe(true);

      const here = await createSession(p.id, "WEB", tx);
      const other = await createSession(p.id, "WEB", tx);

      // The generated PIN cannot be "changed" to itself.
      await expect(changeOwnPassword(p.id, here.token, "ab12CD", tx)).rejects.toThrow("different");
      expect(await mustChange()).toBe(true);

      await changeOwnPassword(p.id, here.token, "N3WPIN", tx);
      expect(await mustChange()).toBe(false);
      expect(await findSession(here.token, ["WEB"], tx)).not.toBeNull();
      expect(await findSession(other.token, ["WEB"], tx)).toBeNull();
      expect(await checkCredentials(p.staffId, "AB12cd", tx)).toEqual({ status: "bad" });
      expect(await checkCredentials(p.staffId, "n3wpin", tx)).toEqual({ status: "ok", userId: p.id });
    });
  });

  it("a Forgot PIN link does the same", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const alive = await signedInEverywhere(tx, p.id);
      const mail = await createPasswordResetMail(p.staffId, "http://localhost:3000", tx);
      const token = JSON.stringify(mail).match(/reset-password\?token=([A-Za-z0-9_-]+)/)?.[1];
      expect(token).toBeTruthy();
      await resetPasswordWithToken(token!, "p4t9wz", tx);
      expect(await alive()).toBe(false);
      expect(await checkCredentials(p.staffId, "P4T9WZ", tx)).toEqual({ status: "ok", userId: p.id });
    });
  });

  it("a used refresh token stops working after a short overlap", async () => {
    await inRollback(async (tx) => {
      const p = await person(tx);
      const { token } = await createSession(p.id, "EXT_REFRESH", tx);
      expect(await rotateRefreshToken(token, tx)).toBe(p.id);
      const found = await findSession(token, ["EXT_REFRESH"], tx);
      expect(found!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 10_000);
    });
  });
});

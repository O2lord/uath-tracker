"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { toFormError } from "@/server/actions/form-result";
import { forgetSession, getSession, signOut } from "@/server/auth/session";
import { changeOwnPassword } from "@/server/auth/session-store";
import { landingPathFor } from "@/server/auth/permissions";
import { SESSION_COOKIE } from "@/lib/session-cookies";
import { changeOwnPinSchema } from "@/types/admin";

export interface ChangePinState {
  error?: string;
  /** Changes on every failed attempt, so the form can empty the PIN boxes even when the message is the same. */
  attempt?: number;
}

let attempts = 0;

/** Saves the PIN the person chose, keeps them signed in on this browser, and sends them to their home page. */
export async function changePinAction(_prev: ChangePinState, formData: FormData): Promise<ChangePinState> {
  const fail = (error: string): ChangePinState => ({ error, attempt: ++attempts });

  const session = await getSession();
  if (!session) redirect("/login");

  const parsed = changeOwnPinSchema.safeParse({
    password: formData.get("password"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the new PIN");

  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) redirect("/login");

  try {
    await changeOwnPassword(session.userId, token, parsed.data.password);
  } catch (err) {
    return fail(toFormError(err, "change-pin").error ?? "The PIN was not saved.");
  }
  // Every server process that remembered this person as "must change" has to ask the database again.
  forgetSession(session.userId);
  redirect(landingPathFor(session.role));
}

/** For someone who opened the page by mistake, or on a shared computer. */
export async function cancelChangePinAction(): Promise<void> {
  await signOut();
  redirect("/login");
}

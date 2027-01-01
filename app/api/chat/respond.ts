import "server-only";
import { NextResponse } from "next/server";
import { apiFailure } from "@/server/auth/api-guard";
import { getSession, type Session } from "@/server/auth/session";
import { ChatError } from "@/server/services/chat.service";

/** Runs `work` for a signed-in person and turns its errors into JSON answers. */
export async function chatRoute(work: (session: Session) => Promise<Response | object>): Promise<Response> {
  const session = await getSession();
  if (!session || session.mustChangePassword) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  try {
    const result = await work(session);
    return result instanceof Response ? result : NextResponse.json(result);
  } catch (err) {
    if (err instanceof ChatError) return NextResponse.json({ error: err.message }, { status: err.status });
    return apiFailure(err);
  }
}

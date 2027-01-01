import { canSetHandlers, ChatError, getHandlers, saveHandlers } from "@/server/services/chat.service";
import type { Session } from "@/server/auth/session";
import { chatRoute } from "../respond";

function allow(session: Session) {
  if (!canSetHandlers(session)) throw new ChatError("Only an admin can choose who sees complaints.", 403);
}

export async function GET() {
  return chatRoute(async (session) => {
    allow(session);
    return getHandlers();
  });
}

export async function PUT(request: Request) {
  return chatRoute(async (session) => {
    allow(session);
    const body = (await request.json().catch(() => null)) as { roles?: unknown; people?: unknown } | null;
    const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
    if (!body || !strings(body.roles) || !strings(body.people)) throw new ChatError("Nothing to save.");
    await saveHandlers(body.roles, body.people);
    return { ok: true };
  });
}

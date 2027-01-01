import { NextResponse } from "next/server";
import { apiFailure } from "@/server/auth/api-guard";
import { getSession } from "@/server/auth/session";
import { getNotifications, markNotificationRead, markNotificationsSeen } from "@/server/services/notification.service";

// GET  /api/notifications -> { items, unread }: recent activity for the bell (any signed-in person).
// POST /api/notifications -> { id }: the person opened that line. { all: true }: they chose "Mark all as read".

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  try {
    return NextResponse.json(await getNotifications(session));
  } catch (err) {
    return apiFailure(err);
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
  try {
    const body = (await request.json().catch(() => null)) as { id?: unknown; all?: unknown } | null;
    if (body?.all === true) await markNotificationsSeen(session.userId);
    else if (typeof body?.id === "string" && body.id.length <= 300) await markNotificationRead(session.userId, body.id);
    else return NextResponse.json({ error: "Say which notification was read" }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiFailure(err);
  }
}

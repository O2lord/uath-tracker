import { ChatError, openThread, setComplaintStatus } from "@/server/services/chat.service";
import { chatRoute } from "../../respond";

type Params = { params: Promise<{ id: string }> };

/** One conversation with its messages. Reading it marks it read. */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  return chatRoute((session) => openThread(session.userId, Number(id)));
}

/** Closes or reopens a complaint. */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  return chatRoute(async (session) => {
    const body = (await request.json().catch(() => null)) as { status?: unknown } | null;
    if (body?.status !== "open" && body?.status !== "closed") throw new ChatError("Choose open or closed.");
    await setComplaintStatus(session.userId, Number(id), body.status);
    return { ok: true };
  });
}

import { attachment, ChatError } from "@/server/services/chat.service";
import { getObject } from "@/server/storage/s3";
import { chatRoute } from "../../respond";

/** One attachment, only for people who can see its conversation. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return chatRoute(async (session) => {
    const fileId = Number(id);
    if (!Number.isSafeInteger(fileId) || fileId <= 0) throw new ChatError("File not found", 404);
    const file = await attachment(session.userId, fileId);
    const stored = await getObject(file.key);
    if (!stored) throw new ChatError("File not found", 404);
    return new Response(stored.body, {
      headers: {
        "content-type": file.type,
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });
}

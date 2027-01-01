import { ChatError, sendMessage, type ThreadKind } from "@/server/services/chat.service";
import { chatRoute } from "../respond";

// Up to five files of 5 MB each plus the form around them.
const MAX_REQUEST = 26 * 1024 * 1024;

/** Sends a message, starting a conversation when there is no threadId. */
export async function POST(request: Request) {
  return chatRoute(async (session) => {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST) {
      throw new ChatError("Those files are too large to send together.", 413);
    }
    const form = await request.formData().catch(() => null);
    if (!form) throw new ChatError("The message did not arrive. Try again.");
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" && value ? value : undefined;
    };
    const threadId = text("threadId");
    return {
      threadId: await sendMessage(session.userId, {
        threadId: threadId === undefined ? undefined : Number(threadId),
        kind: text("kind") as ThreadKind | undefined,
        peerId: text("peerId"),
        locationId: text("locationId"),
        body: text("body") ?? "",
        files: form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0),
      }),
    };
  });
}

import { canSetHandlers, listThreads } from "@/server/services/chat.service";
import { chatRoute } from "../respond";

/** The signed-in person's conversations. */
export async function GET() {
  return chatRoute(async (session) => ({
    threads: [...(await listThreads(session.userId))],
    canSetHandlers: canSetHandlers(session),
  }));
}

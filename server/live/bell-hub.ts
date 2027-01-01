import "server-only";
import postgres from "postgres";
import { env } from "../env";
import { sql } from "../db/client";

// One LISTEN connection per server process, shared by every open tab. It has its own client, apart from the query pool,
// so that resetting the pool (server/db/client.ts) does not silently stop the notifications.

/** `changed`: something the bell lists. `chat`: a conversation this person can see. */
export type LiveEvent = "changed" | "chat";
type Subscriber = { userId: string; send: (event: LiveEvent) => void };

type Hub = { subscribers: Set<Subscriber>; listening?: Promise<unknown> };

const globalForHub = globalThis as unknown as { __liveHub?: Hub };
const hub = (globalForHub.__liveHub ??= { subscribers: new Set<Subscriber>() });

function publishAll(event: LiveEvent) {
  for (const subscriber of hub.subscribers) subscriber.send(event);
}

/** Tells only the people who can see this conversation. */
async function publishChat(threadId: number) {
  if (hub.subscribers.size === 0) return;
  try {
    const rows = await sql()<{ id: string }[]>`select id::text as id from consumables.chat_audience(${threadId}) as id`;
    const audience = new Set(rows.map((r) => r.id));
    for (const subscriber of hub.subscribers) if (audience.has(subscriber.userId)) subscriber.send("chat");
  } catch (err) {
    console.error("[events] could not work out who to tell about a message", err);
  }
}

function listen(): Promise<unknown> {
  return (hub.listening ??= (async () => {
    const client = postgres(env().DATABASE_URL, { max: 1, prepare: false, connect_timeout: 10 });
    try {
      // The last callbacks run on every (re)connect: anything may have happened while we were not listening.
      await client.listen("bell_changed", () => publishAll("changed"), () => publishAll("changed"));
      await client.listen("chat_changed", (id) => void publishChat(Number(id)), () => publishAll("chat"));
    } catch (err) {
      hub.listening = undefined;
      await client.end({ timeout: 0 }).catch(() => {});
      throw err;
    }
  })());
}

/** Calls `send` when something this person may care about changes. Returns the function that stops it. */
export async function subscribeLive(userId: string, send: Subscriber["send"]): Promise<() => void> {
  await listen();
  const subscriber = { userId, send };
  hub.subscribers.add(subscriber);
  return () => {
    hub.subscribers.delete(subscriber);
  };
}

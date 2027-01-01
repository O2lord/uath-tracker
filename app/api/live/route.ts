import { getSession } from "@/server/auth/session";
import { subscribeLive } from "@/server/live/bell-hub";

// GET /api/live -> a Server-Sent Events stream for the signed-in person's open tab.
//   ready   { version }  sent on every connect, so a tab notices a new build after a redeploy
//   changed {}           something the bell lists may have changed: fetch /api/notifications
//   chat    {}           a conversation this person can see has changed

/** Keeps the proxy from closing a quiet connection. */
const HEARTBEAT_MS = 25_000;
/** The browser then reconnects, which checks the session again. */
const MAX_AGE_MS = 10 * 60_000;

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return new Response(null, { status: 401 });

  const encoder = new TextEncoder();
  let close = () => {};
  let send: (chunk: string) => void = () => {};
  const missed = new Set<string>();
  let started = false;

  let unsubscribe: () => void;
  try {
    unsubscribe = await subscribeLive(session.userId, (event) => {
      if (started) send(`event: ${event}\ndata: {}\n\n`);
      else missed.add(event);
    });
  } catch (err) {
    console.error("[live] could not listen for changes", err);
    return new Response(null, { status: 503 });
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let done = false;
      const heartbeat = setInterval(() => send(": ping\n\n"), HEARTBEAT_MS);
      const maxAge = setTimeout(() => close(), MAX_AGE_MS);
      send = (chunk) => {
        if (done) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          close();
        }
      };
      close = () => {
        if (done) return;
        done = true;
        clearInterval(heartbeat);
        clearTimeout(maxAge);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed by the browser going away.
        }
      };
      request.signal.addEventListener("abort", close);
      if (request.signal.aborted) return close();

      started = true;
      const version = process.env.NEXT_PUBLIC_APP_BUILD_ID ?? "";
      send(`retry: 5000\nevent: ready\ndata: ${JSON.stringify({ version })}\n\n`);
      for (const event of missed) send(`event: ${event}\ndata: {}\n\n`);
    },
    cancel() {
      close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      // no-transform stops compression from holding messages back.
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

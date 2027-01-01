// Browser side of /api/live. Instead of asking on a timer, a tab keeps one stream open and is told when to look.
// The stream stays open while the tab is visible and for a while after, so glancing at another window costs nothing.
// A tab left hidden longer disconnects, to spare the browser's limit of connections per site. Opening it again sends
// `ready`, which catches up on anything missed.

/** Window event carrying the build now being served, as `detail`. */
export const APP_VERSION_EVENT = "app:version";
/** Window event: a conversation may have changed. */
export const CHAT_EVENT = "app:chat";

/** The least time between two refreshes, so a busy scan session does not mean a request per scan. */
const MIN_GAP_MS = 10_000;
/** How long to wait before opening a stream the server refused (mid-deploy, database down). */
const RETRY_MS = 15_000;
/** How long a hidden tab keeps its stream. */
const HIDDEN_MS = 2 * 60_000;

/**
 * Calls `refresh` when there may be something new. `refresh` resolves to false once the session has ended, which stops
 * the stream for good. Returns the function that stops it.
 */
export function watchLiveEvents(refresh: () => Promise<boolean>): () => void {
  let source: EventSource | null = null;
  let pending: number | undefined;
  let retry: number | undefined;
  let hidden: number | undefined;
  let last = 0;
  let stopped = false;

  const run = async () => {
    pending = undefined;
    last = Date.now();
    if (!(await refresh())) stop();
  };
  const schedule = () => {
    if (stopped || pending !== undefined) return;
    pending = window.setTimeout(() => void run(), Math.max(500, last + MIN_GAP_MS - Date.now()));
  };

  const close = () => {
    source?.close();
    source = null;
    window.clearTimeout(retry);
  };
  const open = () => {
    if (stopped || source || document.visibilityState !== "visible") return;
    window.clearTimeout(retry);
    source = new EventSource("/api/live");
    source.addEventListener("ready", (event) => {
      const { version } = JSON.parse((event as MessageEvent<string>).data) as { version: string };
      window.dispatchEvent(new CustomEvent(APP_VERSION_EVENT, { detail: version }));
      schedule();
      window.dispatchEvent(new Event(CHAT_EVENT));
    });
    source.addEventListener("changed", schedule);
    source.addEventListener("chat", () => window.dispatchEvent(new Event(CHAT_EVENT)));
    source.onerror = () => {
      // A dropped stream reconnects by itself. A refused one (any non-200 answer) is closed for good by the browser.
      if (source?.readyState !== EventSource.CLOSED) return;
      close();
      schedule(); // finds out whether the session has ended
      retry = window.setTimeout(open, RETRY_MS);
    };
  };
  const onVisibility = () => {
    window.clearTimeout(hidden);
    if (document.visibilityState === "visible") open(); // does nothing if the stream is still open
    else hidden = window.setTimeout(close, HIDDEN_MS);
  };

  function stop() {
    stopped = true;
    close();
    window.clearTimeout(pending);
    window.clearTimeout(hidden);
    document.removeEventListener("visibilitychange", onVisibility);
  }

  document.addEventListener("visibilitychange", onVisibility);
  schedule(); // the first load, whether or not the stream connects
  open();
  return stop;
}

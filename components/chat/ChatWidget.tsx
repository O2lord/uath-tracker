"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_EVENT } from "@/lib/live-events";
import { Select } from "@/components/ui/Dropdown";

interface Thread {
  id: number;
  kind: "direct" | "location" | "complaint";
  status: "open" | "closed";
  title: string;
  preview: string;
  unread: number;
  at: string;
  handles: boolean;
}

interface Message {
  id: number;
  mine: boolean;
  sender: string;
  body: string;
  files: { id: number; name: string; type: string }[];
  at: string;
}

interface Person {
  id: string;
  name: string;
  staffId: string;
}

/** Who a new conversation goes to. */
type Target =
  | { kind: "complaint"; label: string }
  | { kind: "location"; locationId: string; label: string }
  | { kind: "direct"; peerId: string; label: string };

/** The steps of starting something new: complaint or chat, then for a chat a location or one person. */
type Step = "choose" | "chat" | "location" | "person";

const STEP_TITLES: Record<Step, string> = { choose: "New message", chat: "New chat", location: "Message a location", person: "Message a person" };

/** Where the + button leads: each tab already says what is wanted, so its questions are skipped. */
function startFrom(tab: Thread["kind"] | null): View {
  if (tab === "complaint") return { name: "write", target: { kind: "complaint", label: "Complaint about the system" } };
  return { name: "new", step: tab === "direct" ? "person" : tab === "location" ? "location" : "choose" };
}

/** Where Back leads from each screen. */
function previous(view: View, tab: Thread["kind"] | null): View {
  // The screen the + button opened goes straight back to its tab.
  const first = startFrom(tab);
  if (tab && view.name === "new" && first.name === "new" && view.step === first.step) return { name: "list" };
  if (tab === "complaint" && view.name === "write" && view.target.kind === "complaint") return { name: "list" };
  if (view.name === "new" && view.step !== "choose") return { name: "new", step: view.step === "chat" ? "choose" : "chat" };
  if (view.name === "write") {
    const { kind } = view.target;
    return { name: "new", step: kind === "complaint" ? "choose" : kind === "location" ? "location" : "person" };
  }
  return { name: "list" };
}

type View = { name: "list" } | { name: "new"; step: Step } | { name: "write"; target: Target } | { name: "thread"; id: number } | { name: "handlers" };

const FIELD = "w-full rounded-lg border border-line bg-field px-3 py-2 text-sm text-ink";
const BUTTON = "rounded-lg border border-line bg-field px-3 py-2 text-sm font-medium text-ink hover:bg-brand-soft disabled:opacity-50";

const ICON_BUTTON = "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink hover:bg-brand-soft disabled:opacity-40";

// Outline icons, drawn like the bell's.
const ICONS = {
  plus: "M12 5v14M5 12h14",
  gear: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0a3 3 0 0 1 6 0",
  attach: "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48",
  send: "m22 2-7 20-4-9-9-4zM22 2 11 13",
  search: "M19 11a8 8 0 1 1-16 0a8 8 0 0 1 16 0M21 21l-4.35-4.35",
  chats: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  person: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M16 7a4 4 0 1 1-8 0a4 4 0 0 1 8 0",
  pin: "M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0M15 10a3 3 0 1 1-6 0a3 3 0 0 1 6 0",
  alert: "M22 12a10 10 0 1 1-20 0a10 10 0 0 1 20 0M12 8v4M12 16h.01",
};

// The tabs along the bottom of the list.
const TABS = [
  { kind: null, label: "Chats", icon: "chats" },
  { kind: "direct", label: "People", icon: "person" },
  { kind: "location", label: "Locations", icon: "pin" },
  { kind: "complaint", label: "Complaints", icon: "alert" },
] as const;

/** Like a phone's chat list: the time for today, the date before that. */
function shortTime(iso: string) {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? "Could not reach the server. Try again.");
  return data;
}

const problem = (err: unknown) => (err instanceof TypeError ? "You appear to be offline." : (err as Error).message);

// The server checks these too; checking here says so before anything is uploaded.
const FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const MAX_FILE = 5 * 1024 * 1024;
const MAX_FILES = 5;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * The chat button at the lower right: complaints about the system, and messages to one person or everyone at a location.
 * It reloads when the server says a conversation changed (CHAT_EVENT, from the stream the notification bell keeps open).
 */
export function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ name: "list" });
  const [threads, setThreads] = useState<Thread[]>([]);
  const [canSetHandlers, setCanSetHandlers] = useState(false);
  const [current, setCurrent] = useState<{ thread: Thread; messages: Message[] } | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Thread["kind"] | null>(null);
  const [search, setSearch] = useState("");
  const [confirming, setConfirming] = useState(false);
  // Kept here so that going back from the message box does not lose the chosen location.
  const [locationId, setLocationId] = useState("");
  // The conversation on screen, so that a late answer for another one is thrown away.
  const showing = useRef<number | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    try {
      const data = await request<{ threads: Thread[]; canSetHandlers: boolean }>("/api/chat/threads");
      setThreads(data.threads);
      setCanSetHandlers(data.canSetHandlers);
    } catch {
      // Keep what is already shown.
    }
  }, []);

  const loadThread = useCallback(async (id: number) => {
    try {
      const data = await request<{ thread: Thread; messages: Message[] }>(`/api/chat/threads/${id}`);
      if (showing.current !== id) return;
      setCurrent(data);
      setError("");
      // Reading it marked it read.
      setThreads((list) => list.map((t) => (t.id === id ? { ...t, unread: 0 } : t)));
    } catch (err) {
      if (showing.current === id) setError(problem(err));
    }
  }, []);

  const threadId = open && view.name === "thread" ? view.id : null;

  useEffect(() => {
    showing.current = threadId;
    const refresh = () => {
      // The thread first, so the list that follows already counts it as read.
      void (threadId === null ? Promise.resolve() : loadThread(threadId)).then(loadList);
    };
    refresh();
    window.addEventListener(CHAT_EVENT, refresh);
    return () => window.removeEventListener(CHAT_EVENT, refresh);
  }, [threadId, loadList, loadThread]);

  const lastMessage = current?.messages.at(-1)?.id;
  // In braces so the effect returns nothing: newer browsers return a promise from scrollIntoView, which React would
  // then try to run as the clean-up.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lastMessage, threadId]);

  function go(next: View) {
    setError("");
    setConfirming(false);
    if (next.name !== "thread" || next.id !== current?.thread.id) setCurrent(null);
    setView(next);
  }

  async function setStatus(status: "open" | "closed") {
    if (threadId === null) return;
    setConfirming(false);
    try {
      await request(`/api/chat/threads/${threadId}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await loadThread(threadId);
      await loadList();
    } catch (err) {
      setError(problem(err));
    }
  }

  const unread = threads.reduce((sum, t) => sum + t.unread, 0);
  const words = search.trim().toLowerCase();
  const listed = threads.filter((t) => (!tab || t.kind === tab) && `${t.title} ${t.preview}`.toLowerCase().includes(words));
  const thread = view.name === "thread" && current?.thread.id === view.id ? current.thread : null;
  const title =
    view.name === "new" ? STEP_TITLES[view.step]
    : view.name === "write" ? view.target.label
    : view.name === "thread" ? (thread?.title ?? "Conversation")
    : view.name === "handlers" ? "Who sees complaints"
    : "Messages";

  return (
    <div className="print:hidden">
      {open ? (
        <div
          role="dialog"
          aria-label="Messages"
          onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && setOpen(false)}
          className="fixed right-4 bottom-24 z-50 flex h-[34rem] max-h-[calc(100dvh-7rem)] w-96 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-line bg-surface text-ink shadow-xl"
        >
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            {view.name !== "list" ? (
              <button type="button" onClick={() => go(previous(view, tab))} className={BUTTON}>
                Back
              </button>
            ) : null}
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
            {view.name === "list" && canSetHandlers ? (
              <button type="button" onClick={() => go({ name: "handlers" })} aria-label="Settings" title="Who sees complaints" className={ICON_BUTTON}>
                <Icon name="gear" />
              </button>
            ) : null}
            {thread?.kind === "complaint" && thread.status === "open" ? (
              <button type="button" onClick={() => setConfirming(true)} className={BUTTON}>
                Close
              </button>
            ) : null}
            <button type="button" onClick={() => setOpen(false)} aria-label="Close messages" className={BUTTON}>
              ✕
            </button>
          </div>

          {error ? <p role="alert" className="px-3 py-2 text-sm text-red-600">{error}</p> : null}

          {confirming && thread?.status === "open" ? (
            <div role="alertdialog" aria-label="Close this complaint?" className="space-y-2 border-b border-line bg-field px-3 py-3 text-sm">
              <p className="font-semibold">Close this complaint?</p>
              <p className="text-muted">No one can send more messages. Only an admin or someone assigned to complaints can reopen it.</p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setConfirming(false)} className={BUTTON}>
                  Cancel
                </button>
                <button type="button" onClick={() => void setStatus("closed")} className={BUTTON}>
                  Close complaint
                </button>
              </div>
            </div>
          ) : null}

          {view.name === "list" ? (
            <>
              <div className="px-3 py-2">
                <label className="flex items-center gap-2 rounded-full border border-line bg-field px-3 py-2 focus-within:border-muted">
                  <Icon name="search" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search conversations and people"
                    placeholder="Search"
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none!"
                  />
                </label>
              </div>
              <ul className="flex-1 overflow-y-auto pb-20">
                {listed.length === 0 ? (
                  <li className="px-4 py-8 text-center text-sm text-muted">{words ? "No conversation matches." : "No messages yet. Press + to start one."}</li>
                ) : null}
                {listed.map((t) => (
                  <li key={t.id}>
                    <button type="button" onClick={() => go({ name: "thread", id: t.id })} className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-brand-soft">
                      <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-soft">
                        <Icon name={t.kind === "direct" ? "person" : t.kind === "location" ? "pin" : "alert"} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className={`truncate text-sm ${t.unread ? "font-semibold" : "font-medium"}`}>{t.title}</span>
                          <span className="shrink-0 text-[11px] text-muted">{shortTime(t.at)}</span>
                        </span>
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs text-muted">
                            {t.status === "closed" ? "Closed · " : ""}
                            {t.preview}
                          </span>
                          {t.unread ? (
                            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-brand px-1 text-[11px] font-bold text-white">
                              {t.unread}
                              <span className="sr-only"> unread</span>
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
                {words.length >= 2 ? (
                  <FoundPeople search={words} onPick={(p) => go({ name: "write", target: { kind: "direct", peerId: p.id, label: p.name } })} onError={setError} />
                ) : null}
              </ul>
              <nav aria-label="Message lists" className="flex border-t border-line">
                {TABS.map((item) => {
                  const count = threads.reduce((sum, t) => sum + (!item.kind || t.kind === item.kind ? t.unread : 0), 0);
                  const active = tab === item.kind;
                  return (
                    <button key={item.label} type="button" onClick={() => setTab(item.kind)} aria-pressed={active} className="flex flex-1 flex-col items-center gap-1 py-2 text-[11px]">
                      <span className={`relative flex h-8 w-14 items-center justify-center rounded-full ${active ? "bg-brand-soft" : ""}`}>
                        <Icon name={item.icon} />
                        {count ? (
                          <span className="absolute -top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold text-white">
                            {count > 99 ? "99+" : count}
                          </span>
                        ) : null}
                      </span>
                      <span className={active ? "font-semibold" : "text-muted"}>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </>
          ) : null}

          {view.name === "list" ? (
            <button
              type="button"
              onClick={() => {
                setLocationId("");
                go(startFrom(tab));
              }}
              aria-label="New message"
              title="New message"
              className="absolute right-4 bottom-20 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand text-white shadow-lg hover:brightness-95"
            >
              <Icon name="plus" />
            </button>
          ) : null}

          {view.name === "new" ? (
            <NewMessage
              step={view.step}
              locationId={locationId}
              onLocation={setLocationId}
              onStep={(step) => go({ name: "new", step })}
              onPick={(target) => go({ name: "write", target })}
              onError={setError}
            />
          ) : null}

          {view.name === "write" ? (
            <>
              <p className="flex-1 px-4 py-3 text-sm text-muted">
                {view.target.kind === "complaint"
                  ? "Describe the problem. A screenshot helps."
                  : view.target.kind === "location"
                    ? "Everyone assigned to this location will see your message and can reply."
                    : "Only the two of you will see this conversation."}
              </p>
              <Composer target={view.target} onSent={(id) => go({ name: "thread", id })} onError={setError} />
            </>
          ) : null}

          {view.name === "thread" ? (
            <>
              <div className="flex flex-1 flex-col gap-2 overflow-y-auto px-3 py-3">
                {(thread ? current!.messages : []).map((m) => (
                  <div key={m.id} className={`max-w-[85%] rounded-xl border border-line px-3 py-2 text-sm ${m.mine ? "self-end bg-brand-soft" : "self-start bg-field"}`}>
                    {!m.mine ? <div className="text-xs font-semibold">{m.sender}</div> : null}
                    {m.body ? <div className="break-words whitespace-pre-wrap">{m.body}</div> : null}
                    {m.files.map((f) => (
                      <a key={f.id} href={`/api/chat/files/${f.id}`} target="_blank" rel="noreferrer" className="block break-all underline">
                        {f.type.startsWith("image/") ? (
                          // A private file behind a permission check, so next/image cannot fetch it.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={`/api/chat/files/${f.id}`} alt={f.name} className="mt-1 max-h-48 rounded-lg" />
                        ) : (
                          f.name
                        )}
                      </a>
                    ))}
                    <div className="mt-1 text-[11px] text-muted">{when(m.at)}</div>
                  </div>
                ))}
                <div ref={end} />
              </div>
              {thread?.status === "closed" ? (
                <div className="flex items-center justify-between gap-2 border-t border-line p-3 text-sm text-muted">
                  This complaint is closed.
                  {thread.handles ? (
                    <button type="button" onClick={() => void setStatus("open")} className={BUTTON}>
                      Reopen
                    </button>
                  ) : null}
                </div>
              ) : (
                <Composer
                  key={view.id}
                  threadId={view.id}
                  onSent={(id) => void loadThread(id).then(loadList)}
                  onError={setError}
                />
              )}
            </>
          ) : null}

          {view.name === "handlers" ? <Handlers onSaved={() => go({ name: "list" })} onError={setError} /> : null}
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={unread ? `Messages, ${unread} unread` : "Messages"}
        title="Messages"
        className="fixed right-4 bottom-4 z-40 flex h-16 w-16 items-center justify-center rounded-full border border-line bg-surface text-ink shadow-lg hover:bg-brand-soft"
      >
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        {unread ? (
          <span aria-hidden="true" className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-bold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </button>
    </div>
  );
}

function Composer({
  threadId,
  target,
  onSent,
  onError,
}: {
  threadId?: number;
  target?: Target;
  onSent: (threadId: number) => void;
  onError: (message: string) => void;
}) {
  const [body, setBody] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  // Adds to what is already attached; the ones that do not fit are reported.
  const choose = useCallback(
    (picked: Iterable<File>) => {
      const all = [...picked];
      const good = all.filter((f) => FILE_TYPES.includes(f.type) && f.size <= MAX_FILE);
      const tooMany = files.length + good.length > MAX_FILES;
      const refused = good.length < all.length ? "Attach JPG, PNG, WebP or PDF files of 5 MB or less each." : "";
      onError(tooMany ? `Attach up to ${MAX_FILES} files.` : refused);
      setFiles([...files, ...good].slice(0, MAX_FILES));
    },
    [files, onError],
  );

  // A file can be dropped anywhere on the chat panel, not only on the message box.
  useEffect(() => {
    const panel = box.current?.closest<HTMLElement>('[role="dialog"]');
    if (!panel) return;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault(); // without this the browser opens the file instead
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!panel.contains(e.relatedTarget as Node | null)) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(false);
      choose(e.dataTransfer.files);
    };
    panel.addEventListener("dragover", over);
    panel.addEventListener("dragleave", leave);
    panel.addEventListener("drop", drop);
    return () => {
      panel.removeEventListener("dragover", over);
      panel.removeEventListener("dragleave", leave);
      panel.removeEventListener("drop", drop);
    };
  }, [choose]);

  async function send() {
    if (sending || (!body.trim() && !files.length)) return;
    setSending(true);
    onError("");
    const form = new FormData();
    form.set("body", body);
    for (const file of files) form.append("file", file);
    if (threadId !== undefined) form.set("threadId", String(threadId));
    if (target) {
      form.set("kind", target.kind);
      if (target.kind === "direct") form.set("peerId", target.peerId);
      if (target.kind === "location") form.set("locationId", target.locationId);
    }
    try {
      const sent = await request<{ threadId: number }>("/api/chat/messages", { method: "POST", body: form });
      setBody("");
      setFiles([]);
      onSent(sent.threadId);
    } catch (err) {
      onError(problem(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div ref={box} className="border-t border-line p-3">
      {dragging ? <p className="pb-2 text-center text-xs font-semibold">Drop to attach</p> : null}
      <div className={`rounded-xl border bg-field focus-within:border-muted ${dragging ? "border-dashed border-muted" : "border-line"}`}>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
        onPaste={(e) => {
          // A copied screenshot; a paste that also carries text is left as text.
          const pasted = e.clipboardData.files;
          if (pasted.length && !e.clipboardData.getData("text")) {
            e.preventDefault();
            choose(pasted);
          }
        }}
        maxLength={2000}
        rows={2}
        aria-label="Message"
        placeholder="Type a message"
        className="block w-full resize-none bg-transparent px-3 pt-3 text-sm text-ink outline-none!"
      />
      {files.length ? (
        <ul className="flex flex-wrap gap-1 px-2 text-xs">
          {files.map((f, i) => (
            <li key={i} className="flex max-w-full items-center rounded-lg border border-line bg-surface pl-2">
              <span className="max-w-40 truncate">{f.name}</span>
              <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} className="px-2 py-1">
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <input
          ref={picker}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,application/pdf"
          onChange={(e) => {
            choose(e.target.files ? [...e.target.files] : []);
            e.target.value = ""; // so the same file can be picked again after removing it
          }}
          className="hidden"
        />
        <button type="button" onClick={() => picker.current?.click()} aria-label="Attach photos or PDFs" title="Attach photos or PDFs" className={ICON_BUTTON}>
          <Icon name="attach" />
        </button>
        <button type="button" onClick={() => void send()} disabled={sending || (!body.trim() && !files.length)} aria-label={sending ? "Sending" : "Send"} title="Send" className={ICON_BUTTON}>
          <Icon name="send" />
        </button>
      </div>
      </div>
    </div>
  );
}

/** Locations, and the people matching a search. */
function usePeople(locationId: string, search: string, onError: (message: string) => void) {
  const [data, setData] = useState<{ locations: { id: string; name: string }[]; people: Person[] }>({ locations: [], people: [] });

  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({ q: search });
      if (locationId) query.set("location", locationId);
      request<typeof data>(`/api/chat/people?${query}`)
        .then((found) => !stale && setData(found))
        .catch((err) => !stale && onError(problem(err)));
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [locationId, search, onError]);

  return data;
}

/** Search results under the conversations: people to start a new one with. */
function FoundPeople({ search, onPick, onError }: { search: string; onPick: (person: Person) => void; onError: (message: string) => void }) {
  const { people } = usePeople("", search, onError);
  if (!people.length) return null;
  return (
    <>
      <li className="px-3 pt-3 pb-1 text-xs font-semibold text-muted">People</li>
      {people.map((p) => (
        <li key={p.id}>
          <button type="button" onClick={() => onPick(p)} className="w-full px-3 py-2 text-left text-sm hover:bg-brand-soft">
            {p.name} <span className="text-xs text-muted">{p.staffId}</span>
          </button>
        </li>
      ))}
    </>
  );
}

/** One of the two answers to a step's question. */
function Choice({ icon, title, hint, onClick }: { icon: keyof typeof ICONS; title: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-xl border border-line bg-field p-4 text-left hover:bg-brand-soft">
      <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-soft">
        <Icon name={icon} />
      </span>
      <span>
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </button>
  );
}

function NewMessage({
  step,
  locationId,
  onLocation,
  onStep,
  onPick,
  onError,
}: {
  step: Step;
  locationId: string;
  onLocation: (id: string) => void;
  onStep: (step: Step) => void;
  onPick: (target: Target) => void;
  onError: (message: string) => void;
}) {
  const [search, setSearch] = useState("");
  const { locations, people } = usePeople(locationId, search, onError);
  const location = locations.find((l) => l.id === locationId);

  if (step === "choose" || step === "chat") {
    return (
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {step === "choose" ? (
          <>
            <Choice icon="alert" title="Complaint" hint="Report a problem with the system" onClick={() => onPick({ kind: "complaint", label: "Complaint about the system" })} />
            <Choice icon="chats" title="Chat" hint="Send a message to other staff" onClick={() => onStep("chat")} />
          </>
        ) : (
          <>
            <Choice icon="pin" title="Location" hint="Everyone assigned to a location" onClick={() => onStep("location")} />
            <Choice icon="person" title="Individual" hint="One person" onClick={() => onStep("person")} />
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-3 overflow-y-auto p-3">
      <div className="text-sm">
        <p className="mb-1">{step === "location" ? "Which location?" : "Where is the person?"}</p>
        <Select
          name="location"
          ariaLabel="Location"
          placeholder="Choose a location"
          options={locations.map((l) => ({ value: l.id, label: l.name }))}
          value={locationId}
          onChange={onLocation}
        />
      </div>
      {location && step === "location" ? (
        <button type="button" onClick={() => onPick({ kind: "location", locationId, label: `To everyone at ${location.name}` })} className={`${BUTTON} w-full`}>
          Message everyone at {location.name}
        </button>
      ) : null}
      {location && step === "person" ? (
        <>
          <input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search people" placeholder="Search by name or staff ID" className={FIELD} />
          <ul>
            {people.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => onPick({ kind: "direct", peerId: p.id, label: p.name })} className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-brand-soft">
                  {p.name} <span className="text-xs text-muted">{p.staffId}</span>
                </button>
              </li>
            ))}
            {people.length === 0 ? <li className="px-3 py-2 text-sm text-muted">No one found.</li> : null}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** For admins: the roles and people who see complaints, besides admins themselves. */
function Handlers({ onSaved, onError }: { onSaved: () => void; onError: (message: string) => void }) {
  const [roles, setRoles] = useState<{ code: string; name: string; selected: boolean }[] | null>(null);
  const [chosen, setChosen] = useState<{ id: string; name: string }[]>([]);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const { people } = usePeople("", search, onError);

  useEffect(() => {
    request<{ roles: { code: string; name: string; selected: boolean }[]; people: { id: string; name: string }[] }>("/api/chat/handlers")
      .then((data) => {
        setRoles(data.roles);
        setChosen(data.people);
      })
      .catch((err) => onError(problem(err)));
  }, [onError]);

  async function save() {
    if (!roles) return;
    setSaving(true);
    try {
      await request("/api/chat/handlers", {
        method: "PUT",
        body: JSON.stringify({ roles: roles.filter((r) => r.selected).map((r) => r.code), people: chosen.map((p) => p.id) }),
      });
      onSaved();
    } catch (err) {
      onError(problem(err));
      setSaving(false);
    }
  }

  if (!roles) return <p className="flex-1 p-4 text-sm text-muted">Loading…</p>;

  return (
    <>
      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        <p className="text-muted">Admins always see complaints.</p>
        <fieldset>
          <legend className="font-semibold">Roles</legend>
          {roles.map((r) => (
            <label key={r.code} className="flex items-center gap-2 py-1">
              <input
                type="checkbox"
                checked={r.selected}
                onChange={(e) => setRoles(roles.map((x) => (x.code === r.code ? { ...x, selected: e.target.checked } : x)))}
              />
              {r.name}
            </label>
          ))}
        </fieldset>
        <div>
          <p className="font-semibold">People</p>
          {chosen.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 py-1">
              {p.name}
              <button type="button" onClick={() => setChosen(chosen.filter((x) => x.id !== p.id))} className={BUTTON}>
                Remove
              </button>
            </div>
          ))}
          <input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Add a person" placeholder="Add a person by name" className={FIELD} />
          {people
            .filter((p) => !chosen.some((c) => c.id === p.id))
            .map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setChosen([...chosen, p]);
                  setSearch("");
                }}
                className="block w-full rounded-lg px-3 py-2 text-left hover:bg-brand-soft"
              >
                {p.name} <span className="text-xs text-muted">{p.staffId}</span>
              </button>
            ))}
        </div>
      </div>
      <div className="border-t border-line p-3">
        <button type="button" onClick={() => void save()} disabled={saving} className={`${BUTTON} w-full`}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </>
  );
}

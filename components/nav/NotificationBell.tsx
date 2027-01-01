"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSyncState } from "@/offline/use-sync-state";
import { watchLiveEvents } from "@/lib/live-events";

interface Item {
  id: string;
  at: string;
  text: string;
  href: string;
  tone: "info" | "warn";
  unread: boolean;
}

function ago(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/**
 * The bell in the top bar. A red count shows the unread lines (plus scans the server refused). Opening the bell only lists
 * recent activity: a line is read when it is opened, or with "Mark all as read". The list comes from
 * /api/notifications, fetched here rather than with the page so a slow list never holds a page back.
 */
export function NotificationBell() {
  const { summary } = useSyncState();
  const refused = summary.rejected;

  const [items, setItems] = useState<Item[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Resolves to false when the session has ended, so there is nothing more to watch for.
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (res.status === 401) return false;
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { items: Item[]; unread: number };
      setItems(data.items);
      setUnread(data.unread);
      setFailed(false);
    } catch {
      // Offline or the server is busy: keep what is already shown.
      setFailed(true);
    }
    return true;
  }, []);

  useEffect(() => watchLiveEvents(load), [load]);

  // Close on a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    void load();
  }

  // Marked on screen at once, then saved. The list is reloaded after that, so if the save did not get through the line
  // simply shows as unread again. `keepalive` lets the save finish while the page changes.
  function save(body: { id: string } | { all: true }) {
    void fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    })
      .catch(() => {})
      .then(() => load());
  }

  function openLine(line: Item) {
    setOpen(false);
    if (!line.unread) return;
    setItems((list) => list.map((i) => (i.id === line.id ? { ...i, unread: false } : i)));
    setUnread((n) => Math.max(0, n - 1));
    save({ id: line.id });
  }

  function markAll() {
    setItems((list) => list.map((i) => ({ ...i, unread: false })));
    setUnread(0);
    save({ all: true });
  }

  const badge = unread + refused;
  const label = badge > 0 ? `Notifications, ${badge} new` : "Notifications";

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={toggle}
        aria-label={label}
        title="Notifications"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-field text-ink hover:bg-brand-soft"
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10.268 21a2 2 0 0 0 3.464 0" />
          <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
        </svg>
        {badge > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-bold leading-none text-white"
          >
            {badge > 9 ? "9+" : badge}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 top-full z-50 mt-2 flex max-h-[70vh] w-96 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 text-sm">
            <span className="font-semibold">Notifications</span>
            {unread > 0 ? (
              <button type="button" onClick={markAll} className="font-medium text-brand hover:underline">
                Mark all as read
              </button>
            ) : null}
          </div>
          <div className="overflow-y-auto">
            {refused > 0 ? (
              <Link
                href="/needs-attention"
                onClick={() => setOpen(false)}
                className="block border-b border-line bg-red-50 px-4 py-3 text-sm font-medium text-red-700 hover:bg-red-100 dark:bg-red-950/40 dark:text-red-300"
              >
                {refused} scan{refused === 1 ? " was" : "s were"} refused by the server and need{refused === 1 ? "s" : ""} attention
              </Link>
            ) : null}
            {items.length === 0 && refused === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted">
                {failed ? "Could not load notifications. Try again in a moment." : "Nothing new in the last two weeks."}
              </p>
            ) : null}
            <ul>
              {items.map((n) => (
                <li key={n.id} className="border-b border-line last:border-b-0">
                  <Link
                    href={n.href}
                    onClick={() => openLine(n)}
                    className="flex items-start gap-3 px-4 py-3 hover:bg-brand-soft focus-visible:outline-offset-[-2px]"
                  >
                    <span
                      aria-hidden="true"
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                        n.unread ? (n.tone === "warn" ? "bg-red-600" : "bg-brand") : "bg-transparent"
                      }`}
                    />
                    <span className="min-w-0">
                      <span className={`block text-sm ${n.unread ? "font-semibold" : ""}`}>{n.text}</span>
                      <span className="block text-xs text-muted">{ago(n.at)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}

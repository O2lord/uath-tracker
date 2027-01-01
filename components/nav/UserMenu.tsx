"use client";

import Link from "next/link";
import { NotificationBell } from "@/components/nav/NotificationBell";
import { useSyncState } from "@/offline/use-sync-state";

// The signed-in person in the top bar, like the staff portal's: a person icon, their name with their staff ID under it
// (both open the profile), and the notification bell (components/nav/NotificationBell.tsx). Signing out lives on the
// exit icon in the sidebar's green card.
// The small dot on the person icon is green online and amber offline, so the offline state is not lost.
export function UserMenu({ name, staffId, roleName }: { name: string; staffId: string; roleName: string }) {
  const { online } = useSyncState();

  return (
    <div className="flex items-center gap-3">
      <Link
        href="/profile"
        title={`My profile (${roleName})`}
        className="flex items-center gap-3 rounded-xl px-1 py-0.5 hover:bg-brand-soft focus-visible:outline-offset-0"
      >
        <span className="relative flex h-6 w-6 items-center justify-center text-ink">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
          </svg>
          <span
            aria-hidden
            title={online ? "Online" : "Offline"}
            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface ${online ? "bg-green-600" : "bg-amber-500"}`}
          />
          <span className="sr-only">{online ? "Online" : "Offline"}</span>
        </span>
        <span className="flex flex-col leading-tight">
          <span className="text-sm font-semibold text-ink">{name}</span>
          <span className="text-xs font-semibold text-muted">{staffId}</span>
        </span>
      </Link>
      <NotificationBell />
    </div>
  );
}

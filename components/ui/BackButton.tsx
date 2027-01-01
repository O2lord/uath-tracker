"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { BACK_SLOT_ID } from "@/lib/back-slot";

/**
 * The back button used at the top of every detail page: a square, rounded, outlined button holding just an
 * arrow. `label` is the accessible name only ("Back to stock"); nothing is printed beside the arrow.
 *
 * A page renders it anywhere, with its own destination, and it shows at the left of the top bar card, before the title.
 */
export function BackButton({ href, label = "Back" }: { href: string; label?: string }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // A ref callback, so the button also leaves the top bar when the page is hidden or closed.
  const anchor = useCallback((node: HTMLSpanElement | null) => {
    setSlot(node ? document.getElementById(BACK_SLOT_ID) : null);
  }, []);

  const button = (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-ink transition-colors hover:bg-page focus-visible:outline-2 focus-visible:outline-offset-2`}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 12H5" />
        <path d="M12 19l-7-7 7-7" />
      </svg>
    </Link>
  );

  return (
    <>
      <span ref={anchor} hidden />
      {slot ? createPortal(button, slot) : null}
    </>
  );
}

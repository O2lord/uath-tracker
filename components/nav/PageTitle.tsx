"use client";

import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { TITLE_SLOT_ID } from "@/lib/title-slot";

/**
 * For a page whose title the address alone cannot give (an open worksheet): shows this in the top bar in place of
 * PageHeader's title. The page still keeps its own visually hidden h1 for screen readers.
 */
export function PageTitle({ title }: { title: string }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // A ref callback, so the title also leaves the top bar when the page is hidden or closed.
  const anchor = useCallback((node: HTMLSpanElement | null) => {
    setSlot(node ? document.getElementById(TITLE_SLOT_ID) : null);
  }, []);

  return (
    <>
      <span ref={anchor} hidden />
      {slot
        ? createPortal(<p className="truncate text-[22px] leading-tight font-bold tracking-tight text-ink">{title}</p>, slot)
        : null}
    </>
  );
}

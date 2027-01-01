"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SmartPrint } from "@/components/labels/SmartPrint";
import { monoChipClass, primaryLinkButtonClass } from "@/components/ui/styles";

type Bottle = { serial: string; transferred: boolean; printed: boolean; href: string | null };

/**
 * The bottles of a pack or carton, each with a tick box, and the button that prints their labels. With nothing ticked
 * the button prints what `allQuery` covers; with bottles ticked it prints only those. A bottle that has been
 * transferred out is struck through and cannot be ticked. A printed one carries a green tick. `href` is null when this
 * person may not open the bottle.
 */
export function BottlePicker({
  title,
  total,
  bottles,
  allQuery,
}: {
  title: React.ReactNode;
  total: number;
  bottles: Bottle[];
  /** The /api/labels query for all the bottles, e.g. "pack=PK...&only=bottles". */
  allQuery: string;
}) {
  const [ticked, setTicked] = useState<string[]>([]);
  const printable = bottles.filter((b) => !b.transferred).map((b) => b.serial);
  // A bottle transferred out since it was ticked is dropped.
  const chosen = printable.filter((s) => ticked.includes(s));
  const allTicked = printable.length > 0 && chosen.length === printable.length;
  const q = chosen.length > 0 ? `${allQuery}&serials=${chosen.map(encodeURIComponent).join(",")}` : allQuery;
  const printedCount = bottles.filter((b) => b.printed).length;

  // On a PC the PDF opens in another tab, which is what records the print: reload the marks on coming back.
  const router = useRouter();
  const opened = useRef(false);
  useEffect(() => {
    function onFocus() {
      if (!opened.current) return;
      opened.current = false;
      router.refresh();
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [router]);

  function toggle(serial: string) {
    setTicked((now) => (now.includes(serial) ? now.filter((s) => s !== serial) : [...now, serial]));
  }

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <h2 className="text-[17px] font-semibold">
          {title} <span className="font-normal text-muted">({total.toLocaleString("en-GB")})</span>
          {printedCount > 0 ? (
            <span className="ml-3 text-sm font-normal text-muted">
              {printedCount} of {bottles.length} labels printed
            </span>
          ) : null}
        </h2>
        {printable.length > 0 ? (
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={allTicked}
                onChange={(e) => setTicked(e.target.checked ? printable : [])}
                className="h-4 w-4 accent-brand"
              />
              Select all
            </label>
            <span
              onClick={() => {
                opened.current = true;
              }}
            >
              {/* The key clears the "Sent to the printer" note when the selection changes. */}
              <SmartPrint
                key={q}
                pdfHref={`/api/labels?${q}&format=pdf`}
                tsplHref={`/api/labels?${q}&format=tspl`}
                className={primaryLinkButtonClass}
                onPrinted={() => router.refresh()}
              >
                {chosen.length > 0 ? `Print bottle labels (${chosen.length})` : "Print bottle labels"}
              </SmartPrint>
            </span>
          </div>
        ) : null}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
        {bottles.map(({ serial, transferred, printed, href }) => (
          <div key={serial} className={`${monoChipClass} flex items-center gap-2 px-3 py-2 text-[13px]`}>
            <input
              type="checkbox"
              aria-label={`Select ${serial}`}
              checked={chosen.includes(serial)}
              disabled={transferred}
              onChange={() => toggle(serial)}
              className="h-4 w-4 shrink-0 accent-brand"
            />
            {transferred ? (
              <span className="text-muted line-through opacity-60" title="Transferred out. Its label is not printed again.">
                {serial}
              </span>
            ) : href ? (
              <Link href={href} className="underline">
                {serial}
              </Link>
            ) : (
              <span>{serial}</span>
            )}
            {printed && !transferred ? (
              <span className="ml-auto font-semibold text-ok" title="Label printed">
                <span aria-hidden="true">✓</span>
                <span className="sr-only">Label printed</span>
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { Tag } from "@/components/ui/Tag";
import { ghostButtonClass, inputClass } from "@/components/ui/styles";
import { initialsOf } from "@/lib/worksheets";

/** Sent on window when a bottle is clicked here; the Add a result panel listens and opens its pop-up for that bottle. */
export const PICK_BOTTLE_EVENT = "worksheet:pick-bottle";

export interface PickBottleDetail {
  invoiceNumber: string;
  collectionEntryId: string;
  initials: string | null;
}

export interface PanelRow {
  id: string;
  dayCode: string;
  invoiceNumbers: string[];
  name: string | null;
  hospitalNo: string | null;
  testRefs: string[];
  tests: string[];
  /** "14:32", Lagos time. */
  time: string;
  /** True when the bottle's tests belong on the open worksheet. */
  fits: boolean;
  /** True when its result is already on the open worksheet; the row is then struck through. */
  recorded: boolean;
}

interface Props {
  rows: PanelRow[];
  worksheetName: string;
  /** "04 Dec 2026": the day the register is showing. */
  dayLabel: string;
  truncated: boolean;
}

const STORAGE_KEY = "worksheet-register-panel-collapsed";

/**
 * The incoming register beside the worksheet's entry area: the day's collected bottles, each struck through once its
 * result is recorded.
 * It sits in its own column (the page makes room for it, nothing is covered) and can be collapsed to a thin strip;
 * the choice is remembered in this browser. It shows the day the page is showing, at the working location, and reads
 * only (sending bottles on stays on the Registers page).
 */
export function CollectionRegisterPanel({ rows, worksheetName, dayLabel, truncated }: Props) {
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [q, setQ] = useState("");
  const [refreshing, startRefresh] = useTransition();

  // Read the remembered choice after the page loads (storage can be empty or blocked).
  // Done in an effect on purpose: the server render and first client render must match, so storage is read after mount.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (window.localStorage.getItem(STORAGE_KEY) === "1") setCollapsed(true);
    } catch {
      /* no storage: stay open */
    }
  }, []);

  const setCollapsedAndRemember = (value: boolean) => {
    setCollapsed(value);
    try {
      window.localStorage.setItem(STORAGE_KEY, value ? "1" : "0");
    } catch {
      /* the choice just is not remembered */
    }
  };

  const pickBottle = (r: PanelRow, invoiceNumber: string) => {
    const detail: PickBottleDetail = { invoiceNumber, collectionEntryId: r.id, initials: initialsOf(r.name) };
    window.dispatchEvent(new CustomEvent<PickBottleDetail>(PICK_BOTTLE_EVENT, { detail }));
  };

  // Only this worksheet's bottles: ones for other investigations are never listed here.
  const fitting = useMemo(() => rows.filter((r) => r.fits), [rows]);
  const pendingCount = fitting.filter((r) => !r.recorded).length;

  const shown = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    return fitting.filter((r) => {
      if (terms.length === 0) return true;
      const hay = [r.dayCode, r.name, r.hospitalNo, ...r.invoiceNumbers, ...r.testRefs, ...r.tests].join(" ").toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [fitting, q]);

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsedAndRemember(false)}
        aria-expanded={false}
        aria-label="Show the incoming register"
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium hover:bg-brand-soft lg:w-12 lg:flex-col lg:justify-start lg:px-0 lg:py-4"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="lg:rotate-180">
          <path d="M9 6l6 6-6 6" />
        </svg>
        <span className="lg:[writing-mode:vertical-rl]">Incoming register</span>
        <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold">{pendingCount}</span>
      </button>
    );
  }

  return (
    <aside
      aria-label="Incoming register"
      className="flex max-h-[70vh] w-full flex-col overflow-hidden rounded-xl border border-line bg-surface lg:max-h-[calc(100vh-2rem)] lg:w-[380px]"
    >
      <header className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <h2 className="font-medium">Incoming register</h2>
          <p className="text-sm text-muted">{dayLabel}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => startRefresh(() => router.refresh())} disabled={refreshing} className={`${ghostButtonClass} py-1`}>
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>
          <button
            type="button"
            onClick={() => setCollapsedAndRemember(true)}
            aria-expanded
            aria-label="Collapse the incoming register"
            className={`${ghostButtonClass} px-2.5 py-1`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </div>
      </header>

      <div className="flex flex-col gap-2 border-b border-line px-4 py-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, IN, code or test"
          autoComplete="off"
          aria-label="Search the incoming register"
          className={`${inputClass} w-full`}
        />
      </div>

      <div className="min-h-24 flex-1 overflow-y-auto">
        {truncated ? <p className="m-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">This day holds more rows than can be shown.</p> : null}
        <ul className="divide-y divide-line">
          {shown.map((r) => {
            // A bottle whose result is recorded cannot be picked again.
            const rowIsButton = !r.recorded && r.invoiceNumbers.length === 1;
            const struck = r.recorded ? "line-through" : "";
            return (
            <li key={r.id}>
              {/* One IN: the whole row is the button. Several INs on one bottle: each IN is its own button. */}
              <div
                role={rowIsButton ? "button" : undefined}
                tabIndex={rowIsButton ? 0 : undefined}
                onClick={rowIsButton ? () => pickBottle(r, r.invoiceNumbers[0]) : undefined}
                onKeyDown={
                  rowIsButton
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          pickBottle(r, r.invoiceNumbers[0]);
                        }
                      }
                    : undefined
                }
                title={r.recorded ? "Result recorded" : rowIsButton ? "Click to add a result for this bottle" : undefined}
                className={`flex flex-col gap-1 px-4 py-2.5 text-sm ${rowIsButton ? "cursor-pointer hover:bg-brand-soft focus-visible:bg-brand-soft focus-visible:outline-none" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag tone="ok">{r.dayCode}</Tag>
                    {r.invoiceNumbers.length === 0 ? <span className="font-mono font-medium">-</span> : null}
                    {r.invoiceNumbers.length === 1 ? <span className="font-mono font-medium">{r.invoiceNumbers[0]}</span> : null}
                    {r.invoiceNumbers.length > 1 && r.recorded
                      ? r.invoiceNumbers.map((inv) => (
                          <span key={inv} className="px-1.5 font-mono font-medium">
                            {inv}
                          </span>
                        ))
                      : null}
                    {r.invoiceNumbers.length > 1 && !r.recorded
                      ? r.invoiceNumbers.map((inv) => (
                          <button
                            key={inv}
                            type="button"
                            onClick={() => pickBottle(r, inv)}
                            title="Add a result for this IN"
                            className="rounded-md px-1.5 font-mono font-medium underline decoration-dotted hover:bg-brand-soft"
                          >
                            {inv}
                          </button>
                        ))
                      : null}
                  </div>
                  <span className="text-xs text-muted">{r.time}</span>
                </div>
                <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 ${struck}`}>
                  <span>{r.name ?? "-"}</span>
                  {r.hospitalNo ? <span className="font-mono text-xs text-muted">{r.hospitalNo}</span> : null}
                </div>
                <span className={`text-muted ${struck}`}>{r.testRefs.join(", ") || r.tests.join(", ") || "-"}</span>
              </div>
            </li>
            );
          })}
        </ul>
        {shown.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted">
            {fitting.length === 0 ? `No bottles for ${worksheetName} were collected here on this day.` : "No bottle matches that."}
          </p>
        ) : null}
      </div>
    </aside>
  );
}

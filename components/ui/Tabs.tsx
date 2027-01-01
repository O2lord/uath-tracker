"use client";

import { useState, type ReactNode } from "react";
import { tabClass, tabListClass } from "./styles";

export interface TabItem {
  id: string;
  label: string;
  count?: number;
  content: ReactNode;
}

/**
 * Only the chosen panel is shown. Look comes from styles.ts.
 * `initialId` is the tab to show until the person picks one themselves: it is read on every render, so a page that
 * refreshes with new counts (items scanned onto a draft) moves to the right tab. Once a tab is clicked, that choice stays.
 */
export function Tabs({
  label,
  tabs,
  initialId,
  actions,
  barFirst,
}: {
  label: string;
  tabs: TabItem[];
  initialId?: string;
  actions?: ReactNode;
  /**
   * Lets a tab's content put an action bar above the tab strip: the panel and the content's outer element take no box of
   * their own (`contents`), so a child with `order-first` moves to the top. It is still drawn by the server.
   */
  barFirst?: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const active = picked ?? initialId ?? tabs[0]?.id;

  return (
    <div className={`flex flex-col ${barFirst ? "gap-5" : "gap-3"}`}>
      {/* With `actions`, the tab bar is only as wide as its tabs and they sit at the far end of the same row. */}
      <div className="flex items-center justify-between gap-3">
        <div role="tablist" aria-label={label} className={`${actions ? tabListClass.replace("w-full", "w-fit") : tabListClass} min-w-0`}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={active === t.id}
              aria-controls={`panel-${t.id}`}
              onClick={() => setPicked(t.id)}
              className={tabClass(active === t.id)}
            >
              {t.label}
              {t.count !== undefined ? ` (${t.count})` : ""}
            </button>
          ))}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-3">{actions}</div> : null}
      </div>
      {tabs.map((t) =>
        active === t.id ? (
          <div key={t.id} role="tabpanel" id={`panel-${t.id}`} aria-labelledby={`tab-${t.id}`} className={barFirst ? "contents" : undefined}>
            {t.content}
          </div>
        ) : null,
      )}
    </div>
  );
}

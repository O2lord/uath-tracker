"use client";

import { useState, type ReactNode } from "react";
import { tabClass, tabListClass } from "@/components/ui/styles";

interface Tab {
  id: string;
  label: string;
  content: ReactNode;
}

/** One hand-off list at a time, in the same kind of tabs as Return. */
export function HandoffTabs({ tabs }: { tabs: Tab[] }) {
  const [selected, setSelected] = useState(tabs[0].id);
  const current = tabs.find((t) => t.id === selected) ?? tabs[0];

  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Hand-offs" className={tabListClass}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={t.id === current.id}
            aria-controls={`panel-${t.id}`}
            onClick={() => setSelected(t.id)}
            className={tabClass(t.id === current.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${current.id}`} aria-labelledby={`tab-${current.id}`}>
        {current.content}
      </div>
    </div>
  );
}

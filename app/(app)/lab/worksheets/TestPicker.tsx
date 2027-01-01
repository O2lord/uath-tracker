"use client";

import { useState } from "react";
import { inputClass } from "@/components/ui/styles";

export interface TestChoice {
  code: string;
  name: string;
}

/**
 * Tick boxes for the catalog tests that feed a worksheet, with a search by code or name. Sent as repeated `tests` fields;
 * the server needs at least one. Rows that do not match are only hidden, so their ticks are still sent.
 */
export function TestPicker({ tests, selected = [] }: { tests: readonly TestChoice[]; selected?: readonly string[] }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const matches = (t: TestChoice) => `${t.code} ${t.name}`.toLowerCase().includes(q);

  return (
    <fieldset aria-label="Tests" className="flex min-w-0 flex-col gap-2 text-sm">
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        // Enter in the search box must not save the form.
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        placeholder="Search tests by code or name"
        aria-label="Search tests"
        className={inputClass}
      />
      <div className="flex h-56 flex-col gap-2 overflow-y-auto rounded-xl border border-line p-3">
        {tests.map((t) => (
          <label key={t.code} className={matches(t) ? "flex items-center gap-2" : "hidden"}>
            <input type="checkbox" name="tests" value={t.code} defaultChecked={selected.includes(t.code)} />
            <span className="font-mono">{t.code}</span>
            <span>{t.name}</span>
          </label>
        ))}
        {tests.length === 0 ? (
          <p>No tests yet. Add them in the Test catalog first.</p>
        ) : !tests.some(matches) ? (
          <p className="text-zinc-500">No test matches that search.</p>
        ) : null}
      </div>
    </fieldset>
  );
}

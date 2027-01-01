"use client";

import { useState } from "react";

const LENGTH = 6;

/**
 * Six joined boxes for the sign-in PIN: letters and/or digits, one per box. The boxes are only drawing: one real
 * field sits over them and holds the whole PIN, so typing, pasting, autofill and a password manager all behave the
 * same way and always spread across the boxes (a paste can never land in the first box alone). Letters show as
 * capitals, but the server ignores case. The value goes to the form as one hidden field called `name`.
 * To empty the boxes after a failed attempt, give the component a new `key`.
 */
export function PinInput({
  name,
  label,
  autoFocus = false,
  autoComplete = "off",
}: {
  name: string;
  label: string;
  autoFocus?: boolean;
  autoComplete?: string;
}) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const active = Math.min(value.length, LENGTH - 1);

  return (
    <div
      role="group"
      aria-label={label}
      className="relative flex h-12 w-full overflow-hidden rounded-xl border border-line bg-field focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/30"
    >
      {Array.from({ length: LENGTH }, (_, i) => (
        <div
          key={i}
          aria-hidden
          className={`flex h-full min-w-0 flex-1 items-center justify-center border-l border-line text-lg font-medium text-ink first:border-l-0 ${
            focused && i === active ? "bg-surface" : ""
          }`}
        >
          {value[i] ? "•" : ""}
        </div>
      ))}
      <input
        type="password"
        inputMode="text"
        autoComplete={autoComplete}
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        autoFocus={autoFocus}
        maxLength={LENGTH}
        value={value}
        aria-label={`${label}, ${LENGTH} characters`}
        onChange={(e) => setValue(e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, LENGTH))}
        onPaste={(e) => {
          // A paste can be longer than the field allows, or have spaces in it: take the first PIN-length run of letters and digits.
          e.preventDefault();
          setValue(e.clipboardData.getData("text").replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, LENGTH));
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="absolute inset-0 h-full w-full border-0 bg-transparent p-0 text-transparent caret-transparent opacity-0 focus:outline-none"
      />
      <input type="hidden" name={name} value={value} />
    </div>
  );
}

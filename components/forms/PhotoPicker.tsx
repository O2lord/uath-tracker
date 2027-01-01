"use client";

import { useEffect, useRef, useState } from "react";

interface Props {
  /** The form field the chosen file is submitted under. */
  name: string;
  /** The picture already saved, shown until another is chosen. */
  currentUrl?: string | null;
  /** Initials drawn in the circle while there is no picture. */
  initials?: string;
  hint?: string;
}

const overlayButtonClass =
  "rounded-md bg-white/90 px-2.5 py-1 text-xs font-medium text-ink shadow-sm hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand";

/**
 * A round picture, centred. Hover (or focus) the circle: with no photo it offers "Upload"; with one it offers "View"
 * and "Replace". The preview is made in the browser; the file itself goes to the server with the rest of the form.
 * Resetting the form (after a save) clears the choice.
 */
export function PhotoPicker({ name, currentUrl = null, initials = "", hint = "JPG, PNG or WebP, up to 5 MB." }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);

  // Free the preview's memory when it is replaced or the picker goes away.
  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  // The form is reset after a successful save, which empties the file input but not this component's state.
  useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;
    const onReset = () => {
      setPreview(null);
      setError(null);
      setViewing(false);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);

  // Escape closes the large view without closing the pop-up behind it.
  useEffect(() => {
    if (!viewing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setViewing(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [viewing]);

  const shown = preview ?? currentUrl;
  const choose = () => inputRef.current?.click();

  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className="group relative h-24 w-24 overflow-hidden rounded-full border border-line bg-brand-soft text-2xl font-semibold text-ink">
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local preview or a signed-in-only app route, shown as is
          <img src={shown} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center">
            {initials ? (
              <span aria-hidden>{initials}</span>
            ) : (
              <svg aria-hidden viewBox="0 0 24 24" className="h-10 w-10 text-muted" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21a8 8 0 0 1 16 0" />
              </svg>
            )}
          </span>
        )}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/50 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          {shown ? (
            <>
              <button type="button" onClick={() => setViewing(true)} className={overlayButtonClass}>
                View
              </button>
              <button type="button" onClick={choose} className={overlayButtonClass}>
                Replace
              </button>
            </>
          ) : (
            <button type="button" onClick={choose} className={overlayButtonClass}>
              Upload
            </button>
          )}
        </div>
      </div>

      <input
        ref={inputRef}
        name={name}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) {
            setPreview(null);
            return;
          }
          if (file.size > 5 * 1024 * 1024) {
            event.target.value = "";
            setPreview(null);
            setError("That photo is larger than 5 MB. Choose a smaller one.");
            return;
          }
          setError(null);
          setPreview(URL.createObjectURL(file));
        }}
      />

      <div className="flex flex-col items-center gap-0.5">
        <span className="text-sm font-medium">Photo (optional)</span>
        {error ? (
          <span role="alert" className="text-xs text-red-600">
            {error}
          </span>
        ) : (
          <span className="text-xs text-zinc-500">{hint}</span>
        )}
        {preview ? (
          <button
            type="button"
            onClick={() => {
              if (inputRef.current) inputRef.current.value = "";
              setPreview(null);
            }}
            className="text-xs text-muted hover:underline"
          >
            Remove new photo
          </button>
        ) : null}
      </div>

      {viewing && shown ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Photo"
          onClick={() => setViewing(false)}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a local preview or a signed-in-only app route, shown as is */}
          <img src={shown} alt="" className="max-h-full max-w-full rounded-lg object-contain shadow-xl" />
          <button
            type="button"
            onClick={() => setViewing(false)}
            className="absolute right-4 top-4 rounded-md bg-white px-3 py-1.5 text-sm font-medium text-ink shadow"
          >
            Close
          </button>
        </div>
      ) : null}
    </div>
  );
}

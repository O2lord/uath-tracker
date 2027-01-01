"use client";

import { useEffect, useState } from "react";
import { isNewVersion } from "@/lib/app-version";
import { APP_VERSION_EVENT } from "@/lib/live-events";

/**
 * Bottom-right card telling people a new build is live. It cannot be dismissed: the only way to clear it is
 * Reload, because an old tab can fail on actions that no longer exist. It never reloads by itself.
 */
export function UpdatePrompt() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    let stopped = false;
    const compare = (version: string) => {
      if (!stopped && isNewVersion(process.env.NEXT_PUBLIC_APP_BUILD_ID, version)) setShow(true);
    };
    // Signed-in tabs are told the build by the live stream whenever it reconnects, including after a redeploy.
    let streaming = false;
    const onStream = (event: Event) => {
      streaming = true;
      compare((event as CustomEvent<string>).detail);
    };
    const check = async () => {
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const { version } = await res.json();
        compare(version);
      } catch {
        // Offline or mid-deploy: try again later.
      }
    };
    const onVisible = () => {
      // Only tabs without the stream (signed out) need to ask when someone comes back.
      if (!streaming && document.visibilityState === "visible") check();
    };
    check();
    window.addEventListener(APP_VERSION_EVENT, onStream);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.removeEventListener(APP_VERSION_EVENT, onStream);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!show) return null;

  return (
    <div
      role="status"
      style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 1rem)" }}
      className="fixed right-4 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-neutral-200 bg-white p-4 text-neutral-900 shadow-lg print:hidden"
    >
      <p className="text-sm font-medium">A new version is available</p>
      <p className="mt-1 text-xs text-neutral-600">Kindly reload to get the latest features.</p>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          className="rounded-lg bg-green-700 px-3 py-1.5 text-sm font-medium text-white"
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      </div>
    </div>
  );
}

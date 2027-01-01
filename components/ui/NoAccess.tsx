"use client";

import { useRouter } from "next/navigation";
import { linkButtonClass } from "@/components/ui/styles";

/** Shown in place of a page the role may not open, so the person stays put and is told why. */
export function NoAccess() {
  const router = useRouter();
  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-center justify-center gap-3 text-center">
      <h1 className="text-lg font-semibold">You don’t have access to view this page</h1>
      <p className="text-sm text-zinc-500">If you need it, ask an administrator.</p>
      {/* Back to where they came from; a typed or bookmarked address has nothing to go back to. */}
      <button
        type="button"
        className={linkButtonClass}
        onClick={() => (window.history.length > 1 ? router.back() : router.push("/dashboard"))}
      >
        Go back
      </button>
    </div>
  );
}

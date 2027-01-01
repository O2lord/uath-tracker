"use client";

import { useState } from "react";
import { printTsplUrls, useUsbMode, usbErrorMessage } from "./usb-print";

/**
 * One print control for one label (or a few that are always printed together). On a PC it opens the PDF, which is
 * printed with the system print window. On a phone or tablet that can talk to the printer over USB it prints
 * straight to the printer instead. Only one of the two is ever shown, so there is never a second button.
 *
 * `pdfHref` and `tsplHref` are the same labels in the two formats. Several labels work the same way: the PDF holds
 * all of them, and the TSPL file prints all of them.
 */
export function SmartPrint({
  pdfHref,
  tsplHref,
  children,
  className,
  onPrinted,
}: {
  pdfHref: string;
  tsplHref: string | string[];
  children: React.ReactNode;
  className?: string;
  /** Called once a direct USB print has been sent. Not called when the PDF is opened instead. */
  onPrinted?: () => void;
}) {
  const usb = useUsbMode();
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [message, setMessage] = useState("");

  if (!usb) {
    return (
      <a href={pdfHref} target="_blank" rel="noreferrer" className={className}>
        {children}
      </a>
    );
  }

  async function onClick() {
    setState("busy");
    setMessage("");
    try {
      await printTsplUrls([tsplHref].flat());
      setState("done");
      setMessage("Sent to the printer.");
      onPrinted?.();
    } catch (err) {
      setState("error");
      setMessage(usbErrorMessage(err));
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" onClick={onClick} disabled={state === "busy"} className={className}>
        {state === "busy" ? "Printing..." : children}
      </button>
      {message ? (
        <span role="status" className={`text-xs ${state === "error" ? "text-red-600" : "text-muted"}`}>
          {message}
        </span>
      ) : null}
    </span>
  );
}

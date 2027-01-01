import Link from "next/link";
import type { OpenDiscrepancyTransfer, ResolvedSummary } from "@/server/services/discrepancy.service";
import { formatDate } from "@/lib/format-date";
import { total } from "./ResolvedHistory";

interface Figure {
  value: string | number;
  label: string;
  /** Colour of the number. Leave out to keep it plain. */
  tone?: "text-bad" | "text-warn" | "text-ok";
}

/** One group of counts: a heading, a way into the list behind it, and the numbers side by side. */
function Panel({ title, href, action, figures }: { title: string; href: string; action: string; figures: Figure[] }) {
  return (
    <section className="rounded-xl border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{title}</h2>
        <Link href={href} className="text-sm underline">
          {action}
        </Link>
      </div>
      <dl className="mt-5 grid grid-cols-3 divide-x divide-line">
        {figures.map((f) => (
          // The label is read first and drawn under its number.
          <div key={f.label} className="flex flex-col-reverse justify-end gap-1 px-4 first:pl-0 last:pr-0">
            <dt className="text-sm text-muted">{f.label}</dt>
            <dd className={`text-3xl font-bold tabular-nums ${f.tone ?? ""}`}>{f.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface Props {
  openItems: number;
  missingBottles: number;
  /** Every transfer with something still open, oldest first. */
  transfers: OpenDiscrepancyTransfer[];
  resolved: ResolvedSummary;
  /** The Open and History tabs, showing the same dates as the Overview. */
  openHref: string;
  historyHref: string;
}

/** The first tab: what is still open, what has been resolved, and the transfers that have waited longest. */
export function Overview({ openItems, missingBottles, transfers, resolved, openHref, historyHref }: Props) {
  const writtenOff = resolved.writtenOff.units + resolved.writtenOff.pieces;
  const longest = transfers.slice(0, 5);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Still open"
          href={openHref}
          action="View open"
          figures={[
            { value: openItems, label: "open items", tone: openItems > 0 ? "text-bad" : "text-ok" },
            { value: missingBottles, label: "missing bottles", tone: missingBottles > 0 ? "text-bad" : "text-ok" },
            { value: transfers.length, label: "transfers affected", tone: transfers.length > 0 ? "text-warn" : "text-ok" },
          ]}
        />
        <Panel
          title="Resolved"
          href={historyHref}
          action="View history"
          figures={[
            { value: resolved.total, label: "resolutions" },
            { value: total(resolved.found), label: "found, back in stock", tone: "text-ok" },
            { value: total(resolved.writtenOff), label: "written off", tone: writtenOff > 0 ? "text-bad" : undefined },
          ]}
        />
      </div>

      {longest.length > 0 ? (
        <section className="rounded-xl border border-line bg-surface p-5">
          <h2 className="font-semibold">Waiting longest</h2>
          <ul className="mt-2 divide-y divide-line">
            {longest.map((t) => (
              <li key={t.transferId}>
                <Link
                  href={`/reports/discrepancies/${encodeURIComponent(t.transferCode)}`}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3 text-sm hover:bg-brand-soft"
                >
                  <span className="font-mono font-medium">{t.transferCode}</span>
                  <span className="flex-1">
                    {t.fromLocationName} to {t.toLocationName}
                  </span>
                  <span className="text-muted">Receipt closed {formatDate(t.oldestClosedAt)}</span>
                  <span className="font-semibold">
                    {t.items.toLocaleString("en-GB")} open
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

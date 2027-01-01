import { requirePermission } from "@/server/auth/session";
import { canWorkAtAnyLocation } from "@/server/auth/permissions";
import { listDestinations, listIncoming, listOutgoing, listReturnRequestsToAnswer, listSendable } from "@/server/services/handoff.service";
import { tableClass, actionBarClass, tdClass as baseTdClass, thClass } from "@/components/ui/styles";
import { AcceptReturnForm, CancelForm, ConfirmForm, DeclineReturnForm, SendOnForm } from "./HandoffForms";
import { HandoffTabs } from "./HandoffTabs";
import { DistributionTabs } from "@/components/nav/DistributionTabs";
import { SearchAndDates } from "@/components/ui/SearchAndDates";

export const metadata = { title: "Hand-offs" };

const tdClass = baseTdClass.replace("align-top", "align-middle");
const when = (d: Date) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);

export default async function HandoffsPage({ searchParams }: { searchParams: Promise<{ q?: string; from?: string; to?: string }> }) {
  const session = await requirePermission("manage_handoffs");
  const sp = await searchParams;
  const workLocationId = session.workLocationId;

  if (!workLocationId) {
    return (
      <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
        {canWorkAtAnyLocation(session.role)
          ? "Choose where you are working, at the top of the page, to send or receive bottles."
          : "Your account has no home location. Ask an admin to set one."}
      </p>
    );
  }

  const [allIncoming, allRequests, allOutgoing, allSendable, destinations] = await Promise.all([
    listIncoming(workLocationId),
    listReturnRequestsToAnswer(workLocationId),
    listOutgoing(workLocationId),
    listSendable(workLocationId),
    listDestinations(workLocationId),
  ]);

  // These lists are short and not paged, so the action bar's search and dates are applied here.
  const q = sp.q?.trim().toLowerCase() ?? "";
  const lagosDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(d);
  const matches = (at: Date, ...texts: (string | number | null)[]) =>
    (!q || texts.some((t) => String(t ?? "").toLowerCase().includes(q))) &&
    (!sp.from || lagosDay(at) >= sp.from) &&
    (!sp.to || lagosDay(at) <= sp.to);
  const incoming = allIncoming.filter((h) => matches(h.sentAt, h.serial, h.fromLocationName, h.sentByName, h.fromDayCode, h.tests.join(", ")));
  const requests = allRequests.filter((r) =>
    matches(r.requestedAt, r.serial, r.requesterLocationName, r.requestedByName, r.holderDayCode, r.tests.join(", ")),
  );
  const outgoing = allOutgoing.filter((h) => matches(h.sentAt, h.serial, h.toLocationName, h.fromDayCode));
  const sendable = allSendable.filter((r) => matches(r.collectedAt, r.serial, r.dayCode, r.tests.join(", ")));
  const filtered = Boolean(q || sp.from || sp.to);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Hand-offs</h1>
      <div className="flex flex-col gap-4">
        <div className={actionBarClass}>
          <div className="min-w-0 flex-1 basis-80">
            <SearchAndDates placeholder="Search bottle, code or location" />
          </div>
          <div data-export-slot="always" className="contents" />
        </div>
        <DistributionTabs />
      </div>

      <HandoffTabs
        tabs={[
          {
            id: "confirm",
            label: `To confirm (${incoming.length})`,
            content: (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <table className={tableClass}>
            <caption className="sr-only">Waiting for you to confirm</caption>
            <thead>
              <tr>
                <th className={thClass}>Bottle</th>
                <th className={thClass}>From</th>
                <th className={thClass}>Their code</th>
                <th className={thClass}>Tests</th>
                <th className={thClass}>Sent</th>
                <th className={thClass}>
                  <span className="sr-only">Confirm</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {incoming.map((h) => (
                <tr key={h.id}>
                  <td className={`${tdClass} font-mono`}>{h.serial}</td>
                  <td className={tdClass}>
                    {h.fromLocationName}
                    <span className="block text-xs text-zinc-500">by {h.sentByName}</span>
                  </td>
                  <td className={tdClass}>{h.fromDayCode}</td>
                  <td className={tdClass}>{h.tests.join(", ") || "-"}</td>
                  <td className={tdClass}>
                    {when(h.sentAt)}
                    {h.note ? <span className="block text-xs text-zinc-500">{h.note}</span> : null}
                  </td>
                  <td className={tdClass}>
                    <ConfirmForm handoffId={h.id} workLocationId={workLocationId} />
                  </td>
                </tr>
              ))}
              {incoming.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={6}>
                    {filtered ? "Nothing matches the search." : "Nothing is waiting to be received here."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
            ),
          },
          {
            id: "asked",
            label: `Asked back (${requests.length})`,
            content: (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <table className={tableClass}>
            <caption className="sr-only">Asked for back</caption>
            <thead>
              <tr>
                <th className={thClass}>Bottle</th>
                <th className={thClass}>Asked by</th>
                <th className={thClass}>Your code</th>
                <th className={thClass}>Tests</th>
                <th className={thClass}>Asked</th>
                <th className={thClass}>
                  <span className="sr-only">Answer</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {requests.map((q) => (
                <tr key={q.id}>
                  <td className={`${tdClass} font-mono`}>{q.serial}</td>
                  <td className={tdClass}>
                    {q.requesterLocationName}
                    <span className="block text-xs text-zinc-500">by {q.requestedByName}</span>
                  </td>
                  <td className={tdClass}>{q.holderDayCode ?? "-"}</td>
                  <td className={tdClass}>{q.tests.join(", ") || "-"}</td>
                  <td className={tdClass}>
                    {when(q.requestedAt)}
                    {q.note ? <span className="block text-xs text-zinc-500">{q.note}</span> : null}
                  </td>
                  <td className={tdClass}>
                    <div className="flex items-center gap-2">
                      <AcceptReturnForm requestId={q.id} workLocationId={workLocationId} />
                      <DeclineReturnForm requestId={q.id} workLocationId={workLocationId} />
                    </div>
                  </td>
                </tr>
              ))}
              {requests.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={6}>
                    {filtered ? "Nothing matches the search." : "Nobody is asking for a bottle back."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
            ),
          },
          {
            id: "transit",
            label: `In transit (${outgoing.length})`,
            content: (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <table className={tableClass}>
            <caption className="sr-only">Sent by you, not yet confirmed</caption>
            <thead>
              <tr>
                <th className={thClass}>Bottle</th>
                <th className={thClass}>Your code</th>
                <th className={thClass}>Sent to</th>
                <th className={thClass}>Sent</th>
                <th className={thClass}>
                  <span className="sr-only">Take back</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {outgoing.map((h) => (
                <tr key={h.id}>
                  <td className={`${tdClass} font-mono`}>{h.serial}</td>
                  <td className={tdClass}>{h.fromDayCode}</td>
                  <td className={tdClass}>{h.toLocationName}</td>
                  <td className={tdClass}>{when(h.sentAt)}</td>
                  <td className={tdClass}>
                    <CancelForm handoffId={h.id} workLocationId={workLocationId} />
                  </td>
                </tr>
              ))}
              {outgoing.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={5}>
                    {filtered ? "Nothing matches the search." : "Nothing is in transit from here."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
            ),
          },
          {
            id: "send",
            label: `Send on (${sendable.length})`,
            content: (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <table className={tableClass}>
            <caption className="sr-only">Collected bottles to send on</caption>
            <thead>
              <tr>
                <th className={thClass}>Code</th>
                <th className={thClass}>Bottle</th>
                <th className={thClass}>Tests</th>
                <th className={thClass}>Collected</th>
                <th className={thClass}>Send to</th>
              </tr>
            </thead>
            <tbody>
              {sendable.map((r) => (
                <tr key={r.entryId}>
                  <td className={tdClass}>{r.dayCode}</td>
                  <td className={`${tdClass} font-mono`}>{r.serial}</td>
                  <td className={tdClass}>{r.tests.join(", ") || "-"}</td>
                  <td className={tdClass}>{when(r.collectedAt)}</td>
                  <td className={tdClass}>
                    <SendOnForm entryId={r.entryId} workLocationId={workLocationId} destinations={destinations} />
                  </td>
                </tr>
              ))}
              {sendable.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={5}>
                    {filtered ? "Nothing matches the search." : "No collected bottles to send on."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
            ),
          },
        ]}
      />
    </div>
  );
}

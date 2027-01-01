import Link from "next/link";
import { Fragment } from "react";
import { requireAnyPermission } from "@/server/auth/session";
import { can, canWorkAtAnyLocation } from "@/server/auth/permissions";
import { BOTTLE_SEARCH_DAYS, listAwaitingResults, listResultedInvoiceNumbers, listTitles, listWorksheetDay, listWorksheetTestChoices, worksheetsAtLocation } from "@/server/services/worksheet.service";
import { listDestinations, listHandoffMarks } from "@/server/services/handoff.service";
import { listCollectionRegister } from "@/server/services/register.service";
import { isIsoDate } from "@/server/services/report.service";
import { ActionForm } from "@/components/forms/ActionForm";
import { FormDialogGroup } from "@/components/forms/FormDialog";
import { SendOnButton } from "@/components/registers/SendOnButton";
import { RowDetailsButton } from "@/components/registers/RowDetailsButton";
import { ExportDetails } from "@/components/ui/ExportDetails";
import { tableClass, actionBarClass, tabClass, tdClass, thClass, warnCalloutClass } from "@/components/ui/styles";
import { formatDay } from "@/lib/dashboard";
import { lagosDay } from "@/lib/day-code";
import { bottleFitsWorksheet, controlLabel, labelForName, normalizeInvoiceNumber } from "@/lib/worksheets";
import { CollectionRegisterPanel } from "./CollectionRegisterPanel";
import { CreateWorksheet } from "./CreateWorksheet";
import { BackButton } from "@/components/ui/BackButton";
import { PageTitle } from "@/components/nav/PageTitle";
import { TestPicker } from "./TestPicker";
import { setWorksheetTestsAction } from "./actions";
import { EntryArea, type StandingControl } from "./EntryArea";
import { DayPicker } from "./DayPicker";
import { RepeatResultButton } from "./RepeatResultButton";
import { VoidResultButton } from "./VoidResultButton";

export const metadata = { title: "Worksheets" };

// The lab's paper result books, one worksheet per test (docs/lab-worksheets.md). The page shows every result entered on
// one worksheet on one Lagos day at the working location, and, for today, the panel to add more.

const timeOf = (d: Date) => d.toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" });
const num = (v: number | undefined) => (v === undefined ? "-" : v.toLocaleString("en-GB", { maximumFractionDigits: 6 }));

export default async function WorksheetsPage({
  searchParams,
}: {
  searchParams: Promise<{ w?: string; day?: string; view?: string }>;
}) {
  const session = await requireAnyPermission("view_worksheets", "record_results");
  // view_worksheets opens the worksheets and the day's results read-only; typing and repeating results need record_results.
  const mayEnter = can(session.role, "record_results");
  const sp = await searchParams;
  // Where the person is working: set in the app bar (a supervisor's choice, or everyone else's home location).
  const workLocationId = session.workLocationId;

  if (!workLocationId) {
    return (
      <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
        {canWorkAtAnyLocation(session.role)
          ? "Choose where you are working, at the top of the page, to see its worksheets."
          : "Your account has no home location, so there are no worksheets to show. Ask an admin to set one."}
      </p>
    );
  }

  const worksheets = await worksheetsAtLocation(workLocationId);
  const canCreate = can(session.role, "manage_test_catalog");
  // The titles results are filed under here (Settings): the duty periods and any other titles, like Call.
  const titles = await listTitles(workLocationId);
  // The catalog tests to tick, only needed by people who can create or change a worksheet.
  const testChoices = canCreate ? await listWorksheetTestChoices() : [];
  const listHeader = (
    <>
      <h1 className="sr-only">Worksheets</h1>
    </>
  );
  if (worksheets.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <CreateWorksheet header={listHeader} canCreate={canCreate} titles={titles} tests={testChoices} />
        <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
          {canCreate ? "No worksheets yet. Use Create worksheet to add one." : "No worksheets yet. Ask an admin to create one."}
        </p>
      </div>
    );
  }

  // Step one: no worksheet chosen yet, so list them. Step two (below) opens the chosen one.
  const worksheet = worksheets.find((w) => w.code === sp.w);
  if (!worksheet) {
    return (
      <div className="flex flex-col gap-6">
        <CreateWorksheet header={listHeader} canCreate={canCreate} titles={titles} tests={testChoices} />
        <nav aria-label="Worksheets" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {worksheets.map((w) => (
            <Link
              key={w.code}
              href={`/lab/worksheets?${new URLSearchParams({ w: w.code }).toString()}`}
              className="flex min-h-[72px] items-center justify-between gap-4 rounded-xl border border-line bg-surface px-5 py-4 text-[17px] font-semibold hover:bg-black/[0.03]"
            >
              {w.name}
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </Link>
          ))}
        </nav>
      </div>
    );
  }
  const today = lagosDay(new Date());
  const day = isIsoDate(sp.day) && sp.day <= today ? sp.day : today;
  const isToday = day === today;

  const view = sp.view === "awaiting" ? "awaiting" : "day";
  const href = (code: string, v: "day" | "awaiting" = view) =>
    `/lab/worksheets?${new URLSearchParams({ w: code, ...(v === "awaiting" ? { view: "awaiting" } : isToday ? {} : { day }) }).toString()}`;

  // The worksheet's name and the back button go in the app bar.
  const heading = (
    <>
      <BackButton href="/lab/worksheets" label="Back to worksheets" />
      <PageTitle title={worksheet.name} />
      <h1 className="sr-only">{worksheet.name}</h1>
    </>
  );
  // The action bar: the view tabs on the left; on the right the date picker (day view), Export and the Tests button.
  const viewTabs = (
    <nav aria-label="View" className="flex w-fit gap-1 rounded-xl bg-[var(--track)] p-1">
      <Link href={href(worksheet.code, "day")} aria-current={view === "day" ? "page" : undefined} className={tabClass(view === "day")}>
        Day view
      </Link>
      <Link
        href={href(worksheet.code, "awaiting")}
        aria-current={view === "awaiting" ? "page" : undefined}
        className={tabClass(view === "awaiting")}
      >
        Awaiting results
      </Link>
    </nav>
  );
  const barActions = (
    <>
      {view === "day" ? <DayPicker worksheetCode={worksheet.code} day={day} max={today} locationId={workLocationId} /> : null}
      <div data-export-slot="always" className="contents" />
    </>
  );
  // Created worksheets can have their tests changed; the built-in books have theirs fixed in lib/worksheets.ts.
  const actionBar =
    canCreate && worksheet.editableTests ? (
      <FormDialogGroup
        bar
        header={viewTabs}
        actions={barActions}
        dialogs={[
          {
            buttonLabel: "Tests",
            title: `Tests for ${worksheet.name}`,
            primary: false,
            content: (
              <ActionForm key={worksheet.code} action={setWorksheetTestsAction} submitLabel="Save tests">
                <input type="hidden" name="worksheetCode" value={worksheet.code} />
                <TestPicker tests={testChoices} selected={worksheet.catalogTestCodes} />
              </ActionForm>
            ),
          },
        ]}
      />
    ) : (
      <div className={actionBarClass}>
        {viewTabs}
        <div className="flex flex-wrap items-center gap-2">{barActions}</div>
      </div>
    );

  if (view === "awaiting") {
    const awaiting = await listAwaitingResults({ worksheetCode: worksheet.code, locationId: workLocationId }, session);
    // Send on: the same people who collect bottles can send one on, from the location holding it (the working location).
    const canSend = can(session.role, "manage_handoffs");
    const destinations = canSend ? await listDestinations(workLocationId) : [];
    return (
      <div className="flex flex-col gap-6">
        {/* What the PDF / Excel header says: the worksheet's name and the day, not the page's text. */}
        <ExportDetails title={`${worksheet.name} worksheet`} details={[]} />
        {heading}
        {actionBar}
        <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <h2 className="pt-1 font-medium">{worksheet.name}: collected, no result yet</h2>
          {awaiting.truncated ? (
            <p className={`${warnCalloutClass} mb-2`}>
              The collection register holds more rows than can be read, so this list may be missing some bottles.
            </p>
          ) : null}
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={thClass}>Day code</th>
                <th className={thClass}>IN</th>
                <th className={thClass}>Patient</th>
                <th className={thClass}>Tests</th>
                <th className={thClass}>Collected</th>
                {canSend ? <th className={thClass}>Send on</th> : null}
              </tr>
            </thead>
            <tbody>
              {awaiting.bottles.map((b) => (
                <tr key={b.collectionEntryId}>
                  <td className={`${tdClass} font-mono`}>{b.dayCode}</td>
                  <td className={`${tdClass} font-mono`}>{b.invoiceNumbers.join(", ")}</td>
                  <td className={tdClass}>{b.initials ?? "-"}</td>
                  <td className={tdClass}>{b.testRefs.join(", ") || "-"}</td>
                  <td className={tdClass}>
                    {formatDay(b.day)}, {timeOf(b.collectedAt)}
                  </td>
                  {canSend ? (
                    <td className={tdClass}>
                      <SendOnButton
                        entryId={b.collectionEntryId}
                        serial={b.serial}
                        workLocationId={workLocationId}
                        destinations={destinations}
                      />
                    </td>
                  ) : null}
                </tr>
              ))}
              {awaiting.bottles.length === 0 ? (
                <tr>
                  <td className={tdClass} colSpan={canSend ? 6 : 5}>
                    Nothing is waiting: every bottle collected in the last {BOTTLE_SEARCH_DAYS} days for this worksheet has a result.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>
      </div>
    );
  }

  const data = await listWorksheetDay({ worksheetCode: worksheet.code, day, locationId: workLocationId }, session);
  const canVoid = can(session.role, "void");
  // The collection register side panel shows names, so it is only for people allowed to view the registers.
  const register = can(session.role, "view_registers")
    ? await listCollectionRegister({ from: day, to: day, locationId: workLocationId })
    : null;
  // Bottles whose result is already on this book, from the day shown onwards, are struck through on the panel.
  const resulted = register
    ? await listResultedInvoiceNumbers({ worksheetCode: worksheet.code, from: day, locationId: workLocationId })
    : new Set<string>();
  // A bottle sent on to another location (waiting or received there) leaves this location's incoming register.
  const sentOn = register ? await listHandoffMarks(register.rows.map((r) => r.id)) : null;
  const registerPanel = register ? (
    <CollectionRegisterPanel
      rows={register.rows.filter((r) => !sentOn?.has(r.id)).map((r) => ({
        id: r.id,
        dayCode: r.dayCode,
        invoiceNumbers: r.invoiceNumbers,
        name: r.patientName,
        hospitalNo: r.hospitalNo,
        testRefs: r.testRefs,
        tests: r.tests,
        time: timeOf(r.collectedAt),
        fits: bottleFitsWorksheet(r.testRefs, worksheet),
        recorded: r.invoiceNumbers.some((n) => {
          const tidy = normalizeInvoiceNumber(n);
          return tidy !== null && resulted.has(tidy);
        }),
      }))}
      worksheetName={worksheet.name}
      dayLabel={formatDay(day)}
      truncated={register.truncated}
    />
  ) : null;
  const hasTestTypes = Boolean(worksheet.testTypes?.length);
  const columnCount = 4 + (hasTestTypes ? 1 : 0) + worksheet.analytes.length + 1;
  // The controls that stand today, so the entry area can show them as entered instead of asking again.
  const standingControls: StandingControl[] = data.rows
    .filter((r) => r.entryKind === "CONTROL" && r.controlNo !== null && !r.voidedAt)
    .map((r) => ({ controlNo: r.controlNo!, title: r.title, values: r.values, time: timeOf(r.enteredAt) }));

  // The day's results table. It goes inside the entry area (today) so the collection register column runs down beside it.
  const resultsTable = (
      <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
        {data.truncated ? (
          <p className={`${warnCalloutClass} mb-2`}>This day holds more rows than can be shown, so the list stops early.</p>
        ) : null}

        <table className={tableClass}>
          {/* Names the table for the PDF and Excel, so the export does not borrow the entry box's "Add a result" heading. */}
          <caption className="sr-only">{`${worksheet.name} worksheet`}</caption>
          <thead>
            <tr>
              <th className={thClass}>Day code</th>
              <th className={thClass}>IN</th>
              <th className={thClass}>Patient</th>
              {hasTestTypes ? <th className={thClass}>Test</th> : null}
              {worksheet.analytes.map((a) => (
                <th key={a.code} className={thClass}>
                  {a.label}
                </th>
              ))}
              <th className={`${thClass} w-12`}>
                <span className="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, index) => {
              const name = r.entryKind === "CONTROL" && r.controlNo ? controlLabel(r.controlNo) : (r.invoiceNumber ?? "this row");
              const notes = [
                r.title ? `Title: ${r.title}` : null,
                r.repeated && !r.voidedAt ? "Repeated" : null,
                r.notInRegister ? "Not in collection register" : null,
              ].filter(Boolean);
              const lines = [
                { label: "Entered by", value: r.enteredByName },
                { label: "Time", value: timeOf(r.enteredAt) },
                ...(r.entryKind === "PATIENT" ? [{ label: "Hospital no.", value: r.hospitalNo ?? "" }] : []),
                ...(worksheet.perRowSerial ? [{ label: "Reagent serial", value: r.reagentSerial ?? "" }] : []),
                ...(notes.length ? [{ label: "Notes", value: notes.join(", ") }] : []),
                ...(r.voidedAt ? [{ label: "Voided", value: r.voidReason ?? "Yes" }] : []),
              ];
              // One centred heading row where the title changes (a duty period with its times, or another title like Call).
              const prev = data.rows[index - 1];
              const newTitle = r.title !== null && (!prev || prev.title !== r.title);
              return (
                <Fragment key={r.id}>
                  {newTitle && r.title !== null ? (
                    <tr data-export-band="1">
                      <th colSpan={columnCount} className={`${thClass} bg-[var(--track)] text-center`}>
                        {labelForName(data.titles, r.title)}
                      </th>
                    </tr>
                  ) : null}
                <tr className={r.voidedAt ? "text-muted line-through decoration-1" : undefined}>
                  <td className={`${tdClass} font-mono`}>{r.dayCode ?? "-"}</td>
                  <td className={tdClass}>
                    <span className={r.entryKind === "CONTROL" ? "font-medium" : "font-mono"}>{name === "this row" ? "-" : name}</span>
                  </td>
                  <td className={tdClass}>{r.initials ?? "-"}</td>
                  {hasTestTypes ? <td className={tdClass}>{r.testType ?? "-"}</td> : null}
                  {worksheet.analytes.map((a) => (
                    <td key={a.code} className={tdClass}>
                      {num(r.values[a.code])}
                    </td>
                  ))}
                  <td className={tdClass}>
                    <RowDetailsButton title={name} lines={lines}>
                      {!r.voidedAt && isToday && mayEnter ? (
                        <RepeatResultButton
                          worksheet={worksheet}
                          workLocationId={workLocationId}
                          row={{
                            id: r.id,
                            invoiceNumber: r.invoiceNumber,
                            collectionEntryId: r.collectionEntryId,
                            controlNo: r.controlNo,
                            title: r.title,
                            values: r.values,
                            testType: r.testType,
                            reagentSerial: r.reagentSerial,
                          }}
                        />
                      ) : null}
                      {!r.voidedAt && canVoid ? (
                        <VoidResultButton
                          resultId={r.id}
                          invoiceNumber={name}
                          worksheetName={worksheet.name}
                          workLocationId={workLocationId}
                        />
                      ) : null}
                    </RowDetailsButton>
                  </td>
                </tr>
                </Fragment>
              );
            })}
            {data.rows.length === 0 ? (
              <tr>
                <td className={tdClass} colSpan={columnCount}>
                  {isToday ? "Nothing entered on this worksheet today yet." : "Nothing was entered on this worksheet that day."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* What the PDF / Excel header says: the worksheet's name and the day, not the page's text (the "You are looking at" note). */}
      <ExportDetails title={`${worksheet.name} worksheet`} details={[{ label: "Date", value: formatDay(day) }]} />
      {heading}
      {actionBar}

      {/* Adding and repeating are offered for today only. On another day the date picker already says which day it is,
          and its Today button goes back, so no note is shown. */}
      {isToday && mayEnter ? (
        // A new worksheet or a new working location starts the entry area over.
        <EntryArea
          key={`${worksheet.code}|${workLocationId}`}
          worksheet={worksheet}
          workLocationId={workLocationId}
          titles={data.titles}
          canAddTitle={canCreate}
          controls={standingControls}
          aside={registerPanel}
        >
          {resultsTable}
        </EntryArea>
      ) : registerPanel ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">{resultsTable}</div>
          <div className="lg:sticky lg:top-4 lg:self-start">{registerPanel}</div>
        </div>
      ) : (
        resultsTable
      )}
    </div>
  );
}

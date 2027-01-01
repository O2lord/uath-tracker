"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Select } from "@/components/ui/Dropdown";
import { Modal } from "@/components/ui/Modal";
import { buttonClass } from "@/components/ui/styles";
import { useToast } from "@/components/ui/Toast";
import {
  CONTROL_NUMBERS,
  controlLabel,
  labelForName,
  normalizeTitle,
  titleForTime,
  titleLabel,
  type TitleDef,
  type Worksheet,
} from "@/lib/worksheets";
import { AddResultPanel } from "./AddResultPanel";
import { AddTitleModal } from "./AddTitleModal";
import { ResultEntryForm } from "./ResultEntryForm";

/** A control that stands today (not voided, not replaced), as the server read it. */
export interface StandingControl {
  controlNo: number;
  /** The title it is filed under (a duty period or another title). */
  title: string | null;
  values: Record<string, number>;
  /** Lagos time, "08:12". */
  time: string;
}

interface Props {
  worksheet: Worksheet;
  workLocationId: string;
  /** Whether the dropdown offers "Add title" (the same permission as Settings). */
  canAddTitle: boolean;
  /** The titles to pick from (Settings), duty periods first. */
  titles: readonly TitleDef[];
  controls: StandingControl[];
  /** A panel shown in its own column beside the controls and the Add panel, starting level with them (the collection register). */
  aside?: ReactNode;
  /** Shown under the Add panel in the same column (the day's results table), so the side panel runs down beside it too. */
  children?: ReactNode;
}

/** The dropdown's "Add title" choice. It opens the pop-up and is never picked as a title. */
const ADD_TITLE = "__add_title__";

const num = (v: number | undefined) => (v === undefined ? "-" : v.toLocaleString("en-GB", { maximumFractionDigits: 6 }));

/**
 * Everything for adding today's results to the open worksheet: a Title dropdown (the duty periods and other titles set in
 * Settings), the Q Control I and II rows for that title on a book that keeps them, and the Add panel for patients. The
 * dropdown follows the clock (the duty period whose times include now) until someone picks another title, and then stays
 * on their pick. The title applies to the controls and to every patient line saved after.
 */
export function EntryArea({ worksheet, workLocationId, canAddTitle, titles, controls, aside, children }: Props) {
  const toast = useToast();
  const [addingTitle, setAddingTitle] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  // null = follow the clock; a string is the person's own pick.
  const [picked, setPicked] = useState<string | null>(null);
  // The clock moves on during a shift, so the title the dropdown starts on follows it.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const byClock = titleForTime(titles, now);
  const selected = picked ?? byClock ?? "";
  // What is sent with each line. Empty (no duty period covers now and nothing is picked) is filed by the server under
  // the duty period of the time it is saved.
  const title = normalizeTitle(selected);
  // The title the controls stand under: the pick, or the clock's duty period when none is picked.
  const effective = title ?? byClock;

  const titleOptions = titles.map((t) => ({ value: t.name, label: titleLabel(t) }));
  const titlePicker = (
    <div className="w-64 max-w-full">
      <Select
        name="title"
        ariaLabel="Title"
        value={selected}
        onChange={(v) => (v === ADD_TITLE ? setAddingTitle(true) : setPicked(v))}
        placeholder="Select title"
        options={canAddTitle ? [{ value: ADD_TITLE, label: "+ Add title" }, ...titleOptions] : titleOptions}
      />
    </div>
  );

  return (
    <div className={`grid gap-x-6 gap-y-3 ${aside ? "lg:grid-cols-[minmax(0,1fr)_auto]" : ""}`}>
      <div className="flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-start-1">
      {worksheet.hasControls ? (
        <div>
          <button type="button" onClick={() => setControlsOpen(true)} className={buttonClass}>
            Controls
          </button>
        </div>
      ) : null}

      {worksheet.hasControls && controlsOpen ? (
        <Modal title={`Controls${effective ? `, ${labelForName(titles, effective)}` : ""}`} onClose={() => setControlsOpen(false)} wide>
          <div className="flex flex-col gap-5">
            {CONTROL_NUMBERS.map((n) => {
              const standing = controls.find((c) => c.controlNo === n && (c.title ?? null) === effective);
              return (
                <div key={`${n}-${effective ?? ""}`} className="flex flex-col gap-2">
                  <p className="text-sm font-medium">{controlLabel(n)}</p>
                  {standing ? (
                    <p className="text-sm">
                      {worksheet.analytes.map((a) => `${a.label} ${num(standing.values[a.code])}`).join(", ")}
                      <span className="ml-2 text-xs text-zinc-500">Entered {standing.time}. To change it, use Repeat on its row below.</span>
                    </p>
                  ) : (
                    <ResultEntryForm
                      worksheet={worksheet}
                      workLocationId={workLocationId}
                      controlNo={n}
                      title={title}
                      focusOnMount={false}
                      onSaved={(message) => toast?.success(message)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </Modal>
      ) : null}

      <AddResultPanel worksheet={worksheet} workLocationId={workLocationId} title={title ?? ""} titlePicker={titlePicker} />
      {addingTitle ? (
        <AddTitleModal
          workLocationId={workLocationId}
          onClose={() => setAddingTitle(false)}
          onAdded={(name) => {
            setPicked(name);
            setAddingTitle(false);
            toast?.success(`${name} added.`);
          }}
        />
      ) : null}
      {children ? <div className="mt-3">{children}</div> : null}
      </div>

      {aside ? <div className="lg:sticky lg:top-4 lg:col-start-2 lg:row-start-1 lg:self-start">{aside}</div> : null}
    </div>
  );
}

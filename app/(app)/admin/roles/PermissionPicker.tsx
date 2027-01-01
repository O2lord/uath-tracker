"use client";

import { useEffect, useRef, useState } from "react";
import {
  PERMISSION_MODULES,
  type PermissionCard,
  type PermissionItem,
  type PermissionModule,
  type StoredPermission,
} from "@/server/auth/permissions";

// The permission picker on Admin > Roles, laid out like the staff portal's role screen: a module per sidebar section, a
// card per page inside it, a select-all tick on each card, "Open the ... subsection" first in each card, and an
// "Also selects ..." line under a permission that pulls others in.
//
// The ticks live in this component's state and travel with the form as repeated hidden "permissions" fields, so the
// save action reads them the same way it always did.

interface Where {
  item: PermissionItem;
  module: PermissionModule;
  cardTitle: string;
}

const WHERE = new Map<StoredPermission, Where>();
for (const permissionModule of PERMISSION_MODULES) {
  for (const card of permissionModule.cards) {
    for (const item of card.items) WHERE.set(item.permission, { item, module: permissionModule, cardTitle: card.title });
  }
}

/** A permission and everything it also selects, all the way down. */
function closure(permission: StoredPermission, seen: Set<StoredPermission> = new Set()): Set<StoredPermission> {
  if (seen.has(permission)) return seen;
  seen.add(permission);
  for (const next of WHERE.get(permission)?.item.also ?? []) closure(next, seen);
  return seen;
}

/** For each permission, the ones that select it. Unticking it unticks them, so no tick is left that needs it. */
const DEPENDENTS = new Map<StoredPermission, StoredPermission[]>();
for (const permission of WHERE.keys()) {
  for (const needed of closure(permission)) {
    if (needed === permission) continue;
    const list = DEPENDENTS.get(needed) ?? [];
    list.push(permission);
    DEPENDENTS.set(needed, list);
  }
}

function apply(current: ReadonlySet<StoredPermission>, targets: readonly StoredPermission[], on: boolean): Set<StoredPermission> {
  const next = new Set(current);
  for (const target of targets) {
    if (on) {
      for (const permission of closure(target)) next.add(permission);
    } else {
      next.delete(target);
      for (const dependent of DEPENDENTS.get(target) ?? []) next.delete(dependent);
    }
  }
  return next;
}

/** "Also selects View stock requests.", naming what else gets ticked. */
function alsoText(item: PermissionItem): string | null {
  if (!item.also || item.also.length === 0) return null;
  const parts = item.also.map((permission) => {
    const where = WHERE.get(permission);
    return where ? where.item.label : permission;
  });
  return `Also selects ${parts.join(" ")}`;
}

function Tick({
  checked,
  indeterminate = false,
  disabled = false,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  label?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 h-4 w-4 shrink-0 accent-brand"
    />
  );
}

export function PermissionPicker({ selected, locked = false }: { selected: readonly StoredPermission[]; locked?: boolean }) {
  const [chosen, setChosen] = useState<ReadonlySet<StoredPermission>>(() => new Set(selected));
  const change = (targets: readonly StoredPermission[], on: boolean) => setChosen((current) => apply(current, targets, on));

  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-sm font-semibold">Permissions</legend>
      {/* Ticked boxes arrive as repeated "permissions" fields. A locked role keeps its permissions, so nothing is sent for it. */}
      {locked ? null : [...chosen].map((p) => <input key={p} type="hidden" name="permissions" value={p} />)}
      <div className="flex max-h-[55vh] flex-col gap-2.5 overflow-y-auto pr-1">
        {PERMISSION_MODULES.map((module) => (
          <ModuleBlock key={module.title} module={module} chosen={chosen} locked={locked} change={change} />
        ))}
      </div>
    </fieldset>
  );
}

function ModuleBlock({
  module,
  chosen,
  locked,
  change,
}: {
  module: PermissionModule;
  chosen: ReadonlySet<StoredPermission>;
  locked: boolean;
  change: (targets: readonly StoredPermission[], on: boolean) => void;
}) {
  const section = module.section;
  // Closed to start with, so any section is one click away without scrolling past the others.
  const [open, setOpen] = useState(false);
  const own = new Set(module.cards.flatMap((c) => c.items.map((i) => i.permission)));
  const ticked = [...own].filter((p) => chosen.has(p)).length;
  return (
    <section className="flex shrink-0 flex-col gap-2.5">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 text-left text-[15px] font-semibold"
        >
          <span>
            <span aria-hidden className="mr-2 inline-block w-3">{open ? "▾" : "▸"}</span>
            {module.title}
          </span>
          <span className="text-xs font-normal text-muted">
            {section && !chosen.has(section) ? "Hidden from menu · " : ""}
            {ticked} of {own.size} ticked
          </span>
        </button>
      </h3>
      {!open ? null : section ? (
        <label className="flex items-start gap-2.5 text-sm">
          <Tick checked={chosen.has(section)} disabled={locked} onChange={(on) => change([section], on)} />
          <span>
            Show the {module.title} section in the menu.
            {module.intro ? <span className="block text-xs text-muted">{module.intro}</span> : null}
            <span className="block text-xs text-muted">Each page below must also be opened for it to show.</span>
          </span>
        </label>
      ) : module.intro ? (
        <p className="text-xs text-muted">{module.intro}</p>
      ) : null}
      {open
        ? module.cards.map((card) => <CardBlock key={card.title} card={card} chosen={chosen} locked={locked} change={change} />)
        : null}
    </section>
  );
}

function CardBlock({
  card,
  chosen,
  locked,
  change,
}: {
  card: PermissionCard;
  chosen: ReadonlySet<StoredPermission>;
  locked: boolean;
  change: (targets: readonly StoredPermission[], on: boolean) => void;
}) {
  const all = card.items.every((i) => chosen.has(i.permission));
  const some = card.items.some((i) => chosen.has(i.permission));
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <label className="flex items-center gap-2.5 border-b border-line px-4 py-2.5 text-sm font-semibold">
        <Tick
          checked={all}
          indeterminate={some}
          disabled={locked}
          label={`Select every permission under ${card.title}`}
          onChange={(on) => change(card.items.map((i) => i.permission), on)}
        />
        {card.title}
      </label>
      <div className="grid gap-x-8 gap-y-3 px-4 py-3 sm:grid-cols-2">
        {card.items.map((item) => {
          const also = alsoText(item);
          return (
            <label key={item.permission} className="flex items-start gap-2.5 text-sm">
              <Tick checked={chosen.has(item.permission)} disabled={locked} onChange={(on) => change([item.permission], on)} />
              <span>
                {item.label}
                {item.hint ? <span className="block text-xs text-muted">{item.hint}</span> : null}
                {also ? <span className="block text-xs text-muted">{also}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

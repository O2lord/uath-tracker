"use client";

import { useState } from "react";
import { Field } from "@/components/ui/Field";
import { MultiSelect } from "@/components/ui/Dropdown";

type Kind = "store" | "outlet" | "lab";

export interface FormRole {
  code: string;
  name: string;
  /** The kinds of place whose section this role has ticked. */
  kinds: Kind[];
}

export interface FormLocation {
  id: string;
  name: string;
  code: string;
  kind: Kind;
}

/**
 * The "Roles" and "Locations" pickers. The first of each is the person's main role and home location (see
 * userFormObject in actions.ts). A location that none of the picked roles has a section for is warned about,
 * but can still be saved.
 */
export function RoleAndLocation({
  roles,
  locations,
  defaultRoles,
  defaultLocations,
}: {
  roles: FormRole[];
  locations: FormLocation[];
  defaultRoles: string[];
  defaultLocations: string[];
}) {
  const [pickedRoles, setPickedRoles] = useState(defaultRoles);
  const [pickedLocations, setPickedLocations] = useState(defaultLocations);

  const allowed = new Set(roles.filter((r) => pickedRoles.includes(r.code)).flatMap((r) => r.kinds));
  const blocked = pickedRoles.length === 0 ? [] : locations.filter((l) => pickedLocations.includes(l.id) && !allowed.has(l.kind));

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Roles" required tip="A person can hold several roles and gets everything any of them allows.">
        <MultiSelect
          name="roleCodes"
          options={roles.map((r) => ({ value: r.code, label: r.name }))}
          defaultValues={defaultRoles}
          onChange={setPickedRoles}
          placeholder="Select roles"
          ariaLabel="Roles"
          required
        />
      </Field>
      <Field
        label="Locations"
        required
        tip="Pick every location this person works at. The first one is their home location. Roles that can work at any location already have all of them."
      >
        <MultiSelect
          name="locationIds"
          options={locations.map((l) => ({ value: l.id, label: `${l.name} (${l.code})`, short: l.code }))}
          defaultValues={defaultLocations}
          onChange={setPickedLocations}
          placeholder="Select locations"
          ariaLabel="Locations"
          required
        />
      </Field>
      {blocked.length > 0 ? (
        <p role="alert" className="rounded-lg border border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:col-span-2">
          No selected role has permission for {blocked.map((l) => `${l.name} (${l.kind})`).join(", ")}. This person will not be
          able to work there. Add a role that covers it, or remove the location.
        </p>
      ) : null}
    </div>
  );
}

import { can, canWorkAtAnyLocation } from "../auth/permissions";

type Person = {
  role: string;
  homeLocationId: string | null;
  workLocationId: string | null;
  locationChoices: string[];
};

/** Whether this person may receive into, or open records of, this location. Assigned locations only, unless their role works anywhere. */
export function mayUseLocation(person: Person, locationId: string | null): boolean {
  if (canWorkAtAnyLocation(person.role)) return true;
  if (!locationId) return false;
  // locationChoices is empty for someone with a single location.
  return person.homeLocationId === locationId || person.locationChoices.includes(locationId);
}

/**
 * What lists are filtered to: the location set in the app bar. `undefined` means everything (a role that works anywhere
 * and has no location set), `null` means nothing (someone with no location).
 */
export function listScope(person: Person): string | null | undefined {
  return person.workLocationId ?? (canWorkAtAnyLocation(person.role) ? undefined : null);
}

/**
 * Reports are organisation-wide for supervisors, admins and auditors (roles that work at any location or see the
 * dashboard for all locations). Everyone else only sees their own locations in reports.
 */
export function seesAllLocations(role: string): boolean {
  return canWorkAtAnyLocation(role) || can(role, "dashboard_all_locations");
}

/**
 * The locations a report list is limited to. `undefined` means every location. Otherwise it is the location the person
 * is working at (an empty list when they have none, so they see nothing).
 */
export function reportScope(person: Person): string[] | undefined {
  if (seesAllLocations(person.role)) return undefined;
  return person.workLocationId ? [person.workLocationId] : [];
}

/** An id no location has, so a filter on it matches nothing. */
export const NO_LOCATION_ID = "00000000-0000-0000-0000-000000000000";

/**
 * The location a register or similar list is limited to: where the person works. A role that works anywhere with none
 * chosen gets `undefined` (every location); anyone else with no location gets an id that matches nothing.
 */
export function registerLocationId(person: Person): string | undefined {
  return person.workLocationId ?? (canWorkAtAnyLocation(person.role) ? undefined : NO_LOCATION_ID);
}

/** Every location a person is assigned to, for opening single records (`undefined` = all locations). */
export function recordScope(person: Person): string[] | undefined {
  if (seesAllLocations(person.role)) return undefined;
  return [...new Set([person.homeLocationId, ...person.locationChoices].filter((id): id is string => Boolean(id)))];
}

/** Whether this person may open a report record (a bottle, batch or location) that sits at this location. */
export function mayViewReportLocation(person: Person, locationId: string | null): boolean {
  if (seesAllLocations(person.role)) return true;
  return mayUseLocation(person, locationId);
}

/** True when a row at `locationId` falls inside `scope` (`undefined` scope lets everything through). */
export function inReportScope(scope: string[] | undefined, locationId: string | null | undefined): boolean {
  if (!scope) return true;
  return Boolean(locationId) && scope.includes(locationId as string);
}

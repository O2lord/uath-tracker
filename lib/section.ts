// Store and Outlet share the same screens (Dashboard, Transfers, Requests, Receive, Stock, Label check). The Store
// group lives under /store (and /dashboard) and works at store locations; the Outlet group lives under /outlet and
// works at outlets (labs, wards, theatres). The /outlet pages are the /store pages served under another address:
// proxy.ts rewrites /outlet/x to /store/x (and /outlet/dashboard to /dashboard), so every permission and menu check
// keeps using the /store addresses. No server-only imports: the sidebar (a client component) uses this too.

export type WorkSection = "store" | "outlet";

/** Pages that only exist for a store. At an outlet they have no Outlet address. */
const STORE_ONLY_PREFIXES = ["/store/stock-in", "/store/item-types"];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** Lab pages that Outlet has too, under its own address: /outlet/usage and /outlet/registers. */
const LAB_SHARED = ["/usage", "/registers"];

/** True for an address under /outlet. */
export function isOutletPath(path: string): boolean {
  return under(path, "/outlet");
}

/** True for the shared pages' own addresses: /dashboard and /store/... (not the store-only pages). */
export function isSharedStorePath(path: string): boolean {
  return under(path, "/dashboard") || (under(path, "/store") && !isStoreOnlyPath(path));
}

/** True for the store-only pages (Stock in, Item types) and everything under them. */
export function isStoreOnlyPath(path: string): boolean {
  return STORE_ONLY_PREFIXES.some((prefix) => under(path, prefix));
}

/** Which section an address belongs to, or null for a page that is in neither (Lab, Reports, Admin, ...). */
export function sectionOfPath(path: string): WorkSection | null {
  if (isOutletPath(path)) return "outlet";
  if (under(path, "/dashboard") || under(path, "/store")) return "store";
  return null;
}

/**
 * A transfer's receive page is /lab/receive/<code> at a lab and /store/receive/<code> (or /outlet/...) anywhere else.
 * Returns the address to move to, or null when this one is already right or is not a receive page.
 */
export function receiveAddressFor(path: string, atLab: boolean): string | null {
  const match = /^\/(store|outlet|lab)\/receive\/([^/]+)$/.exec(path);
  if (!match) return null;
  const [, section, code] = match;
  if (atLab) return section === "lab" ? null : `/lab/receive/${code}`;
  return section === "lab" ? `/store/receive/${code}` : null;
}

/**
 * Stock, Transfers and Requests (and the pages under them) have Lab addresses too. The screens are shared and their links
 * point at /store, so at a lab a /store (or /outlet) address is moved to the /lab one, and back again anywhere else.
 * A list page reached from the sidebar (`fromSidebar`) is left alone, so it still asks the person to change place.
 * Returns the address to move to, or null. Receive pages are handled by receiveAddressFor.
 */
export function labAddressFor(path: string, atLab: boolean, fromSidebar = false): string | null {
  if (!atLab) {
    // Only the pages under a list: the Lab list pages themselves ask for a lab (see needsLab).
    return /^\/lab\/(stock|transfers|requests)\/.+/.test(path) ? path.replace("/lab", "/store") : null;
  }
  const match = /^\/(?:store|outlet)\/(stock|transfers|requests)(\/.+)?$/.exec(path);
  if (!match) return null;
  const [, page, rest = ""] = match;
  // There is no Requests list page: /store/requests itself redirects to a tab on Transfers.
  if (!rest && (fromSidebar || page === "requests")) return null;
  return `/lab/${page}${rest}`;
}

/** Usage and Registers, which have a Lab address and an Outlet one. Returns which of the two this is, or null. */
export function splitSideOf(path: string): "lab" | "outlet" | null {
  const match = /^\/(lab|outlet)\/(?:usage|registers)(?:\/|$)/.exec(path);
  return match ? (match[1] as "lab" | "outlet") : null;
}

// The Lab pages that show the working location's own records. Usage and Registers are not here: they have an Outlet
// address too (see PlaceGate).
const LAB_PAGES = ["/lab/dashboard", "/lab/worksheets", "/lab/transfers", "/lab/stock", "/lab/conversion"];

/** True for a Lab page that only makes sense while working at a lab. */
export function needsLab(path: string): boolean {
  return LAB_PAGES.some((page) => under(path, page));
}

/** The Store or Outlet page that does the same job as a Lab page (Transfers, Stock), or null when there is none. */
export function outsideLabAddress(path: string, type: string): string | null {
  const shared = ["/lab/transfers", "/lab/stock"].find((page) => under(path, page));
  if (!shared) return null;
  return inSection(path.replace("/lab", "/store"), type === "STORE" ? "store" : "outlet");
}

/** True when a location of this type is the right place to work for the section's pages: a store for Store, an outlet or collection point for Outlet. */
export function locationFitsSection(type: string | undefined, section: WorkSection): boolean {
  if (section === "store") return type === "STORE";
  return type === "OUTLET" || type === "COLLECTION_POINT";
}

/** The Outlet address of a shared page: /store/transfers becomes /outlet/transfers, /dashboard becomes /outlet/dashboard. */
export function toOutletPath(path: string): string {
  if (isStoreOnlyPath(path)) return path;
  if (under(path, "/dashboard")) return `/outlet${path}`;
  if (under(path, "/store")) return `/outlet${path.slice("/store".length)}`;
  if (LAB_SHARED.some((page) => under(path, `/lab${page}`))) return `/outlet${path.slice("/lab".length)}`;
  return path;
}

/** The address a /outlet page is served from: /outlet/transfers from /store/transfers, /outlet/dashboard from /dashboard, /outlet/usage from /lab/usage. */
export function toStorePath(path: string): string {
  if (!isOutletPath(path)) return path;
  const rest = path.slice("/outlet".length) || "/dashboard";
  if (under(rest, "/dashboard")) return rest;
  return LAB_SHARED.some((page) => under(rest, page)) ? `/lab${rest}` : `/store${rest}`;
}

/** The address of the same page in the other section (used when the person is working at the other kind of location). */
export function inSection(path: string, section: WorkSection): string {
  return section === "outlet" ? toOutletPath(toStorePath(path)) : toStorePath(path);
}

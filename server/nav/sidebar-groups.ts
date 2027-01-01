import type { Session } from "@/server/auth/session";
import { can, canWorkAtAnyLocation, sidebarFor, type MenuSection } from "@/server/auth/permissions";
import { listLocations } from "@/server/services/catalog.service";
import { locationKeepsWorksheets } from "@/server/services/worksheet.service";
import { usageSideOf, type UsageSide } from "@/lib/usage-section";
import { toOutletPath } from "@/lib/section";
import { ISSUE_AND_RETURN_TABS } from "@/lib/issue-return-tabs";
import { TRANSFER_PAGE_HREFS } from "@/lib/transfer-pages";
import type { SidebarGroup, SidebarLink } from "@/components/nav/SidebarNav";

// The links a person sees, grouped the way the sidebar groups them. The sidebar and the web on the Home page both read
// this, so they always list the same pages for the same person.

/** True when the person is working at a location that is not a store (a lab, ward or theatre). */
export async function isAtOutlet(session: Pick<Session, "workLocationId">): Promise<boolean> {
  if (!session.workLocationId) return false;
  const type = (await listLocations()).find((l) => l.id === session.workLocationId)?.type;
  return type !== undefined && type !== "STORE";
}

// Links are grouped by sidebarFor() (server/auth/permissions.ts), which follows where their page lives, so the address
// matches the sidebar group. Store and Outlet are the same screens, named after where the person is working, with Usage and
// Supervisors and admins, who may work anywhere, see both groups at every location, and the shared pages follow the
// location they have chosen. Usage (Issue, Used for test, Return, Hand-offs, Void: one sidebar entry, under /lab/usage)
// and Registers are listed under Lab and Outlet from each section's own ticks (Admin lists them under both).
const GROUPS: { section: MenuSection; title: string }[] = [
  { section: "store", title: "Store" },
  { section: "outlet", title: "Outlet" },
  { section: "lab", title: "Lab" },
  { section: "reports", title: "Reports" },
  { section: "admin", title: "Admin" },
];

// Issue, Used for test, Return and Void are tabs of one page, so the sidebar shows them as one entry. It sits where the
// first of them would, opens the first one the person may use, and stays highlighted on all of them.
// Transfers, Requests and Receive are one page (Transfers) with the other two as tabs on it, so they fold the same way but
// the entry always opens /store/transfers, whichever of the three the person may use.
const USAGE_HREFS: string[] = ISSUE_AND_RETURN_TABS.map((t) => t.href);
// The links that can be listed under both Lab and Outlet: Usage and Registers.
const SPLIT_HREFS: string[] = [...USAGE_HREFS, "/lab/registers"];

function foldTabs(items: SidebarLink[], hrefs: string[], label: string, options: { icon?: string; href?: string }): SidebarLink[] {
  const first = items.find((i) => hrefs.includes(i.href));
  if (!first) return items;
  return items
    .filter((i) => !hrefs.includes(i.href) || i === first)
    .map((i) => (i === first ? { label, href: options.href ?? first.href, match: hrefs, icon: options.icon } : i));
}

export interface SidebarGroups {
  groups: SidebarGroup[];
  /** The group whose copy of a page that is listed twice lights up: Lab at a lab, otherwise Outlet. */
  activeGroup: string;
}

export async function buildSidebarGroups(session: Session): Promise<SidebarGroups> {
  // What the role may do, narrowed by its menu settings (Admin > Roles > Menu). Stock in only ever goes into a store, so
  // an outlet never lists it, except for supervisors and admins, who see both the Store and Outlet groups at any location.
  const atOutlet = await isAtOutlet(session);
  const allowed = sidebarFor(session.role, { atOutlet, places: session.placeKinds });
  // Lab > Worksheets shows where the working location keeps worksheets, and for anyone who can create them.
  const showsWorksheets =
    allowed.some((i) => i.href === "/lab/worksheets") && session.workLocationId
      ? can(session.role, "manage_test_catalog") || (await locationKeepsWorksheets(session.workLocationId))
      : false;
  const shown = allowed.filter((i) => i.href !== "/lab/worksheets" || showsWorksheets);

  // sidebarFor() has already put each link in the section whose ticks allow it. Admin holds every tick, so its Usage and
  // Registers are listed under both Lab and Outlet. A side with no location of its kind is left out for any-location roles.
  const all = await listLocations();
  const here = usageSideOf(all.find((l) => l.id === session.workLocationId)?.type);
  const anywhere = canWorkAtAnyLocation(session.role);
  const sides: UsageSide[] = (["lab", "outlet"] as const).filter(
    (side) => !anywhere || all.some((l) => l.active && usageSideOf(l.type) === side),
  );
  const listed =
    session.role === "ADMIN" && sides.length > 0
      ? shown.flatMap((i) => (SPLIT_HREFS.includes(i.href) ? sides.map((side) => ({ ...i, section: side })) : [i]))
      : shown;
  const nav = listed.filter((i) => !SPLIT_HREFS.includes(i.href) || !anywhere || sides.length === 0 || sides.includes(i.section as UsageSide));

  const groups: SidebarGroup[] = GROUPS.map((g) => {
    const items = foldTabs(
      foldTabs(
        nav
          .filter((item) => item.section === g.section)
          .map(({ label, href }) => ({ label, href })),
        USAGE_HREFS,
        "Usage",
        {},
      ),
      TRANSFER_PAGE_HREFS,
      "Transfers",
      { icon: "swap", href: "/store/transfers" },
    );
    // The Outlet group has its own addresses for the shared pages (/outlet/transfers, not /store/transfers).
    // A Usage or Registers link says which kind of place it is for, so the layout can ask the person to change to one (see askToChangeUsageLocation).
    const side: UsageSide | undefined = g.section === "lab" || g.section === "outlet" ? g.section : undefined;
    // The lab's receive page has its own address, so Transfers stays highlighted on it.
    const marked = items.map((i) => {
      if (i.href === "/lab/transfers") return { ...i, match: ["/lab/receive", "/lab/requests"] };
      return side && SPLIT_HREFS.includes(i.href) ? { ...i, usageSide: side } : i;
    });
    return {
      title: g.title,
      items: g.section === "outlet" ? marked.map((i) => ({ ...i, href: toOutletPath(i.href), match: i.match?.map(toOutletPath) })) : marked,
    };
  }).filter((g) => g.items.length > 0);

  // Everyone has a Profile section at the foot of the sidebar, like the staff portal's: a heading with the Profile page under it.
  groups.push({ title: "Profile", items: [{ label: "Profile", href: "/profile", icon: "user" }] });

  // Each pair of Lab and Outlet links shares an address, so only the one for the kind of place being worked at lights up.
  return { groups, activeGroup: here === "lab" ? "Lab" : "Outlet" };
}

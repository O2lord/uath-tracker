"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LocationNotice } from "@/components/nav/LocationNotice";
import { PageLoading } from "@/components/ui/PageLoading";
import { USAGE_COOKIE, usageSideOf } from "@/lib/usage-section";
import { inSection, isStoreOnlyPath, locationFitsSection, labAddressFor, needsLab, receiveAddressFor, sectionOfPath, splitSideOf, type WorkSection } from "@/lib/section";

interface Props {
  /** The address and cookies the server saw, used until the browser takes over, so both draw the same thing. */
  serverPath: string;
  serverChose: boolean;
  serverUsage: string | null;
  /** The place being worked at, if one is chosen. */
  here: { name: string; type: string } | null;
  /** Supervisors and admins, who may work anywhere. */
  anywhere: boolean;
  /** Whether "Choose where you work" lets this person change place. */
  canChoose: boolean;
  children: React.ReactNode;
}

const noSubscribe = () => () => {};

function readCookie(name: string): string | null {
  const found = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`));
  return found ? found.slice(name.length + 1) : null;
}

/**
 * Asks the person to change where they work when the page does not fit the place. This is a client component because
 * a layout is not rendered again on a click from one page to another, so a check made there goes stale.
 */
export function PlaceGate({ serverPath, serverChose, serverUsage, here, anywhere, canChoose, children }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false);
  const path = inBrowser ? pathname : serverPath;
  const type = here?.type;

  // The sidebar's cookies last a few seconds, so they are read once for each address and place.
  const { chose, usage } = useMemo(
    () =>
      inBrowser
        ? { chose: readCookie("ct-nav") !== null, usage: readCookie(USAGE_COOKIE) }
        : { chose: serverChose, usage: serverUsage },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inBrowser, path, type],
  );

  // The sidebar's mark is for the one page it opened. Once read it is removed, or a link clicked on that page within the
  // cookie's few seconds would count as a sidebar click and ask for a store instead of moving to the right address.
  useEffect(() => {
    if (inBrowser) document.cookie = "ct-nav=; path=/; max-age=0; samesite=lax";
  }, [inBrowser, path, type]);

  let redirectTo = receiveAddressFor(path, type === "LAB") ?? labAddressFor(path, type === "LAB", chose);
  let notice: React.ReactNode = null;

  const ask = (place: string, pageFor: string) => (
    <LocationNotice title={`Change to ${place}`}>
      {here ? `You are working at ${here.name}, which is not ${place}.` : "You have not chosen where you work."}{" "}
      {canChoose
        ? `Choose ${place} in “Choose where you work” at the top of the page to see this page.`
        : `This page is for ${pageFor}. Ask an admin to give you ${place} to work at.`}
    </LocationNotice>
  );

  if (!redirectTo) {
    // Usage and Registers have two addresses, /lab/... for labs and /outlet/... for other outlets.
    const side = splitSideOf(path);
    const section = sectionOfPath(path);
    if (side) {
      const mine = usageSideOf(type);
      // A sidebar click on this side asks for that kind of place. Any other link moves to the address for where they are.
      if (usage === side ? mine !== side : side === "outlet" && !mine)
        notice = side === "lab" ? ask("a lab", "labs") : ask("an outlet or collection point", "outlets and collection points");
      else if (mine && mine !== side) redirectTo = inSection(path, mine === "outlet" ? "outlet" : "store");
    } else if (section) {
      // Someone who may work anywhere is strict about the kind of place. For everyone else any place that is neither a
      // store nor a lab fits Outlet. A lab never does: its ticks are the Lab ones.
      const fits = (s: WorkSection) =>
        anywhere
          ? locationFitsSection(type, s)
          : here !== null && (s === "store" ? here.type === "STORE" : here.type !== "STORE" && here.type !== "LAB");
      if (!fits(section)) {
        const mine: WorkSection | null = fits("store") ? "store" : fits("outlet") ? "outlet" : null;
        const there = mine ? inSection(path, mine) : path;
        // An ordinary link inside a page is moved to the section they are in. A sidebar click, or Stock in, asks.
        if (!chose && !isStoreOnlyPath(path) && there !== path) redirectTo = there;
        else
          notice =
            section === "store" ? ask("a store", "stores") : ask("an outlet or collection point", "outlets and collection points");
      }
    }
    // The Lab dashboard and Worksheets show one lab's work.
    if (!notice && !redirectTo && needsLab(path) && type !== "LAB") notice = ask("a lab", "labs");
  }

  useEffect(() => {
    if (inBrowser && redirectTo) router.replace(`${redirectTo}${window.location.search}`);
  }, [inBrowser, redirectTo, router]);

  if (redirectTo) return <PageLoading />;
  return <>{notice ?? children}</>;
}

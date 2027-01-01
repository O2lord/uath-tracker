import { Suspense } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getSession, requireSession, ServiceUnavailableError, type Session } from "@/server/auth/session";
import { canOpenPath, canWorkAtAnyLocation } from "@/server/auth/permissions";
import { listLocations } from "@/server/services/catalog.service";
import { USAGE_COOKIE } from "@/lib/usage-section";
import { receiveAddressFor, toStorePath } from "@/lib/section";
import { buildSidebarGroups, isAtOutlet } from "@/server/nav/sidebar-groups";
import { SyncStatus } from "@/components/offline/SyncStatus";
import { OfflineNotice } from "@/components/offline/OfflineNotice";
import { SidebarBrand, SidebarFrame, SidebarNav } from "@/components/nav/SidebarNav";
import { UserMenu } from "@/components/nav/UserMenu";
import { ChatWidget } from "@/components/chat/ChatWidget";
import { DeviceConnect } from "@/components/nav/DeviceConnect";
import { PageHeader } from "@/components/nav/PageHeader";
import { BACK_SLOT_ID } from "@/lib/back-slot";
import { TITLE_SLOT_ID } from "@/lib/title-slot";
import { PageExport } from "@/components/ui/PageExport";
import { WorkLocationSwitcher } from "@/components/nav/WorkLocationSwitcher";
import { PlaceGate } from "@/components/nav/PlaceGate";
import { PageLoading } from "@/components/ui/PageLoading";
import { ToastProvider } from "@/components/ui/Toast";
import { logoutAction, setWorkLocationAction } from "./actions";

// Everything under (app) needs a signed-in, active user. Pages check their own permission with
// requirePermission(); this layout decides which links to show.
// The session lives in a cookie, so the parts that read it sit in small Suspense boundaries and
// the frame around them (sidebar, top bar, main) stays static.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <SidebarFrame
        sidebar={
          <Suspense fallback={<SidebarBrand />}>
            <SidebarMenu />
          </Suspense>
        }
      >
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Like the staff portal: the page's breadcrumb and title on the left of one card, status and account on the right. */}
          <div className="px-4 pt-4 pb-1 md:px-6">
            <header className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-surface px-4 py-3">
              {/* A page's BackButton is drawn here. */}
              <div id={BACK_SLOT_ID} className="contents" />
              {/* A page's PageTitle is drawn here, and then takes the place of the one worked out from the address. */}
              <div id={TITLE_SLOT_ID} className="peer min-w-0 empty:hidden" />
              <div className="min-w-0 peer-[:not(:empty)]:hidden">
                {/* PageHeader reads the URL (usePathname), so it sits in its own Suspense boundary, like PageExport below. */}
                <Suspense fallback={null}>
                  <PageHeader />
                </Suspense>
              </div>
              <div className="flex-1" />
              <Suspense fallback={null}>
                <TopBar />
              </Suspense>
            </header>
          </div>
          <main className="flex-1 p-4 md:px-6">
            <Suspense fallback={<PageLoading />}>
              <SessionGate>{children}</SessionGate>
            </Suspense>
            {/* PageExport reads the URL (usePathname), so it streams in on its own and never blocks the page. */}
            <Suspense fallback={null}>
              <PageExport />
            </Suspense>
          </main>
        </div>
      </SidebarFrame>
    </ToastProvider>
  );
}

/** Blocks the page content until the visitor is known to be signed in, and has the page switched on in their role's menu settings. */
async function SessionGate({ children }: { children: React.ReactNode }) {
  // The session is per-request, so never prerender this.
  await connection();
  let session: Session;
  try {
    session = await requireSession();
  } catch (e) {
    // Offline or the database unreachable: show a notice instead of throwing, so no error screen appears.
    if (e instanceof ServiceUnavailableError) return <OfflineNotice />;
    throw e;
  }
  // Menu settings (Admin > Roles > Menu): a page switched off for the role is closed even when typed into the address bar.
  // The address comes from proxy.ts. Pages that are not in the sidebar keep their own checks. An /outlet address is the
  // /store page served under another address, so the menu settings are checked against the /store one.
  const requestHeaders = await headers();
  const path = requestHeaders.get("x-pathname");
  const atOutlet = await isAtOutlet(session);
  // A lab has its own address for a transfer's receive page. This runs first, so a lab is not moved to /outlet below.
  const workingAt = (await listLocations()).find((l) => l.id === (session.workLocationId ?? session.homeLocationId));
  const receive = path ? receiveAddressFor(path, workingAt?.type === "LAB") : null;
  if (receive) redirect(receive);
  if (path && !canOpenPath(session.role, toStorePath(path), atOutlet, session.placeKinds)) {
    return (
      <p className="max-w-xl rounded-xl border border-line bg-surface p-4 text-sm">
        Your role does not have this page switched on. Ask an admin if you need it.
      </p>
    );
  }
  // Store pages need a store, Outlet pages an outlet or collection point, and some Lab pages a lab. PlaceGate checks this in
  // the browser, because this layout is not rendered again when the person clicks from one page to another.
  const here = (await listLocations()).find((l) => l.id === session.workLocationId);
  const cookieStore = await cookies();
  const anywhere = canWorkAtAnyLocation(session.role);
  return (
    <PlaceGate
      serverPath={path ?? ""}
      serverChose={cookieStore.has("ct-nav")}
      serverUsage={cookieStore.get(USAGE_COOKIE)?.value ?? null}
      here={here ? { name: here.name, type: here.type } : null}
      anywhere={anywhere}
      canChoose={anywhere || session.locationChoices.length > 1}
    >
      {children}
    </PlaceGate>
  );
}

/** For the chrome around the page: offline just means no menu, SessionGate shows the notice. */
async function getSessionOrNull() {
  // Opt into request-time rendering before anything that could read the clock. SidebarMenu and
  // TopBar both come through here, and each sits inside its own Suspense boundary.
  await connection();
  try {
    return await getSession();
  } catch (e) {
    if (e instanceof ServiceUnavailableError) return null;
    throw e;
  }
}

async function SidebarMenu() {
  // Does not redirect: SessionGate is the one place that sends signed-out visitors to /login.
  const session = await getSessionOrNull();
  if (!session) return <SidebarBrand />;
  // The same grouping feeds the web on the Home page (see server/nav/sidebar-groups.ts).
  const { groups, activeGroup } = await buildSidebarGroups(session);
  return <SidebarNav groups={groups} activeGroup={activeGroup} logoutAction={logoutAction} />;
}

async function TopBar() {
  // Does not redirect: SessionGate handles signed-out visitors.
  const session = await getSessionOrNull();
  if (!session) return null;

  // Where the person is working, set once here for every page. Supervisors and admins choose any location; everyone else
  // sees their own location, read-only, unless an admin gave them several, in which case they switch between those.
  // The name is looked up among all locations so a deactivated home still shows.
  const all = await listLocations();
  const anywhere = canWorkAtAnyLocation(session.role);
  // The list does not depend on the page. When a page does not fit where the person works, SessionGate shows a "Change to..."
  // card instead, and they pick the right place here. Nothing moves them to another location.
  const choices = anywhere ? all.filter((l) => l.active) : all.filter((l) => l.active && session.locationChoices.includes(l.id));

  return (
    <>
      <SyncStatus userId={session.userId} />
      <DeviceConnect />
      <WorkLocationSwitcher
        locations={choices.map((l) => ({ id: l.id, name: l.name }))}
        value={session.workLocationId}
        currentName={all.find((l) => l.id === session.workLocationId)?.name ?? null}
        canChoose={anywhere || session.locationChoices.length > 1}
        setLocationAction={setWorkLocationAction}
      />
      <UserMenu name={session.name} staffId={session.staffId} roleName={session.roleName} />
      <ChatWidget />
    </>
  );
}

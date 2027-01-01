import { redirect } from "next/navigation";
import { LocationNotice } from "@/components/nav/LocationNotice";
import { requireSession } from "@/server/auth/session";

// Where requirePermission() sends someone who may work anywhere, when their role allows a page at another kind of place
// than the one they are working at. Once they change place in the top bar, this returns them to the page.

const PLACES = { store: "a store", outlet: "an outlet or collection point", lab: "a lab" } as const;

export default async function ChangePlacePage({ searchParams }: { searchParams: Promise<{ to?: string; from?: string }> }) {
  const session = await requireSession();
  const { to, from } = await searchParams;
  if (to !== "store" && to !== "outlet" && to !== "lab") redirect("/home");
  // Only an address inside this app is followed back.
  if (session.role.endsWith(`@${to}`)) redirect(from && /^\/(?![/\\])/.test(from) ? from : "/home");

  return (
    <LocationNotice title={`Change to ${PLACES[to]}`}>
      Your role allows this page only at {PLACES[to]}. Choose one in “Choose where you work” at the top of the page.
    </LocationNotice>
  );
}

import { requireSession } from "@/server/auth/session";
import { buildSidebarGroups } from "@/server/nav/sidebar-groups";
import { WebHome } from "@/components/home/WebHome";

export const metadata = { title: "Home" };

// The Home page: the sidebar's links laid out as a spider web. It lists exactly what the sidebar lists for this person, so a
// page switched off for their role (Admin > Roles > Menu) has no thread here either.
export default async function HomePage() {
  const session = await requireSession();
  const { groups } = await buildSidebarGroups(session);
  return <WebHome groups={groups} />;
}

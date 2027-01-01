import { requireAnyPermission } from "@/server/auth/session";
import { can } from "@/server/auth/permissions";
import { listLocations } from "@/server/services/catalog.service";
import { labScope } from "@/lib/lab-scope";
import { LabLocationNotice } from "@/components/ui/LabLocationNotice";
import { ItemTypesScreen, type ItemTypesSearch } from "@/components/item-types/ItemTypesScreen";

export const metadata = { title: "Item types" };

export default async function LabItemTypesPage({ searchParams }: { searchParams: Promise<ItemTypesSearch> }) {
  const session = await requireAnyPermission("view_item_types", "manage_item_types");
  const locations = await listLocations();
  // Item types belong to labs: at a lab only its own are listed (plus those shared by every lab). A store lists all of
  // them; anywhere else, the person is asked to choose a lab.
  const workLocation = locations.find((l) => l.id === session.workLocationId);
  const scope = labScope(workLocation);
  if (scope === null && workLocation?.type !== "STORE") {
    const labNamesToPick = locations.filter((l) => l.type === "LAB" && l.active).map((l) => l.name);
    return <LabLocationNotice title="Item types" what="item types" labs={labNamesToPick} />;
  }
  return (
    <ItemTypesScreen
      searchParams={searchParams}
      mayManage={can(session.role, "manage_item_types")}
      scope={scope}
      basePath="/lab/item-types"
    />
  );
}

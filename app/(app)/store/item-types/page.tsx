import { requireAnyPermission } from "@/server/auth/session";
import { can } from "@/server/auth/permissions";
import { ItemTypesScreen, type ItemTypesSearch } from "@/components/item-types/ItemTypesScreen";

export const metadata = { title: "Item types" };

export default async function StoreItemTypesPage({ searchParams }: { searchParams: Promise<ItemTypesSearch> }) {
  const session = await requireAnyPermission("view_item_types", "manage_item_types");
  // A store supplies every lab, so it lists every lab's items.
  return (
    <ItemTypesScreen
      searchParams={searchParams}
      mayManage={can(session.role, "manage_item_types")}
      scope={null}
      basePath="/store/item-types"
    />
  );
}

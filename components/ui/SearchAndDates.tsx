import { ListFilter } from "@/components/ui/ListFilter";
import { ListSearch } from "@/components/ui/ListSearch";

const DATE_FILTERS = [
  { param: "from", label: "From date", kind: "date" as const },
  { param: "to", label: "To date", kind: "date" as const },
];

/** The left side of a list page's action bar: the search box and the From and To dates. */
export function SearchAndDates({ placeholder }: { placeholder: string }) {
  return (
    <div className="flex items-center gap-2">
      <ListSearch placeholder={placeholder} className="w-full max-w-sm" />
      <ListFilter filters={DATE_FILTERS} />
    </div>
  );
}

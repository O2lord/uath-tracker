import { redirect } from "next/navigation";

// Stock counts are a tab on the Stock page. This is the Lab copy of /store/stock/counts, which lib/section.ts can send
// someone working at a lab to.
export default function LabStockCountRedirect() {
  redirect("/lab/stock?tab=count");
}

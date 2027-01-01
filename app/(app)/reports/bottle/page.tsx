import Link from "next/link";
import { redirect } from "next/navigation";
import { can } from "@/server/auth/permissions";
import { requirePermission } from "@/server/auth/session";
import { tabClass, tabListClass } from "@/components/ui/styles";
import { BottleSearch } from "./BottleSearch";
import { PatientSearch } from "./PatientSearch";

export const metadata = { title: "Bottle history" };

export default async function BottleSearchPage({ searchParams }: { searchParams: Promise<{ serial?: string; by?: string }> }) {
  const session = await requirePermission("view_reports");
  const { serial, by } = await searchParams;
  if (serial?.trim()) redirect(`/reports/bottle/${encodeURIComponent(serial.trim().toUpperCase())}`);
  const byPatient = by === "patient";

  return (
    <div className="flex flex-col gap-4">
      <h1 className="sr-only">Bottle history</h1>
      {/* Links, not hidden panels: the serial box keeps hold of the cursor, so it must not be on the patient view. */}
      <nav aria-label="Search by" className={`${tabListClass} max-w-md`}>
        <Link href="/reports/bottle" className={tabClass(!byPatient)}>
          Bottle
        </Link>
        <Link href="/reports/bottle?by=patient" className={tabClass(byPatient)}>
          Patient
        </Link>
      </nav>
      {byPatient ? (
        <PatientSearch byName={can(session.role, "view_registers")} />
      ) : (
        <div className="max-w-md">
          <BottleSearch />
        </div>
      )}
    </div>
  );
}

import { EyeLink } from "@/components/ui/EyeLink";
import { can } from "@/server/auth/permissions";

/**
 * A bottle's serial on the Stock pages. It links only to a page this person may open: the bottle's history for someone
 * who sees reports, the issued bottle for someone who issues. Anyone else (a store keeper) gets plain text, since a
 * link would only send them to Home.
 */
export function bottleHref(serial: string, role: string): string | null {
  const enc = encodeURIComponent(serial);
  return can(role, "view_reports") ? `/reports/bottle/${enc}` : can(role, "issue") ? `/lab/usage/issue/${enc}` : null;
}

/** The serial with its eye on the left, for a list that has no Actions column. */
export function BottleLink({ serial, role }: { serial: string; role: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <BottleEye serial={serial} role={role} />
      <span className="font-mono">{serial}</span>
    </span>
  );
}

/** The eye for a bottle's row; nothing for someone who has no page to open. */
export function BottleEye({ serial, role }: { serial: string; role: string }) {
  const href = bottleHref(serial, role);
  return href ? <EyeLink href={href} label={`View ${serial}`} /> : null;
}

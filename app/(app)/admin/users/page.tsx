import { requireAnyPermission } from "@/server/auth/session";
import { can, scopePermissions, sectionKindOf } from "@/server/auth/permissions";
import { listUsers } from "@/server/services/users.service";
import { listActiveLocations } from "@/server/services/catalog.service";
import { listRoleOptions } from "@/server/services/roles.service";
import { ActionForm } from "@/components/forms/ActionForm";
import { RowFormDialog } from "@/components/forms/FormDialog";
import { Field } from "@/components/ui/Field";
import { PhotoPicker } from "@/components/forms/PhotoPicker";
import { staffPhotoUrl } from "@/server/services/staff-photo.service";
import { actionBarClass, inputClass, tableClass, tdClass, thClass } from "@/components/ui/styles";
import { ListSearch } from "@/components/ui/ListSearch";
import { ListFilter } from "@/components/ui/ListFilter";
import { setUserActiveAction, updateUserAction } from "./actions";
import { NewAccountDialog } from "./NewAccountDialog";
import { ResetPasswordButton } from "./ResetPasswordButton";
import { RoleAndLocation, type FormLocation, type FormRole } from "./RoleAndLocation";

export const metadata = { title: "Users" };

type UserRow = Awaited<ReturnType<typeof listUsers>>[number];
const KINDS = ["store", "outlet", "lab"] as const;

/** Up to two initials of a name, for the circle shown while someone has no photo. */
function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function Avatar({ name, photoPath }: { name: string; photoPath: string | null }) {
  const url = staffPhotoUrl(photoPath);
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-brand-soft text-xs font-semibold">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- a signed-in-only app route, shown as is
        <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" />
      ) : (
        <span aria-hidden>{initialsOf(name)}</span>
      )}
    </span>
  );
}

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; role?: string; status?: string }>;
}) {
  const session = await requireAnyPermission("view_users", "manage_users");
  // view_users lists the accounts read-only; creating, editing, resetting passwords and switching off need manage_users.
  const mayManage = can(session.role, "manage_users");
  const [userRows, locations, roleRows] = await Promise.all([listUsers(), listActiveLocations(), listRoleOptions()]);
  // Admin (locked) covers every kind of place; any other role covers those whose section it has ticked.
  const roleOptions: FormRole[] = roleRows.map((r) => ({
    code: r.code,
    name: r.name,
    kinds: KINDS.filter((k) => r.locked || scopePermissions(r.permissions, k).includes(`section_${k}`)),
  }));
  const locationOptions: FormLocation[] = locations.map((l) => ({ id: l.id, name: l.name, code: l.code, kind: sectionKindOf(l.type) }));
  const allRows = userRows.map((r) => ({
    ...r,
    roleName: [r.roleName, ...roleRows.filter((o) => r.extraRoleCodes.includes(o.code)).map((o) => o.name)].join(", "),
  }));
  const sp = await searchParams;
  const needle = (sp.q ?? "").trim().slice(0, 100).toLowerCase();
  // The search looks at what the table shows; the filter narrows by role and status.
  const rows = allRows.filter(
    (r) =>
      (!sp.role || r.role === sp.role || r.extraRoleCodes.includes(sp.role)) &&
      (sp.status === "active" ? r.active : sp.status === "inactive" ? !r.active : true) &&
      (!needle ||
        [r.staffId, r.name, r.email ?? "", r.roleName, r.homeLocationName ?? ""].join(" ").toLowerCase().includes(needle)),
  );

  const heading = (
    <>
      <h1 className="sr-only">Users</h1>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-96">
          <ListSearch placeholder="Search staff ID, name, email, role or location" />
        </div>
        <ListFilter
          filters={[
            { param: "role", label: "Role", options: [{ value: "", label: "All roles" }, ...roleOptions.map((r) => ({ value: r.code, label: r.name }))] },
            {
              param: "status",
              label: "Status",
              options: [
                { value: "", label: "All statuses" },
                { value: "active", label: "Active" },
                { value: "inactive", label: "Inactive" },
              ],
            },
          ]}
        />
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-6">
      {!mayManage ? (
        <div className={actionBarClass}>
          {heading}
          <div data-export-slot className="contents" />
        </div>
      ) : null}
      {mayManage ? (
      <NewAccountDialog header={heading}>
        <PhotoPicker name="photo" />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Staff ID">
            <input name="staffId" required autoCapitalize="characters" placeholder="e.g. UATH/STF/001" className={inputClass} />
          </Field>
          <Field label="Full name">
            <input name="name" required className={inputClass} />
          </Field>
        </div>
        <Field label="Email" tip="Their login details are sent here, and so are PIN reset links. Each person needs their own address.">
          <input name="email" type="email" required autoComplete="off" className={inputClass} />
        </Field>
        <RoleAndLocation
          locations={locationOptions}
          roles={roleOptions}
          defaultRoles={roleOptions.some((r) => r.code === "DISTRIBUTOR") ? ["DISTRIBUTOR"] : []}
          defaultLocations={[]}
        />
        <p className="text-sm text-zinc-500">A 6-character PIN is generated and emailed to them when you create the account.</p>
      </NewAccountDialog>
      ) : null}

      <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Staff ID</th>
              <th className={thClass}>Name</th>
              <th className={thClass}>Email</th>
              <th className={thClass}>Role</th>
              <th className={thClass}>Home location</th>
              <th className={thClass}>Status</th>
              {mayManage ? <th className={thClass}>Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className={tdClass}>{row.staffId}</td>
                <td className={tdClass}>
                  <div className="flex items-center gap-2">
                    <Avatar name={row.name} photoPath={row.photoPath} />
                    <span>{row.name}</span>
                  </div>
                </td>
                <td className={tdClass}>{row.email ?? "-"}</td>
                <td className={tdClass}>{row.roleName}</td>
                <td className={tdClass}>
                  {row.homeLocationName ?? "-"}
                  {row.extraLocationIds.length > 0 ? (
                    <span className="block text-sm text-muted">
                      Also: {locations.filter((l) => row.extraLocationIds.includes(l.id)).map((l) => l.code).join(", ")}
                    </span>
                  ) : null}
                </td>
                <td className={tdClass}>{row.active ? "Active" : "Inactive"}</td>
                {mayManage ? (
                <td className={tdClass}>
                  <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
                    <RowFormDialog buttonLabel="Edit" title={`Edit ${row.staffId}`}>
                      <EditForm row={row} locations={locationOptions} roles={roleOptions} />
                    </RowFormDialog>
                    {row.id === session.userId ? null : (
                      <ActionForm
                        action={setUserActiveAction}
                        submitLabel={row.active ? "Deactivate" : "Activate"}
                        compact
                        className="flex items-center"
                        confirm={row.active ? `Deactivate ${row.staffId}?` : undefined}
                        danger={row.active}
                      >
                        <input type="hidden" name="id" value={row.id} />
                        <input type="hidden" name="active" value={row.active ? "false" : "true"} />
                      </ActionForm>
                    )}
                  </div>
                </td>
                ) : null}
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td className={tdClass} colSpan={mayManage ? 7 : 6}>
                  No staff accounts match.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function EditForm({ row, locations, roles }: { row: UserRow; locations: FormLocation[]; roles: FormRole[] }) {
  return (
    <ActionForm
      action={updateUserAction}
      submitLabel="Save"
      resetOnSuccess={false}
      extraActions={<ResetPasswordButton userId={row.id} staffId={row.staffId} />}
    >
      <input type="hidden" name="id" value={row.id} />
      <PhotoPicker name="photo" currentUrl={staffPhotoUrl(row.photoPath)} initials={initialsOf(row.name)} />
      <Field label="Full name">
        <input name="name" required defaultValue={row.name} className={inputClass} />
      </Field>
      <Field
        label="Email"
        tip={row.email ? "Where their PIN reset links go." : "This account has no email yet, so they cannot use Forgot PIN. Add one."}
      >
        <input name="email" type="email" defaultValue={row.email ?? ""} autoComplete="off" className={inputClass} />
      </Field>
      <RoleAndLocation
        locations={locations}
        roles={roles}
        defaultRoles={[row.role, ...row.extraRoleCodes]}
        // A location switched off since it was ticked is dropped, so it does not block saving the form.
        defaultLocations={[row.homeLocationId, ...row.extraLocationIds].filter(
          (id): id is string => !!id && locations.some((l) => l.id === id),
        )}
      />
    </ActionForm>
  );
}

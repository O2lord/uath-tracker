"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/server/auth/session";
import { createUser, resetUserPassword, setUserActive, updateUser } from "@/server/services/users.service";
import { appBaseUrl } from "@/server/mail/app-url";
import { toFormError } from "@/server/actions/form-result";
import { formDataToObject, issuesToMessage } from "@/lib/form";
import { adminResetPasswordSchema, setActiveSchema, userCreateSchema, userUpdateSchema } from "@/types/admin";
import { generateTemporaryPin } from "@/server/auth/temp-password";
import type { FormState } from "@/components/forms/form-state";
import { deleteStaffPhoto, saveStaffPhoto } from "@/server/services/staff-photo.service";

const PATH = "/admin/users";

/**
 * The form has one "Roles" and one "Locations" picker. The first role picked is the main role and the first location
 * picked is the home location; the rest are stored as the extra ones.
 */
function userFormObject(formData: FormData): Record<string, unknown> {
  const raw = formDataToObject(formData);
  const ids = typeof raw.locationIds === "string" ? raw.locationIds.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const [home, ...others] = ids;
  delete raw.locationIds;
  raw.homeLocationId = home;
  raw.extraLocationIds = others.join(",");
  const [role, ...moreRoles] =
    typeof raw.roleCodes === "string" ? raw.roleCodes.split(",").map((s) => s.trim()).filter(Boolean) : [];
  delete raw.roleCodes;
  raw.role = role;
  raw.extraRoleCodes = moreRoles.join(",");
  return raw;
}

/** The picture chosen on the form, or null when none was. */
function chosenPhoto(formData: FormData): File | null {
  const file = formData.get("photo");
  return file instanceof File && file.size > 0 ? file : null;
}

/** What creating an account returns. `credentials` is only set when the email could not be sent, so the admin can pass the password on. */
export interface CreateUserState extends FormState {
  credentials?: { staffId: string; password: string; email: string };
}

export async function createUserAction(_prev: FormState, formData: FormData): Promise<CreateUserState> {
  await requirePermission("manage_users");
  const parsed = userCreateSchema.safeParse(userFormObject(formData));
  if (!parsed.success) return { error: issuesToMessage(parsed.error) };
  let photoPath: string | null = null;
  try {
    const photo = chosenPhoto(formData);
    if (photo) photoPath = await saveStaffPhoto(photo);
    const base = await appBaseUrl();
    const created = await createUser(parsed.data, { loginUrl: base ? `${base}/login` : null, photoPath });
    revalidatePath(PATH);
    if (created.emailed) {
      return { message: `Account ${parsed.data.staffId} created. The login details were emailed to ${parsed.data.email}.` };
    }
    return {
      message: `Account ${parsed.data.staffId} created, but the email could not be sent. Give them the password shown on screen.`,
      credentials: { staffId: parsed.data.staffId, password: created.temporaryPassword, email: parsed.data.email },
    };
  } catch (err) {
    await deleteStaffPhoto(photoPath); // the account was not made, so do not leave its picture behind
    return toFormError(err);
  }
}

export async function updateUserAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requirePermission("manage_users");
  const parsed = userUpdateSchema.safeParse(userFormObject(formData));
  if (!parsed.success) return { error: issuesToMessage(parsed.error) };
  let photoPath: string | undefined;
  try {
    const photo = chosenPhoto(formData);
    if (photo) photoPath = await saveStaffPhoto(photo);
    await updateUser({ ...parsed.data, photoPath }, session.userId);
  } catch (err) {
    await deleteStaffPhoto(photoPath);
    return toFormError(err);
  }
  revalidatePath(PATH);
  return { message: "Saved." };
}

export async function setUserActiveAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requirePermission("manage_users");
  const parsed = setActiveSchema.safeParse(formDataToObject(formData));
  if (!parsed.success) return { error: issuesToMessage(parsed.error) };
  try {
    await setUserActive(parsed.data.id, parsed.data.active, session.userId);
  } catch (err) {
    return toFormError(err);
  }
  revalidatePath(PATH);
  return { message: "Saved." };
}

export interface ResetPasswordState extends FormState {
  /** The new password, returned once so the admin can pass it on. */
  password?: string;
}

export async function resetPasswordAction(_prev: FormState, formData: FormData): Promise<ResetPasswordState> {
  await requirePermission("manage_users");
  const parsed = adminResetPasswordSchema.safeParse(formDataToObject(formData));
  if (!parsed.success) return { error: issuesToMessage(parsed.error) };
  try {
    // A 6-character PIN of capitals and digits that cannot be mistaken for each other, easy to read out or type.
    const password = generateTemporaryPin();
    await resetUserPassword(parsed.data.id, password);
    return { message: "PIN reset.", password };
  } catch (err) {
    return toFormError(err);
  }
}

import "server-only";
import { randomUUID } from "node:crypto";
import { ValidationError } from "../domain/errors";
import { deleteObject, putObject } from "../storage/s3";

// Profile pictures of staff accounts. The files sit in the same object storage as the sign-in pictures, under names
// the app generates ("staff-<uuid>.jpg"), and reach the browser through app/api/staff-photo, for signed-in staff only.

export const MAX_STAFF_PHOTO_BYTES = 5 * 1024 * 1024;

const TYPES: Record<string, { ext: string; matches: (b: Uint8Array) => boolean }> = {
  "image/jpeg": { ext: "jpg", matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", matches: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  // "RIFF" .... "WEBP"
  "image/webp": {
    ext: "webp",
    matches: (b) =>
      b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
};

/** The name a stored photo must have. The route that serves photos checks the same shape. */
export const STAFF_PHOTO_NAME = /^staff-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export const staffPhotoUrl = (photoPath: string | null | undefined): string | null =>
  photoPath ? `/api/staff-photo/${encodeURIComponent(photoPath)}` : null;

/** Checks the picture and stores it. Returns the object name to keep on the user's row. */
export async function saveStaffPhoto(file: File): Promise<string> {
  if (file.size > MAX_STAFF_PHOTO_BYTES) throw new ValidationError("The photo is larger than 5 MB. Choose a smaller one.");
  const type = TYPES[file.type];
  if (!type) throw new ValidationError("Only JPG, PNG and WebP photos can be uploaded");
  const bytes = await file.arrayBuffer();
  // The browser's file type is only a claim, so check the first bytes really are that kind of picture.
  if (!type.matches(new Uint8Array(bytes.slice(0, 16)))) {
    throw new ValidationError("That file is not a valid JPG, PNG or WebP photo");
  }
  const name = `staff-${randomUUID()}.${type.ext}`;
  await putObject(name, new Uint8Array(bytes), file.type);
  return name;
}

/** Best-effort removal of a photo that is no longer used. */
export async function deleteStaffPhoto(photoPath: string | null | undefined): Promise<void> {
  if (photoPath) await deleteObject(photoPath);
}

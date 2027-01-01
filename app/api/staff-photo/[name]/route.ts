import { NextResponse } from "next/server";
import { getSession } from "@/server/auth/session";
import { getObject } from "@/server/storage/s3";
import { STAFF_PHOTO_NAME } from "@/server/services/staff-photo.service";

// GET /api/staff-photo/<name> -> one staff member's profile picture. Signed-in staff only.
// Only names the app itself generates are passed on to storage, so nothing else in it can be asked for.

const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const session = await getSession();
  if (!session) return new NextResponse(null, { status: 401 });

  const { name } = await params;
  const ext = name.match(STAFF_PHOTO_NAME)?.[1];
  if (!ext) return new NextResponse(null, { status: 404 });

  try {
    const stored = await getObject(name);
    if (!stored) return new NextResponse(null, { status: 404 });
    return new NextResponse(stored.body, {
      headers: {
        "Content-Type": TYPES[ext],
        "X-Content-Type-Options": "nosniff",
        // A name is never reused for another photo, but this one is for signed-in staff, so no shared caches.
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  } catch (err) {
    console.error("[staff-photo]", err);
    return new NextResponse(null, { status: 502 });
  }
}

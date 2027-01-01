import { NextResponse } from "next/server";
import { z } from "zod";
import { apiFailure } from "@/server/auth/api-guard";
import { canWorkAtAnyLocation } from "@/server/auth/permissions";
import { getSession } from "@/server/auth/session";
import { ValidationError } from "@/server/domain/errors";
import { listActiveLocations } from "@/server/services/catalog.service";
import { describeSession } from "@/server/services/extension.service";
import { setWorkLocation } from "@/server/services/work-location.service";

// GET  /api/ext/location -> who and where the person is now, and the places they may switch to (the panel's picker).
// POST /api/ext/location { locationId } -> work at another place. Same setting as the website's top bar.
//
// Only a sign-in is asked for, not a permission: a role's ticks depend on the kind of place, so someone at a place
// where they may not issue or return must still be able to switch away from it.

const signInFirst = () => NextResponse.json({ error: "Sign in first" }, { status: 401 });
const bodySchema = z.object({ locationId: z.uuid() });

export async function GET() {
  const session = await getSession();
  if (!session) return signInFirst();
  try {
    const active = await listActiveLocations();
    const mine = canWorkAtAnyLocation(session.role) ? active : active.filter((l) => session.locationChoices.includes(l.id));
    return NextResponse.json({
      user: await describeSession(session),
      locations: mine.map((l) => ({ id: l.id, name: l.name })),
    });
  } catch (err) {
    return apiFailure(err);
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return signInFirst();
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ValidationError("Choose a location from the list");
    // Checks that the place is active and one of this person's.
    await setWorkLocation(session, parsed.data.locationId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiFailure(err);
  }
}

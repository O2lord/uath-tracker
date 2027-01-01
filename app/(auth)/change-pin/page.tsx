import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getSession } from "@/server/auth/session";
import { landingPathFor } from "@/server/auth/permissions";
import { AuthCard } from "../AuthCard";
import { ChangePinForm } from "./ChangePinForm";

export const metadata = { title: "Choose your PIN" };

// Shown right after sign-in to anyone whose PIN was generated for them (a new account, or after an admin reset it).
// requireSession sends them here from every other page until they have chosen their own PIN.
export default function ChangePinPage() {
  return (
    <AuthCard title="Choose your own PIN" subtitle="The PIN you signed in with was made for you. Choose one only you know to continue.">
      <Suspense fallback={null}>
        <ChangePinBody />
      </Suspense>
    </AuthCard>
  );
}

// Reads the session cookie, so it renders per request inside its own Suspense boundary.
async function ChangePinBody() {
  await connection();
  const session = await getSession();
  if (!session) redirect("/login");
  // Already chose a PIN (or never needed to): nothing to do here.
  if (!session.mustChangePassword) redirect(landingPathFor(session.role));
  return <ChangePinForm />;
}

import { AuthCard } from "../AuthCard";
import { ForgotPasswordForm } from "./ForgotPasswordForm";

export const metadata = { title: "Forgot PIN" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard title="Forgot PIN" subtitle="Enter your Staff ID and we will email you a link to choose a new PIN.">
      <ForgotPasswordForm />
    </AuthCard>
  );
}

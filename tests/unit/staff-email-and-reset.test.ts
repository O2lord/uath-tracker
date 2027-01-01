import { describe, expect, it } from "vitest";
import { generateTemporaryPin, TEMP_PIN_LENGTH } from "@/server/auth/temp-password";
import { isValidPin } from "@/server/auth/pin";
import { passwordResetMail, welcomeMail } from "@/server/mail/templates";

describe("generateTemporaryPin", () => {
  it("makes a PIN of 6 capitals and digits", () => {
    for (let i = 0; i < 200; i++) {
      const p = generateTemporaryPin();
      expect(p).toHaveLength(TEMP_PIN_LENGTH);
      expect(p).toMatch(/^[A-Z0-9]{6}$/);
    }
  });

  it("never uses characters that look alike (0 O 1 I)", () => {
    for (let i = 0; i < 200; i++) expect(generateTemporaryPin()).not.toMatch(/[0O1I]/);
  });

  it("does not repeat", () => {
    const seen = new Set(Array.from({ length: 100 }, () => generateTemporaryPin()));
    expect(seen.size).toBe(100);
  });

  it("is always a PIN the login accepts", () => {
    for (let i = 0; i < 200; i++) expect(isValidPin(generateTemporaryPin())).toBe(true);
  });
});

describe("email templates", () => {
  it("puts the staff ID, PIN and sign-in address in the welcome mail", () => {
    const mail = welcomeMail({ to: "a@b.co", name: "Ada", staffId: "UATH/STF/001", password: "Abcd2345wxyz", loginUrl: "https://app.example/login" });
    expect(mail.to).toBe("a@b.co");
    for (const part of ["UATH/STF/001", "Abcd2345wxyz", "https://app.example/login"]) {
      expect(mail.text).toContain(part);
      expect(mail.html).toContain(part);
    }
  });

  it("escapes a name so it cannot add markup to the mail", () => {
    const mail = welcomeMail({ to: "a@b.co", name: '<img src=x onerror="alert(1)">', staffId: "X1", password: "p", loginUrl: "https://app.example/login" });
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;img");
  });

  it("puts the link and its lifetime in the reset mail", () => {
    const mail = passwordResetMail({ to: "a@b.co", name: "Ada", resetUrl: "https://app.example/reset-password?token=abc", minutes: 30 });
    expect(mail.text).toContain("https://app.example/reset-password?token=abc");
    expect(mail.text).toContain("30 minutes");
    expect(mail.html).toContain("https://app.example/reset-password?token=abc");
  });
});

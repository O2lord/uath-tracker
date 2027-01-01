import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../server/auth/password";
import { isValidPin, normalizePin, PIN_LENGTH } from "../../server/auth/pin";

describe("PIN rules", () => {
  it("is 6 characters", () => {
    expect(PIN_LENGTH).toBe(6);
  });

  it("accepts exactly 6 letters and/or digits in any case", () => {
    for (const pin of ["123456", "abcdef", "ABCDEF", "Ab12Cd", " ab12cd "]) expect(isValidPin(pin)).toBe(true);
  });

  it("refuses anything else", () => {
    for (const pin of ["", "12345", "1234567", "ab 123", "ab12c!", "ab-123", "ééééé1"]) expect(isValidPin(pin)).toBe(false);
  });

  it("treats capitals and small letters as the same PIN", () => {
    expect(normalizePin("AbC12d")).toBe("abc12d");
    expect(normalizePin("  AbC12d ")).toBe("abc12d");
  });

  it("verifies a PIN typed in a different case than it was set", async () => {
    const stored = await hashPassword(normalizePin("AbC12d"));
    expect(await verifyPassword(normalizePin("abc12D"), stored)).toBe(true);
    expect(await verifyPassword(normalizePin("ABC12D"), stored)).toBe(true);
    expect(await verifyPassword(normalizePin("abc12e"), stored)).toBe(false);
  });
});

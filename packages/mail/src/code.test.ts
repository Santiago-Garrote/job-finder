import { describe, expect, it } from "vitest";
import { codeIn } from "./code.ts";

describe("codeIn", () => {
  it("finds the one-time code in verification emails", () => {
    expect(codeIn("Confirm your identity", "Your verification code is 482913. It expires in 10 minutes.")).toBe("482913");
    expect(codeIn("JPMorgan Chase - PIN", "Use this PIN to continue your application: 7731")).toBe("7731");
    expect(codeIn("Tu código de verificación", "Ingresá el código 5520 19 para continuar")).toBe("5520");
    expect(codeIn("Code de vérification", "Votre code : 90817364")).toBe("90817364");
    expect(codeIn("Verify your email", "Hi Santiago,\n\n318842\n\nEnter it on the page to continue.")).toBe("318842");
    expect(codeIn("Your code", "348120 is your one-time passcode")).toBe("348120");
  });

  it("leaves ordinary emails alone: years, prices, order numbers", () => {
    expect(codeIn("Thanks for applying", "We received your application on 15 Nov 2026. Reference 2026.")).toBeNull();
    expect(codeIn("Your order", "Order 123456 shipped, total $1500")).toBeNull();
    expect(codeIn("Interview", "Call me at 5491123456789 tomorrow")).toBeNull();
  });
});

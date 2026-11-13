import { describe, expect, it } from "vitest";
import { Profile } from "@jf/core";
import { signature } from "./email.ts";
import { cleanRoute } from "./route.ts";

describe("cleanRoute", () => {
  it("keeps a real address or link, with the subject and instructions", () => {
    expect(cleanRoute({ method: "email", email: "mailto:Jobs@Acme.io ", url: null, subject: " HN ", instructions: "Send a GitHub link." })).toEqual({
      method: "email",
      email: "Jobs@Acme.io",
      url: null,
      subject: "HN",
      instructions: "Send a GitHub link.",
    });
    expect(cleanRoute({ method: "site", email: null, url: "https://jobs.lever.co/acme/1", subject: null, instructions: "" })).toMatchObject({ method: "site", url: "https://jobs.lever.co/acme/1" });
  });
  it("turns anything it can't use into none: an obfuscated address left as is, a link that isn't one", () => {
    expect(cleanRoute({ method: "email", email: "jobs at acme dot com", url: null, subject: null, instructions: "" }).method).toBe("none");
    expect(cleanRoute({ method: "site", email: null, url: "acme.com/careers", subject: null, instructions: "" }).method).toBe("none");
    expect(cleanRoute({ method: "email", email: null, url: null, subject: "HN", instructions: "x" })).toEqual({ method: "none", email: null, url: null, subject: null, instructions: "x" });
  });
});

it("signature: name, phone and links", () => {
  const p = Profile.parse({ basics: { name: "Ada", email: "ada@example.com", phone: "+54 11 5555", links: [{ label: "GitHub", url: "https://github.com/ada" }] } });
  expect(signature(p)).toBe("Ada\n+54 11 5555\nhttps://github.com/ada");
});

it("withoutName drops a last line that's only the name, nothing else", async () => {
  const { withoutName } = await import("./email.ts");
  expect(withoutName("Hi\n\nBest regards,\nAda L. (Dev)\n", "Ada L. (Dev)")).toBe("Hi\n\nBest regards,");
  expect(withoutName("Hi\n\nBest regards,", "Ada")).toBe("Hi\n\nBest regards,");
});

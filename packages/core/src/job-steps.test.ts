import { expect, it } from "vitest";
import { jobStep } from "./job-steps.ts";

it("puts each application in one step", () => {
  expect(jobStep("queued", null)).toBe("send");
  expect(jobStep("needs_attention", null)).toBe("send");
  expect(jobStep("dry_run", null)).toBe("send");
  expect(jobStep("submitted", null)).toBe("waiting");
  expect(jobStep("submitted", "received")).toBe("waiting");
  expect(jobStep("submitted", "viewed")).toBe("waiting");
  expect(jobStep("submitted", "interview")).toBe("talking");
  expect(jobStep("submitted", "assessment")).toBe("talking");
  expect(jobStep("submitted", "rejected")).toBe("closed");
  expect(jobStep("submitted", "ghosted")).toBe("closed");
  expect(jobStep("cancelled", null)).toBe("closed");
});

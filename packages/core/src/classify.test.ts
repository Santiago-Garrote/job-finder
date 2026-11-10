import { expect, it } from "vitest";
import type { z } from "zod";
import { classifySkills } from "./classify.ts";
import type { GenerateObjectRequest, LlmProvider } from "./llm/types.ts";

const llm = (skills: { name: string; category: string }[]): LlmProvider => ({
  name: "fake",
  model: "fake",
  async generateObject<T extends z.ZodType>(_req: GenerateObjectRequest<T>) {
    return { object: { skills } as z.infer<T>, provider: "fake", model: "fake", usage: {} };
  },
});

it("keeps only the skills asked about and reuses existing category spellings", async () => {
  const got = await classifySkills(
    llm([
      { name: "Git", category: "tools" },
      { name: "Jest", category: "Testing" },
      { name: "Invented", category: "Other" },
      { name: "SOLID", category: " " },
    ]),
    { skills: ["Git", "Jest", "SOLID"], existing: ["Tools", "Languages"] },
  );
  expect([...got]).toEqual([
    ["Git", "Tools"],
    ["Jest", "Testing"],
  ]);
});

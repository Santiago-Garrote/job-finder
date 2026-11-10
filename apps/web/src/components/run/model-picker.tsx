"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { LlmChoice } from "@/lib/run-events";

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

/**
 * Per-run provider/model override. Submits `llmBackend` (empty = automatic routing)
 * and `llmModel` (empty = the provider's configured model).
 */
export function ModelPicker({ choices, automatic }: { choices: LlmChoice[]; automatic: string[] }) {
  const [backend, setBackend] = useState("");
  const chosen = choices.find((c) => c.id === backend);
  return (
    // Sized by its container, not the viewport: it also sits in narrow side columns.
    <div className="@container">
      <div className="grid gap-3 @lg:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="llmBackend">AI for this run</Label>
          <select id="llmBackend" name="llmBackend" className={selectClass} value={backend} onChange={(e) => setBackend(e.target.value)}>
            <option value="">Automatic ({automatic.join(" → ") || "none configured"})</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                Only {c.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            {chosen ? "No fallback: if it fails, the run stops and says why." : "Uses the order from Settings, falling back as needed."}
          </p>
        </div>
        {chosen && (
          <div className="grid gap-1.5">
            <Label htmlFor="llmModel">Model</Label>
            {/* Keyed so switching provider resets the field to that provider's default. */}
            <Input key={chosen.id} id="llmModel" name="llmModel" defaultValue={chosen.model} />
            <p className="text-xs text-muted-foreground">
              {chosen.kind === "claude-cli" ? "sonnet, opus, haiku, or a full model id" : "Any model id this provider serves"}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

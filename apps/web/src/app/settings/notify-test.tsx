"use client";

import { Bell } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { sendTestNotification } from "@/server/settings-actions";

/** Send a test through every channel and show how each one did. */
export function NotifyTest() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<Awaited<ReturnType<typeof sendTestNotification>> | null>(null);
  return (
    <div className="grid gap-2">
      <Button size="sm" variant="outline" className="w-fit" disabled={pending} onClick={() => start(async () => setResult(await sendTestNotification()))}>
        <Bell /> {pending ? "Sending…" : "Send a test"}
      </Button>
      {result && !result.ok && <p className="text-destructive">{result.error}</p>}
      {result?.ok &&
        result.results.map((r) => (
          <p key={r.channel} className={r.ok ? "text-success" : "text-destructive"}>
            {r.channel}: {r.ok ? "sent" : r.error}
          </p>
        ))}
    </div>
  );
}

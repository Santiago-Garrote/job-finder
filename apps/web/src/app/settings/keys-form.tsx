"use client";

import type { SecretStatus } from "@jf/db";
import { Loader2, Save } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveSecret } from "@/server/settings-actions";

const SOURCE = {
  app: "saved here",
  env: "from the server's environment",
  broken: "saved under another master key: paste it again",
} as const;

/** One key: where it comes from and its last characters; paste a new one or clear it. Never shows the value. */
function KeyRow({ s, canSave }: { s: SecretStatus; canSave: boolean }) {
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  const plain = s.name === "GMAIL_USER";
  const run = (v: string | null) =>
    start(async () => {
      const res = await saveSecret(s.name, v);
      if (res.ok) {
        setValue("");
        toast.success(v === null ? `${s.label} cleared` : `${s.label} saved`);
      } else toast.error(res.error);
    });

  return (
    <div className="grid gap-2 border-b border-border pb-4 last:border-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-medium">{s.label}</span>
        <span className="text-xs text-muted-foreground">
          {s.source ? (
            <>
              <span className={s.source === "broken" ? "text-destructive" : "text-success"}>●</span> {SOURCE[s.source]}
              {s.shown && <span className="font-mono"> · {plain ? s.shown : `…${s.shown}`}</span>}
              {s.savedAt && ` · ${new Date(s.savedAt).toLocaleDateString()}`}
            </>
          ) : (
            "not set"
          )}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{s.hint}</p>
      {canSave && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(value);
          }}
        >
          <Input
            type={plain ? "email" : "password"}
            autoComplete="off"
            placeholder={s.source ? "Paste a new one to replace it" : "Paste it here"}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="min-w-0 flex-1 font-mono text-xs"
          />
          <Button type="submit" size="sm" disabled={pending || !value.trim()}>
            {pending ? <Loader2 className="animate-spin" /> : <Save />} Save
          </Button>
          {s.source === "app" || s.source === "broken" ? (
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(null)}>
              Clear
            </Button>
          ) : null}
        </form>
      )}
    </div>
  );
}

export function KeysForm({ secrets, canSave }: { secrets: SecretStatus[]; canSave: boolean }) {
  return (
    <div className="grid gap-4">
      {secrets.map((s) => (
        <KeyRow key={s.name} s={s} canSave={canSave} />
      ))}
    </div>
  );
}

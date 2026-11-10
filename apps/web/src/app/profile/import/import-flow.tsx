"use client";

import type { ProfileInput } from "@jf/core";
import { Loader2, Sparkles } from "lucide-react";
import { useState, useTransition } from "react";
import { ProfileEditor } from "@/components/profile-editor/editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { importProfileAction } from "@/server/actions";

export function ImportFlow() {
  const [draft, setDraft] = useState<ProfileInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (draft) {
    return (
      <div className="grid gap-4">
        <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          Check every section against your CV, then add the skills each bullet shows and your form answers. Saving replaces your
          current profile.
        </p>
        <ProfileEditor initial={draft} version={null} afterSave="/profile" />
      </div>
    );
  }

  return (
    <Card>
      <CardContent>
        <form
          className="grid gap-4"
          action={(fd) =>
            start(async () => {
              setError(null);
              const res = await importProfileAction(fd);
              if (res.ok) setDraft(res.draft);
              else setError(res.error);
            })
          }
        >
          <div className="grid gap-1.5">
            <Label htmlFor="file">CV as PDF</Label>
            <Input id="file" name="file" type="file" accept="application/pdf" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="text">…or paste it</Label>
            <Textarea id="text" name="text" placeholder="Paste your CV text here" className="min-h-64" />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={pending} className="w-fit">
            {pending ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {pending ? "Reading your CV… (up to a minute)" : "Import"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

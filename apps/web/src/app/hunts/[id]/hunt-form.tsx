"use client";

import type { jobHunt } from "@jf/db";
import { Loader2, Save, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { TextAreaField, TextField } from "@/components/profile-editor/fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { deleteHunt, moveSearch, saveHunt } from "@/server/hunt-actions";
import { selectClass } from "@/app/campaigns/new-campaign";

/** What the hunt is after, and its pause switch. */
export function HuntForm({ hunt: h }: { hunt: typeof jobHunt.$inferSelect }) {
  const [v, setV] = useState({ name: h.name, goal: h.goal, yes: h.yes, paused: h.paused });
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Card>
      <CardHeader>
        <CardTitle>The search</CardTitle>
        <CardDescription>What you&apos;re after in this track. Its queries find the jobs; your profile is what every application may claim.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Name" value={v.name} onChange={(name) => setV({ ...v, name })} />
          <TextField label="What a yes looks like" hint="An interview, an offer, a first contract." value={v.yes} onChange={(yes) => setV({ ...v, yes })} />
          <TextAreaField
            label="What you want"
            hint="Role, level, kind of work, where, pay. For example: junior or trainee backend, full-time, remote or Buenos Aires."
            value={v.goal}
            onChange={(goal) => setV({ ...v, goal })}
            className="sm:col-span-2"
          />
        </div>
        <label className="flex items-start gap-3 text-sm">
          <Switch checked={v.paused} onCheckedChange={(paused) => setV({ ...v, paused })} className="mt-0.5" />
          <span className="grid gap-0.5">
            <span className="font-medium">Paused</span>
            <span className="text-xs text-muted-foreground">Its queries don&apos;t run and nothing is applied to by itself. What&apos;s already sent keeps being tracked.</span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await saveHunt(h.id, v);
                if (r.ok) toast.success("Saved");
                else toast.error(r.error);
              })
            }
          >
            {pending ? <Loader2 className="animate-spin" /> : <Save />} Save
          </Button>
          <Button
            variant="ghost"
            className="ml-auto text-destructive"
            disabled={pending}
            onClick={() => {
              if (!confirm(`Delete the search "${h.name}"? Its queries, jobs and applications aren't deleted: they move to your first search.`)) return;
              start(async () => {
                const r = await deleteHunt(h.id);
                if (!r.ok) return void toast.error(r.error);
                router.push("/hunts");
              });
            }}
          >
            <Trash2 /> Delete
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** Which hunt a search finds jobs for. */
export function MoveSearch({ searchId, huntId, hunts }: { searchId: string; huntId: string; hunts: { id: string; name: string }[] }) {
  const [pending, start] = useTransition();
  if (hunts.length < 2) return null;
  return (
    <select
      className={selectClass}
      value={huntId}
      disabled={pending}
      onChange={(e) =>
        start(async () => {
          await moveSearch(searchId, e.target.value);
          toast.success("Moved, with the jobs it found");
        })
      }
    >
      {hunts.map((x) => (
        <option key={x.id} value={x.id}>
          {x.name}
        </option>
      ))}
    </select>
  );
}

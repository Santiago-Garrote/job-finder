"use client";

import { Plus, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { TextAreaField, TextField } from "@/components/profile-editor/fields";
import { Button } from "@/components/ui/button";
import { addTarget, importTargetsCsv } from "@/server/outreach-actions";

/** One target typed in by you (verified, since you wrote it). */
export function AddTarget({ campaignId }: { campaignId: string }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ name: "", website: "", email: "", person: "", notes: "" });
  const [pending, start] = useTransition();
  const router = useRouter();
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Plus /> Add one
      </Button>
    );
  const set = (k: keyof typeof v) => (x: string) => setV((p) => ({ ...p, [k]: x }));
  return (
    <form
      className="grid w-full gap-3 rounded-lg border p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await addTarget(campaignId, v);
          if (!r.ok) return void toast.error(r.error);
          setOpen(false);
          if (r.id) router.push(`/campaigns/${campaignId}/targets/${r.id}`);
        });
      }}
    >
      <TextField label="Name" value={v.name} onChange={set("name")} />
      <TextField label="Website" value={v.website} onChange={set("website")} />
      <TextField label="Email" value={v.email} onChange={set("email")} />
      <TextField label="Person" hint="Who you're writing to, if you know" value={v.person} onChange={set("person")} />
      <TextAreaField label="What you know about them" value={v.notes} onChange={set("notes")} className="sm:col-span-2" />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={pending}>
          Add
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A pasted CSV or spreadsheet selection; everything in it starts unverified. */
export function ImportTargets({ campaignId }: { campaignId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Upload /> Paste a list
      </Button>
    );
  return (
    <div className="grid w-full gap-2 rounded-lg border p-3">
      <TextAreaField
        label="CSV or a spreadsheet selection, with a header row"
        hint="Columns: name (required), website, email, linkedin, phone, form, person, role, notes. Others are ignored."
        rows={8}
        value={text}
        onChange={setText}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={pending || !text.trim()}
          onClick={() =>
            start(async () => {
              const r = await importTargetsCsv(campaignId, text);
              if (!r.ok) return void toast.error(r.error);
              toast.success(`Added ${r.added}${r.skipped ? `, ${r.skipped} already there` : ""}. Check each one before anything is written to them.`);
              setText("");
              setOpen(false);
            })
          }
        >
          Import
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

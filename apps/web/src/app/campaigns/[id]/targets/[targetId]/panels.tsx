"use client";

import type { contactPoint, material, target } from "@jf/db";
import { Check, Loader2, MessageSquarePlus, Plus, Save, ShieldCheck, Trash2, Wand2, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { TextAreaField, TextField } from "@/components/profile-editor/fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TONE_CLASS } from "@/lib/application-status";
import { CHANNEL_LABEL, REPLY_CLASS, STAGE, STAGES } from "@/lib/outreach";
import {
  addContact,
  addMaterial,
  clearNextAction,
  deleteContact,
  deleteMaterial,
  logReply,
  saveTarget,
  setContactStatus,
  setDoNotContact,
  setTargetStage,
  verifyTarget,
  writeFirstNow,
} from "@/server/outreach-actions";
import { selectClass } from "../../../new-campaign";

type Ok = { ok: true } | { ok: false; error: string };
function useAction() {
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<Ok | void>, done?: string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r && !r.ok) return void toast.error(r.error);
      if (done) toast.success(done);
      after?.();
    });
  return [pending, run] as const;
}

export function StageControls({ id, stage, doNotContact }: { id: string; stage: string; doNotContact: boolean }) {
  const [pending, run] = useAction();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className={selectClass} value={stage} disabled={pending} onChange={(e) => run(() => setTargetStage(id, e.target.value))}>
        {STAGES.map((s) => (
          <option key={s} value={s}>
            {STAGE[s]!.label}
          </option>
        ))}
      </select>
      <Button size="sm" variant={doNotContact ? "outline" : "ghost"} disabled={pending} onClick={() => run(() => setDoNotContact(id, !doNotContact))}>
        {doNotContact ? "Allow contact again" : "Do not contact"}
      </Button>
    </div>
  );
}

/** Clears the next action: done, or nothing to do. */
export function ClearNext({ id }: { id: string }) {
  const [pending, run] = useAction();
  return (
    <Button size="xs" variant="outline" disabled={pending} onClick={() => run(() => clearNextAction(id))}>
      <Check /> Done
    </Button>
  );
}

export function WriteFirst({ id, verified }: { id: string; verified: boolean }) {
  const [pending, run] = useAction();
  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => writeFirstNow(id), "Written")} title={verified ? "" : "Verify the target first, or the worker won't write to it."}>
      {pending ? <Loader2 className="animate-spin" /> : <Wand2 />} Write the first message now
    </Button>
  );
}

/** An answer that arrived where the app can't see it (LinkedIn, WhatsApp, a call). */
export function LogReply({ targetId }: { targetId: string }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ channel: "linkedin", body: "", cls: "interested", objection: "" });
  const [pending, run] = useAction();
  if (!open)
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <MessageSquarePlus /> They answered somewhere else
      </Button>
    );
  return (
    <div className="grid w-full gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap gap-2">
        <select className={selectClass} value={v.channel} onChange={(e) => setV({ ...v, channel: e.target.value })}>
          {Object.entries(CHANNEL_LABEL).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select className={selectClass} value={v.cls} onChange={(e) => setV({ ...v, cls: e.target.value })}>
          {Object.entries(REPLY_CLASS)
            .filter(([k]) => k !== "bounce" && k !== "automatic")
            .map(([k, { label }]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
        </select>
      </div>
      <TextAreaField label="What they said" value={v.body} onChange={(body) => setV({ ...v, body })} />
      <TextField label="Objection, if any" value={v.objection} onChange={(objection) => setV({ ...v, objection })} />
      <div className="flex gap-2">
        <Button size="sm" disabled={pending} onClick={() => run(() => logReply(targetId, v), "Recorded", () => setOpen(false))}>
          Record it
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function TargetForm({ target: t }: { target: typeof target.$inferSelect }) {
  const [v, setV] = useState({
    name: t.name,
    website: t.website ?? "",
    research: t.research,
    fit: t.fit === null ? "" : String(t.fit),
    fitReason: t.fitReason ?? "",
    lang: t.lang ?? "",
    nextAction: t.nextAction ?? "",
  });
  const [pending, run] = useAction();
  const set = (k: keyof typeof v) => (x: string) => setV((p) => ({ ...p, [k]: x }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>About them</CardTitle>
        <CardDescription>Found via {t.foundVia}. Messages are built from this, so wrong is worse than empty.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <TextField label="Name" value={v.name} onChange={set("name")} />
        <TextField label="Website" value={v.website} onChange={set("website")} />
        <TextAreaField label="Research" hint="What they do, why they fit, with sources." rows={6} value={v.research} onChange={set("research")} />
        <div className="grid grid-cols-[5rem_1fr] gap-2">
          <TextField label="Fit" type="number" min={0} max={100} value={v.fit} onChange={set("fit")} />
          <TextField label="Why" value={v.fitReason} onChange={set("fitReason")} />
        </div>
        <div className="grid grid-cols-[5rem_1fr] gap-2">
          <TextField label="Language" value={v.lang} onChange={set("lang")} />
          <TextField label="Next" value={v.nextAction} onChange={set("nextAction")} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={pending} onClick={() => run(() => saveTarget(t.id, v), "Saved")}>
            <Save /> Save
          </Button>
          <Button size="sm" variant={t.verifiedAt ? "ghost" : "default"} disabled={pending} onClick={() => run(() => verifyTarget(t.id, !t.verifiedAt))}>
            <ShieldCheck /> {t.verifiedAt ? "Mark unverified" : "It's right: verified"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const CONTACT_TONE = { verified: TONE_CLASS.success, unverified: TONE_CLASS.warning, wrong: TONE_CLASS.destructive, bounced: TONE_CLASS.destructive } as const;

export function Contacts({ targetId, contacts }: { targetId: string; contacts: (typeof contactPoint.$inferSelect)[] }) {
  const [v, setV] = useState({ channel: "email", value: "", person: "", role: "" });
  const [pending, run] = useAction();
  return (
    <Card>
      <CardHeader>
        <CardTitle>How to reach them</CardTitle>
        <CardDescription>Automatic sends only go to verified contacts.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {contacts.map((p) => (
          <div key={p.id} className="grid gap-1 rounded-md border p-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{CHANNEL_LABEL[p.channel]}</span>
              <Badge className={CONTACT_TONE[p.status]}>{p.status}</Badge>
              <span className="ml-auto text-xs text-muted-foreground">via {p.source}</span>
            </div>
            <span className="break-all">{p.value}</span>
            {(p.person || p.role) && <span className="text-xs text-muted-foreground">{[p.person, p.role].filter(Boolean).join(", ")}</span>}
            <div className="flex gap-1">
              {p.status !== "verified" && (
                <Button size="xs" variant="outline" disabled={pending} onClick={() => run(() => setContactStatus(p.id, "verified"))}>
                  <Check /> Right
                </Button>
              )}
              {p.status !== "wrong" && (
                <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(() => setContactStatus(p.id, "wrong"))}>
                  <X /> Wrong
                </Button>
              )}
              <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(() => deleteContact(p.id))}>
                <Trash2 />
              </Button>
            </div>
          </div>
        ))}
        <div className="grid gap-2">
          <div className="flex gap-2">
            <select className={selectClass} value={v.channel} onChange={(e) => setV({ ...v, channel: e.target.value })}>
              {Object.entries(CHANNEL_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
            <Input placeholder="Address, profile URL, number" value={v.value} onChange={(e) => setV({ ...v, value: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <Input placeholder="Person" value={v.person} onChange={(e) => setV({ ...v, person: e.target.value })} />
            <Input placeholder="Role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })} />
            <Button size="sm" variant="outline" disabled={pending || !v.value.trim()} onClick={() => run(() => addContact(targetId, v), undefined, () => setV({ ...v, value: "", person: "", role: "" }))}>
              <Plus />
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function Materials({ targetId, materials }: { targetId: string; materials: (typeof material.$inferSelect)[] }) {
  const [v, setV] = useState({ label: "", url: "" });
  const [pending, run] = useAction();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Made for them</CardTitle>
        <CardDescription>A private demo, a page, anything built for this target. Messages may link it.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {materials.map((m) => (
          <div key={m.id} className="flex items-center gap-2">
            <a href={m.url ?? "#"} target="_blank" rel="noreferrer" className="font-medium hover:underline">
              {m.label}
            </a>
            <span className="truncate text-xs text-muted-foreground">{m.url}</span>
            <Button size="xs" variant="ghost" className="ml-auto" disabled={pending} onClick={() => run(() => deleteMaterial(m.id))}>
              <Trash2 />
            </Button>
          </div>
        ))}
        <div className="flex gap-2">
          <Input placeholder="Label (Private demo)" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />
          <Input placeholder="https://…" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} />
          <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => addMaterial(targetId, v), undefined, () => setV({ label: "", url: "" }))}>
            <Plus />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

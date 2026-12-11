"use client";

import type { campaign, Channel, ChannelSettings } from "@jf/db";
import { Loader2, Save, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { TextAreaField, TextField } from "@/components/profile-editor/fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { CHANNEL_LABEL, MODE_LABEL } from "@/lib/outreach";
import { deleteCampaign, saveCampaign, type CampaignInput } from "@/server/outreach-actions";
import { selectClass } from "../new-campaign";

const CHANNEL_ORDER: Channel[] = ["email", "linkedin", "form", "whatsapp"];
const OFF: ChannelSettings = { mode: "draft", dailyCap: 5, gapMinutes: 30 };

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <Switch checked={checked} onCheckedChange={onChange} className="mt-0.5" />
      <span className="grid gap-0.5">
        <span className="font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}

/** Everything about a campaign: what it offers, what may be claimed, channels, follow-ups and safety switches. */
export function CampaignForm({ campaign: c }: { campaign: typeof campaign.$inferSelect }) {
  const [v, setV] = useState<CampaignInput>({
    name: c.name,
    kind: c.kind,
    goal: c.goal,
    yes: c.yes,
    targetProfile: c.targetProfile,
    facts: c.facts,
    guidelines: c.guidelines,
    lang: c.lang,
    signature: c.signature,
    channels: c.channels,
    followUp: c.followUp,
    autoReply: c.autoReply,
    dryRun: c.dryRun,
    sendWindow: c.sendWindow,
    paused: c.paused,
  });
  const [days, setDays] = useState(c.followUp.days.join(", "));
  const [saving, start] = useTransition();
  const router = useRouter();
  const set = (patch: Partial<CampaignInput>) => setV((p) => ({ ...p, ...patch }));
  const setChannel = (ch: Channel, patch: Partial<ChannelSettings> | null) =>
    setV((p) => {
      const channels = { ...p.channels };
      if (patch === null) delete channels[ch];
      else channels[ch] = { ...(channels[ch] ?? OFF), ...patch };
      return { ...p, channels };
    });

  const save = () =>
    start(async () => {
      const parsed = days
        .split(/[,\s]+/)
        .filter(Boolean)
        .map(Number);
      if (parsed.some((d) => !Number.isInteger(d) || d < 1)) return void toast.error("Follow-up days are whole numbers, like 4, 9.");
      const r = await saveCampaign(c.id, { ...v, followUp: { days: parsed } });
      if (r.ok) toast.success("Saved");
      else toast.error(r.error);
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Campaign</CardTitle>
        <CardDescription>Messages are written only from what&apos;s here and each target&apos;s research. Anything else they claim is caught and held back.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <section className="grid gap-3 sm:grid-cols-2">
          <TextField label="Name" value={v.name} onChange={(name) => set({ name })} />
          <TextField label="Language" hint="en, es… (a target's own language wins)" value={v.lang} onChange={(lang) => set({ lang })} />
          <TextAreaField label="What you offer or look for" value={v.goal} onChange={(goal) => set({ goal })} />
          <TextAreaField label="What a yes looks like" hint="A call, a reply, a sale. Reaching it is won." value={v.yes} onChange={(yes) => set({ yes })} />
          <TextAreaField label="Who it's for, and why" rows={4} value={v.targetProfile} onChange={(targetProfile) => set({ targetProfile })} className="sm:col-span-2" />
          <TextAreaField
            label="Facts"
            hint="Everything a message may claim: what it does, real clients, prices, links. Nothing else gets through."
            rows={6}
            value={v.facts}
            onChange={(facts) => set({ facts })}
            className="sm:col-span-2"
          />
          <TextAreaField label="How you want to sound" hint="Optional, beyond the built-in rules (short, specific, one ask, no semicolons)." value={v.guidelines} onChange={(guidelines) => set({ guidelines })} />
          <TextAreaField label="Signature" hint="Empty: your name from the profile." value={v.signature} onChange={(signature) => set({ signature })} />
        </section>

        <section className="grid gap-3">
          <h3 className="text-sm font-medium">Channels</h3>
          <p className="text-xs text-muted-foreground">
            Each target gets the first of these it can be reached on, email first; a bounce moves on to the next. Email can send by itself. LinkedIn, forms and WhatsApp are written for you to
            send for now.
          </p>
          {CHANNEL_ORDER.map((ch) => {
            const s = v.channels[ch];
            return (
              <div key={ch} className="grid items-end gap-3 rounded-lg border p-3 sm:grid-cols-[10rem_1fr_7rem_7rem]">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Switch checked={!!s} onCheckedChange={(on) => setChannel(ch, on ? {} : null)} />
                  {CHANNEL_LABEL[ch]}
                </label>
                {s ? (
                  <>
                    <label className="grid gap-1 text-xs">
                      <span className="text-muted-foreground">{MODE_LABEL[s.mode]!.hint}</span>
                      <select className={selectClass} value={s.mode} onChange={(e) => setChannel(ch, { mode: e.target.value as ChannelSettings["mode"] })}>
                        {Object.entries(MODE_LABEL)
                          .filter(([m]) => ch === "email" || m === "draft")
                          .map(([m, { label }]) => (
                            <option key={m} value={m}>
                              {label}
                            </option>
                          ))}
                      </select>
                    </label>
                    <TextField label="Per day" type="number" min={0} value={String(s.dailyCap)} onChange={(n) => setChannel(ch, { dailyCap: Math.max(0, Number(n) || 0) })} />
                    <TextField label="Gap (min)" type="number" min={0} value={String(s.gapMinutes)} onChange={(n) => setChannel(ch, { gapMinutes: Math.max(0, Number(n) || 0) })} />
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground sm:col-span-3">Not used in this campaign.</span>
                )}
              </div>
            );
          })}
        </section>

        <section className="grid gap-3 sm:grid-cols-3">
          <TextField label="Follow-ups after (days)" hint="Days after the previous message, one per follow-up. Empty: none." value={days} onChange={setDays} />
          <TextField
            label="Send from (hour)"
            type="number"
            min={0}
            max={23}
            value={String(v.sendWindow.fromHour)}
            onChange={(n) => set({ sendWindow: { ...v.sendWindow, fromHour: Number(n) || 0 } })}
          />
          <TextField
            label="Until (hour)"
            type="number"
            min={1}
            max={24}
            value={String(v.sendWindow.toHour)}
            onChange={(n) => set({ sendWindow: { ...v.sendWindow, toHour: Number(n) || 0 } })}
          />
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <Toggle label="Weekdays only" hint="Nothing goes out on Saturday or Sunday." checked={v.sendWindow.weekdaysOnly} onChange={(weekdaysOnly) => set({ sendWindow: { ...v.sendWindow, weekdaysOnly } })} />
          <Toggle
            label="Answer replies by itself"
            hint="On automatic channels, replies are answered from the facts without asking. You're told whenever a target's stage changes, and when an answer needs you."
            checked={v.autoReply}
            onChange={(autoReply) => set({ autoReply })}
          />
          <Toggle label="Dry run" hint="Write everything, send nothing: sends are recorded as dry runs." checked={v.dryRun} onChange={(dryRun) => set({ dryRun })} />
          <Toggle label="Paused" hint="Nothing is written or sent; replies are still recorded." checked={v.paused} onChange={(paused) => set({ paused })} />
        </section>

        <div className="flex flex-wrap gap-2">
          <Button onClick={save} disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
          </Button>
          <Button
            variant="ghost"
            className="ml-auto text-destructive"
            onClick={() => {
              if (!confirm(`Delete "${c.name}" with all its targets and messages? This can't be undone.`)) return;
              start(async () => {
                await deleteCampaign(c.id);
                router.push("/campaigns");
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

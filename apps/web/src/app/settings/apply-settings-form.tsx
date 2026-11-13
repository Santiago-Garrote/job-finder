"use client";

import type { ApplySettings } from "@jf/db";
import { Loader2, Save } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { TextField } from "@/components/profile-editor/fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { saveApplySettings } from "@/server/apply-actions";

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

export function ApplySettingsForm({
  initial,
  session,
  today,
}: {
  initial: ApplySettings;
  session: { connectedAt: string } | null;
  today: number;
}) {
  const [v, setV] = useState(initial);
  const [saving, start] = useTransition();
  const set = (patch: Partial<ApplySettings>) => setV((prev) => ({ ...prev, ...patch }));
  const cap = v.dailyCap.linkedin ?? 15;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Applying</CardTitle>
        <CardDescription>
          Easy Apply on LinkedIn, from the job page or automatically for searches with auto-apply on. Today: {today} of {cap}{" "}
          attempts.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <div className="grid gap-1 rounded-lg border p-3 text-sm">
          <span className="font-medium">LinkedIn {session ? "connected" : "not connected"}</span>
          <span className="text-xs text-muted-foreground">
            {session
              ? `Logged in on ${new Date(session.connectedAt).toLocaleString()}. If LinkedIn logs you out, applications pause until you log in again.`
              : "Applications use a browser profile that's logged in to your account."}{" "}
            To {session ? "log in again" : "connect"}, run <code className="font-mono">nix develop -c pnpm linkedin:login</code> in the
            project folder and log in in the window that opens.
          </span>
        </div>

        <div className="grid gap-4">
          <Toggle
            label="Auto-apply"
            hint="The on/off switch for automatic applications. Turns itself off if LinkedIn shows a security check."
            checked={v.enabled}
            onChange={(enabled) => set({ enabled })}
          />
          <Toggle
            label="Dry run"
            hint="Fill in everything but discard instead of sending. Keep it on until the answers on a few dry runs look right."
            checked={v.dryRun}
            onChange={(dryRun) => set({ dryRun })}
          />
          <Toggle
            label="Show the browser"
            hint="Watch it fill the form in a window. Turn off on a server without a screen."
            checked={v.showBrowser}
            onChange={(showBrowser) => set({ showBrowser })}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <TextField
            label="LinkedIn applications per day"
            type="number"
            min={1}
            max={50}
            hint="Every use of your account counts: Easy Apply, and finding where a company-site posting's Apply leads. Dry runs too. Fewer is safer."
            value={String(cap)}
            onChange={(n) => set({ dailyCap: { ...v.dailyCap, linkedin: Math.max(1, Math.min(50, Number(n) || 1)) } })}
          />
          <TextField
            label="Shortest gap (minutes)"
            hint="Between two applications."
            type="number"
            min={1}
            value={String(Math.round(v.minGapSeconds / 60))}
            onChange={(n) => set({ minGapSeconds: Math.max(1, Number(n) || 1) * 60 })}
          />
          <TextField
            label="Longest gap (minutes)"
            type="number"
            min={1}
            hint="Each wait is random between the two."
            value={String(Math.round(v.maxGapSeconds / 60))}
            onChange={(n) => set({ maxGapSeconds: Math.max(1, Number(n) || 1) * 60 })}
          />
        </div>

        <div className="grid gap-4 border-t pt-6">
          <div className="grid gap-0.5 text-sm">
            <span className="font-medium">Company sites and email</span>
            <span className="text-xs text-muted-foreground">
              A second lane, running alongside LinkedIn&apos;s in its own browser that never logs into LinkedIn. It fills company
              application pages (LinkedIn postings whose Apply leads off LinkedIn, once the LinkedIn lane has found where) and jobs
              from other searches (Hacker News, We Work Remotely, Greenhouse, Lever, Ashby): the AI reads each posting for how to
              apply, then fills its page (following Dry run above) or emails your application from your Gmail with your tailored CV.
            </span>
          </div>
          <Toggle
            label="Email dry run"
            hint="Write the email, but don't send it: read a few on their application pages first. An email can't be taken back."
            checked={v.email.dryRun}
            onChange={(dryRun) => set({ email: { ...v.email, dryRun } })}
          />
          <TextField
            label="Company sites and emails per day"
            type="number"
            min={1}
            max={100}
            hint="This lane's limit; it shares no account, so it can be higher than LinkedIn's. Dry runs count too."
            value={String(v.dailyCap.other ?? 10)}
            onChange={(n) => set({ dailyCap: { ...v.dailyCap, other: Math.max(1, Math.min(100, Number(n) || 1)) } })}
          />
        </div>

        <div className="grid gap-4 border-t pt-6">
          <div className="grid gap-0.5 text-sm">
            <span className="font-medium">Freelancer.com bids</span>
            <span className="text-xs text-muted-foreground">
              For searches with auto-apply on, the AI reads each project and decides whether to bid, the hours it really takes, the price
              and the proposal. A bid must earn at least the search&apos;s minimum pay per hour of that estimate. Every decision, skips
              included, is on the project&apos;s application page. Real bids need a token in <code className="font-mono">FREELANCER_TOKEN</code>{" "}
              (accounts.freelancer.com/settings/develop, lasts 30 days).
            </span>
          </div>
          <Toggle
            label="Bidding"
            hint="The on/off switch for judging and bidding on Freelancer.com projects."
            checked={v.bidding.enabled}
            onChange={(enabled) => set({ bidding: { ...v.bidding, enabled } })}
          />
          <Toggle
            label="Bid dry run"
            hint="Decide and write the proposal, but don't place the bid. Keep it on until its choices look right."
            checked={v.bidding.dryRun}
            onChange={(dryRun) => set({ bidding: { ...v.bidding, dryRun } })}
          />
          <TextField
            label="Bids per day"
            type="number"
            min={1}
            max={50}
            hint="Bids placed or dry-run; skips don't count. Freelancer.com also limits bids per month by plan."
            value={String(v.dailyCap.freelancer ?? 10)}
            onChange={(n) => set({ dailyCap: { ...v.dailyCap, freelancer: Math.max(1, Math.min(50, Number(n) || 1)) } })}
          />
        </div>

        <Button
          className="w-fit"
          disabled={saving}
          onClick={() =>
            start(async () => {
              const res = await saveApplySettings(v);
              if (res.ok) toast.success("Saved");
              else toast.error(res.error);
            })
          }
        >
          {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
        </Button>
      </CardContent>
    </Card>
  );
}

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

/** A daily limit of 0 means none (@jf/db NO_LIMIT; that module is server-only). */
const NO_LIMIT = 0;

/** A daily limit with a "No limit" switch (stored as 0). */
function DailyLimit({
  label,
  hint,
  value,
  fallback,
  max,
  onChange,
}: {
  label: string;
  hint: string;
  value: number | undefined;
  /** What it goes back to when "No limit" is turned off. */
  fallback: number;
  max: number;
  onChange: (cap: number) => void;
}) {
  const cap = value ?? fallback;
  const none = cap === NO_LIMIT;
  return (
    <div className="grid content-start gap-2">
      <TextField
        label={label}
        type="number"
        min={1}
        max={max}
        hint={hint}
        disabled={none}
        placeholder={none ? "No limit" : undefined}
        value={none ? "" : String(cap)}
        onChange={(n) => onChange(Math.max(1, Math.min(max, Number(n) || 1)))}
      />
      <label className="flex items-center gap-2 text-xs">
        <Switch checked={none} onCheckedChange={(c) => onChange(c ? NO_LIMIT : fallback)} />
        No limit
      </label>
    </div>
  );
}

/**
 * One part of the apply settings, with its own Save. A part sends only its own fields,
 * daily limits included (the server merges them by key).
 */
function useApplyPart(initial: ApplySettings) {
  const [v, setV] = useState(initial);
  const [saving, start] = useTransition();
  const set = (patch: Partial<ApplySettings>) => setV((prev) => ({ ...prev, ...patch }));
  const save = (pick: (v: ApplySettings) => Partial<ApplySettings>) =>
    start(async () => {
      const res = await saveApplySettings(pick(v));
      if (res.ok) toast.success("Saved");
      else toast.error(res.error);
    });
  return { v, set, saving, save };
}

function SaveButton({ saving, onClick }: { saving: boolean; onClick: () => void }) {
  return (
    <Button className="w-fit" disabled={saving} onClick={onClick}>
      {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
    </Button>
  );
}

/** Applying in general (auto-apply, dry run, pace) and the LinkedIn lane. */
export function LinkedInSettingsForm({
  initial,
  session,
  today,
}: {
  initial: ApplySettings;
  session: { connectedAt: string } | null;
  today: number;
}) {
  const { v, set, saving, save } = useApplyPart(initial);
  const cap = v.dailyCap.linkedin ?? 15;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Applying and LinkedIn</CardTitle>
        <CardDescription>
          Easy Apply on LinkedIn, from the job page or automatically for searches with auto-apply on. Today: {today}
          {cap === NO_LIMIT ? "" : ` of ${cap}`} attempts.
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
            hint="The on/off switch for automatic applications, in both lanes. Turns itself off if LinkedIn shows a security check."
            checked={v.enabled}
            onChange={(enabled) => set({ enabled })}
          />
          <Toggle
            label="Dry run"
            hint="Fill in everything but discard instead of sending, in both lanes. Keep it on until the answers on a few dry runs look right."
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
          <DailyLimit
            label="LinkedIn applications per day"
            max={500}
            fallback={15}
            hint="Every use of your account counts: Easy Apply, and finding where a company-site posting's Apply leads. Dry runs too. Fewer is safer: LinkedIn restricts accounts that apply too much."
            value={v.dailyCap.linkedin}
            onChange={(linkedin) => set({ dailyCap: { ...v.dailyCap, linkedin } })}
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

        <SaveButton
          saving={saving}
          onClick={() =>
            save((s) => ({
              enabled: s.enabled,
              dryRun: s.dryRun,
              showBrowser: s.showBrowser,
              minGapSeconds: s.minGapSeconds,
              maxGapSeconds: s.maxGapSeconds,
              dailyCap: { linkedin: s.dailyCap.linkedin ?? 15 },
            }))
          }
        />
      </CardContent>
    </Card>
  );
}

/** The company-site lane: company application pages and emailed applications. */
export function SitesSettingsForm({ initial, today }: { initial: ApplySettings; today: number }) {
  const { v, set, saving, save } = useApplyPart(initial);
  const cap = v.dailyCap.other ?? 30;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Company sites and email</CardTitle>
        <CardDescription>
          A second lane, running alongside LinkedIn&apos;s in its own browser that never logs into LinkedIn. It fills company
          application pages (LinkedIn postings whose Apply leads off LinkedIn, once the LinkedIn lane has found where) and jobs from
          other searches (Hacker News, We Work Remotely, Greenhouse, Lever, Ashby): the AI reads each posting for how to apply, then
          fills its page (following Dry run under Applying and LinkedIn) or emails your application from your Gmail with your
          tailored CV. Today: {today}
          {cap === NO_LIMIT ? "" : ` of ${cap}`} attempts.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <Toggle
          label="Email dry run"
          hint="Write the email, but don't send it: read a few on their application pages first. An email can't be taken back."
          checked={v.email.dryRun}
          onChange={(dryRun) => set({ email: { ...v.email, dryRun } })}
        />
        <Toggle
          label="Let the AI see the page when it's stuck"
          hint="When the AI can't find the way through a site from the page's text, it also gets a screenshot. Gets through more sites; each stuck one takes a few slower calls."
          checked={v.seePage}
          onChange={(seePage) => set({ seePage })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <DailyLimit
            label="Company sites and emails per day"
            max={1000}
            fallback={30}
            hint="This lane's limit; it shares no account, so it can be higher than LinkedIn's. Dry runs count too."
            value={v.dailyCap.other}
            onChange={(other) => set({ dailyCap: { ...v.dailyCap, other } })}
          />
        </div>
        <SaveButton saving={saving} onClick={() => save((s) => ({ email: s.email, seePage: s.seePage, dailyCap: { other: cap } }))} />
      </CardContent>
    </Card>
  );
}

/** Freelancer.com bidding. */
export function BiddingSettingsForm({ initial }: { initial: ApplySettings }) {
  const { v, set, saving, save } = useApplyPart(initial);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Freelancer.com bids</CardTitle>
        <CardDescription>
          For searches with auto-apply on, the AI reads each project and decides whether to bid, the hours it really takes, the price
          and the proposal. A bid must earn at least the search&apos;s minimum pay per hour of that estimate. Every decision, skips
          included, is on the project&apos;s application page. Real bids need a Freelancer.com token in Settings → Keys{" "}
          (accounts.freelancer.com/settings/develop, lasts 30 days).
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <div className="grid gap-4">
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
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <DailyLimit
            label="Bids per day"
            max={500}
            fallback={10}
            hint="Bids placed or dry-run; skips don't count. Freelancer.com also limits bids per month by plan."
            value={v.dailyCap.freelancer}
            onChange={(freelancer) => set({ dailyCap: { ...v.dailyCap, freelancer } })}
          />
        </div>
        <SaveButton
          saving={saving}
          onClick={() => save((s) => ({ bidding: s.bidding, dailyCap: { freelancer: s.dailyCap.freelancer ?? 10 } }))}
        />
      </CardContent>
    </Card>
  );
}

"use client";

import { Loader2, Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { TagInput, TextField } from "@/components/profile-editor/fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { saveSearch } from "@/server/search-actions";
import { ENGAGEMENT_LABEL, queryFromFormValue, type BoardSource, type SearchFormValue } from "./search-value";

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

const BOARD_HINT: Record<BoardSource, string> = {
  greenhouse: "From job-boards.greenhouse.io/<slug> or boards.greenhouse.io/<slug>",
  lever: "From jobs.lever.co/<slug>",
  ashby: "From jobs.ashbyhq.com/<slug>",
};

const LINKEDIN_JOB_TYPES = ["full_time", "part_time", "contract", "temporary", "internship"] as const;
const WWR_CATEGORY_LABEL: Record<SearchFormValue["weworkremotely"]["categories"][number], string> = {
  programming: "Programming",
  "full-stack-programming": "Full-stack",
  "back-end-programming": "Back-end",
  "front-end-programming": "Front-end",
  "devops-sysadmin": "DevOps / sysadmin",
};

/** Checkboxes for picking any of a few values. */
function Choices<T extends string>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  options: Record<T, string>;
  value: T[];
  onChange: (v: T[]) => void;
}) {
  return (
    <fieldset className="grid gap-1.5 sm:col-span-2">
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {(Object.keys(options) as T[]).map((o) => (
          <label key={o} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={value.includes(o)}
              onChange={(e) => onChange(e.target.checked ? [...value, o] : value.filter((x) => x !== o))}
            />
            {options[o]}
          </label>
        ))}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </fieldset>
  );
}

/** `onSaved`: what to do after saving (default: back to the searches list). */
export function SearchForm({ initial, onSaved }: { initial: SearchFormValue; onSaved?: (id: string) => void }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const set = (patch: Partial<SearchFormValue>) => setV((prev) => ({ ...prev, ...patch }));
  const setLi = (patch: Partial<SearchFormValue["linkedin"]>) => setV((prev) => ({ ...prev, linkedin: { ...prev.linkedin, ...patch } }));
  const setFl = (patch: Partial<SearchFormValue["freelancer"]>) => setV((prev) => ({ ...prev, freelancer: { ...prev.freelancer, ...patch } }));
  const setF = (patch: Partial<SearchFormValue["filters"]>) => setV((prev) => ({ ...prev, filters: { ...prev.filters, ...patch } }));

  const submit = () =>
    start(async () => {
      const query = queryFromFormValue(v);
      const res = await saveSearch({
        id: v.id,
        name: v.name,
        source: v.source,
        query,
        intervalHours: v.intervalHours,
        enabled: v.enabled,
        autoApply: v.autoApply,
        minScore: v.minScore,
        ...(v.huntId ? { huntId: v.huntId } : {}),
      });
      if (res.ok) {
        if (onSaved) onSaved(res.id);
        else router.push(v.huntId ? `/hunts/${v.huntId}?tab=setup` : "/searches");
      }
      else setError(res.error);
    });

  return (
    <form
      className="grid gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>Where to look</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <TextField label="Name" placeholder="Backend remote LATAM" value={v.name} onChange={(name) => set({ name })} />
          <div className="grid gap-1.5">
            <Label htmlFor="source">Source</Label>
            <select id="source" className={selectClass} value={v.source} onChange={(e) => set({ source: e.target.value as SearchFormValue["source"] })}>
              <option value="linkedin">LinkedIn search</option>
              <option value="greenhouse">Greenhouse company boards</option>
              <option value="lever">Lever company boards</option>
              <option value="ashby">Ashby company boards</option>
              <option value="freelancer">Freelancer.com projects (freelance gigs)</option>
              <option value="hackernews">Hacker News “Who is hiring?”</option>
              <option value="weworkremotely">We Work Remotely</option>
            </select>
          </div>

          {v.source === "linkedin" ? (
            <>
              <TextField
                label="Keywords"
                placeholder="backend developer node"
                value={v.linkedin.keywords}
                onChange={(keywords) => setLi({ keywords })}
              />
              <TextField
                label="Location"
                placeholder="Argentina, Latin America, Worldwide…"
                value={v.linkedin.location}
                onChange={(location) => setLi({ location })}
              />
              <div className="grid gap-1.5">
                <Label htmlFor="posted">Posted within</Label>
                <select
                  id="posted"
                  className={selectClass}
                  value={v.linkedin.postedWithin}
                  onChange={(e) => setLi({ postedWithin: e.target.value as SearchFormValue["linkedin"]["postedWithin"] })}
                >
                  <option value="day">Last 24 hours</option>
                  <option value="week">Last week</option>
                  <option value="month">Last month</option>
                </select>
              </div>
              <TextField
                label="Max results per run"
                type="number"
                min={10}
                max={200}
                step={10}
                hint="Each new result costs one request to LinkedIn; keep it modest."
                value={String(v.linkedin.maxResults)}
                onChange={(n) => setLi({ maxResults: Number(n) || 50 })}
              />
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={v.linkedin.remote} onChange={(e) => setLi({ remote: e.target.checked })} />
                Remote jobs only (LinkedIn&apos;s remote filter)
              </label>
              <Choices
                label="Job type"
                hint="LinkedIn's own filter. None checked = any."
                options={Object.fromEntries(LINKEDIN_JOB_TYPES.map((t) => [t, ENGAGEMENT_LABEL[t]])) as Record<(typeof LINKEDIN_JOB_TYPES)[number], string>}
                value={v.linkedin.jobTypes}
                onChange={(jobTypes) => setLi({ jobTypes })}
              />
            </>
          ) : v.source === "freelancer" ? (
            <>
              <TagInput
                label="Skills"
                placeholder="Java, Spring Boot, React.js"
                hint="Freelancer.com's skill tags, as named on its project pages; a project must have one. The precise way to search it."
                value={v.freelancer.skills}
                onChange={(skills) => setFl({ skills })}
              />
              <TextField
                label="Keywords"
                placeholder="dashboard"
                hint="Optional. Freelancer.com matches any one of the words, so keep it to one or two."
                value={v.freelancer.keywords}
                onChange={(keywords) => setFl({ keywords })}
              />
              <TextField
                label="Max results per run"
                type="number"
                min={10}
                max={200}
                step={10}
                value={String(v.freelancer.maxResults)}
                onChange={(n) => setFl({ maxResults: Number(n) || 50 })}
              />
              <TagInput
                label="Project languages"
                placeholder="en, es"
                hint="Language codes. Empty = any."
                value={v.freelancer.languages}
                onChange={(languages) => setFl({ languages })}
              />
              <Choices
                label="Project type"
                hint="None checked = both."
                options={{ fixed: "Fixed price", hourly: "Hourly" }}
                value={v.freelancer.projectTypes}
                onChange={(projectTypes) => setFl({ projectTypes })}
              />
            </>
          ) : v.source === "hackernews" ? (
            <TagInput
              label="Post must mention one of"
              className="sm:col-span-2"
              placeholder="typescript, node, react"
              hint="Whole words, so “node” doesn't match “REVNODE”. Empty = every post in this month's thread."
              value={v.hackernews.keywords}
              onChange={(keywords) => set({ hackernews: { keywords } })}
            />
          ) : v.source === "weworkremotely" ? (
            <Choices
              label="Categories"
              hint="Every job here is remote."
              options={WWR_CATEGORY_LABEL}
              value={v.weworkremotely.categories}
              onChange={(categories) => set({ weworkremotely: { categories } })}
            />
          ) : (
            <TagInput
              label="Company slugs"
              className="sm:col-span-2"
              placeholder="vercel, linear, ramp"
              hint={`Comma-separated. ${BOARD_HINT[v.source as BoardSource]}`}
              value={v.boards}
              onChange={(boards) => set({ boards })}
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Filters</CardTitle>
          <CardDescription>Applied before anything is saved or sent to the AI, so irrelevant postings cost nothing.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <TagInput
            label="Title must contain one of"
            placeholder="backend, node, typescript"
            hint="Empty = any title"
            value={v.filters.titleInclude}
            onChange={(titleInclude) => setF({ titleInclude })}
          />
          <TagInput
            label="Title must not contain"
            placeholder="intern, staff, principal"
            value={v.filters.titleExclude}
            onChange={(titleExclude) => setF({ titleExclude })}
          />
          <TagInput
            label="Location must contain one of"
            placeholder="Argentina, LATAM, remote"
            hint={'"remote" also matches jobs marked remote. Empty = anywhere.'}
            value={v.filters.locationInclude}
            onChange={(locationInclude) => setF({ locationInclude })}
          />
          <TextField
            label="Skip postings older than (days)"
            type="number"
            min={1}
            value={v.filters.maxAgeDays?.toString()}
            onChange={(d) => setF({ maxAgeDays: d ? Number(d) : undefined })}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="minPay">Minimum pay (USD)</Label>
            <div className="flex gap-2">
              <input
                id="minPay"
                type="number"
                min={1}
                className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
                value={v.filters.minPayUsd?.toString() ?? ""}
                onChange={(e) => setF({ minPayUsd: e.target.value ? Number(e.target.value) : undefined })}
              />
              <select
                aria-label="Per"
                className={cn(selectClass, "w-32 shrink-0")}
                value={v.filters.minPayPer}
                onChange={(e) => setF({ minPayPer: e.target.value as SearchFormValue["filters"]["minPayPer"] })}
              >
                <option value="hour">per hour</option>
                <option value="month">per month</option>
                <option value="year">per year</option>
              </select>
            </div>
            <p className="text-xs text-muted-foreground">
              Hourly rates and salaries are converted to compare (a month is 160 h). Postings that don&apos;t state pay pass.
            </p>
          </div>
          <TextField
            label="Minimum project budget (USD)"
            type="number"
            min={1}
            hint="Fixed-price projects whose budget tops out below this are skipped."
            value={v.filters.minProjectUsd?.toString()}
            onChange={(n) => setF({ minProjectUsd: n ? Number(n) : undefined })}
          />
          <Choices
            label="Kind of work"
            hint="None checked = any. Postings that don't say pass, and are checked again once the AI has read them."
            options={ENGAGEMENT_LABEL}
            value={v.filters.engagement}
            onChange={(engagement) => setF({ engagement })}
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.filters.remoteOnly} onChange={(e) => setF({ remoteOnly: e.target.checked })} />
            Only jobs marked remote{v.source === "linkedin" && " (asks LinkedIn for remote jobs, same as the box above)"}
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Run every (hours)"
            type="number"
            min={1}
            max={168}
            hint="The worker (pnpm dev / the home server service) runs it on this interval."
            value={String(v.intervalHours)}
            onChange={(h) => set({ intervalHours: Number(h) || 6 })}
          />
          <label className="flex items-center gap-2 self-center text-sm">
            <input type="checkbox" checked={v.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Enabled
          </label>
        </CardContent>
      </Card>

      {(
        <Card>
          <CardHeader>
            <CardTitle>{v.source === "freelancer" ? "Auto-bid" : "Auto-apply"}</CardTitle>
            <CardDescription>
              {v.source === "freelancer"
                ? "For this search's best matches, the AI reads each project and decides whether to bid, the price and the proposal; a bid must earn at least the minimum pay above per hour of its estimate. Follows the bidding switch, dry run and daily limit in Settings."
                : v.source === "linkedin"
                  ? "Send Easy Apply applications for this search's best matches (or fill the company's site where Apply leads there), with a CV tailored to each. Follows the limits, dry-run and on/off switch in Settings."
                  : "Apply to this search's best matches with a CV tailored to each: the AI reads each posting for how to apply, then fills its application page or emails your application from your Gmail. Follows the on/off switch, dry runs and the limit outside LinkedIn in Settings."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-center gap-2 self-center text-sm">
              <input type="checkbox" checked={v.autoApply} onChange={(e) => set({ autoApply: e.target.checked })} />
              {v.source === "freelancer" ? "Let the AI bid on matches" : "Apply automatically to matches"}
            </label>
            <TextField
              label="Minimum match %"
              type="number"
              min={0}
              max={100}
              step={5}
              hint="Only jobs scoring at least this much. Look at a few scores before choosing."
              value={String(v.minScore)}
              onChange={(n) => set({ minScore: Math.min(100, Math.max(0, Number(n) || 0)) })}
            />
          </CardContent>
        </Card>
      )}

      {error && (
        <p role="alert" className="text-sm whitespace-pre-wrap text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={saving} className="w-fit">
        {saving ? <Loader2 className="animate-spin" /> : <Save />} Save search
      </Button>
    </form>
  );
}

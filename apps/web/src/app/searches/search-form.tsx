"use client";

import { Loader2, Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { TagInput, TextField } from "@/components/profile-editor/fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { saveSearch } from "@/server/search-actions";

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

type Source = "linkedin" | "greenhouse" | "lever" | "ashby";

const BOARD_HINT: Record<Exclude<Source, "linkedin">, string> = {
  greenhouse: "From job-boards.greenhouse.io/<slug> or boards.greenhouse.io/<slug>",
  lever: "From jobs.lever.co/<slug>",
  ashby: "From jobs.ashbyhq.com/<slug>",
};

interface Filters {
  titleInclude: string[];
  titleExclude: string[];
  locationInclude: string[];
  remoteOnly: boolean;
  maxAgeDays?: number;
}

export interface SearchFormValue {
  id?: string;
  name: string;
  source: Source;
  intervalHours: number;
  enabled: boolean;
  autoApply: boolean;
  minScore: number;
  linkedin: { keywords: string; location: string; remote: boolean; postedWithin: "day" | "week" | "month"; maxResults: number };
  boards: string[];
  filters: Filters;
}

export const EMPTY_SEARCH: SearchFormValue = {
  name: "",
  source: "linkedin",
  intervalHours: 6,
  enabled: true,
  autoApply: true,
  minScore: 60,
  linkedin: { keywords: "", location: "", remote: false, postedWithin: "week", maxResults: 50 },
  boards: [],
  filters: { titleInclude: [], titleExclude: [], locationInclude: [], remoteOnly: false },
};

/** `onSaved`: what to do after saving (default: back to the searches list). */
export function SearchForm({ initial, onSaved }: { initial: SearchFormValue; onSaved?: (id: string) => void }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const set = (patch: Partial<SearchFormValue>) => setV((prev) => ({ ...prev, ...patch }));
  const setLi = (patch: Partial<SearchFormValue["linkedin"]>) => setV((prev) => ({ ...prev, linkedin: { ...prev.linkedin, ...patch } }));
  const setF = (patch: Partial<Filters>) => setV((prev) => ({ ...prev, filters: { ...prev.filters, ...patch } }));

  const submit = () =>
    start(async () => {
      const query = v.source === "linkedin" ? { ...v.linkedin, filters: v.filters } : { boards: v.boards, filters: v.filters };
      const res = await saveSearch({
        id: v.id,
        name: v.name,
        source: v.source,
        query,
        intervalHours: v.intervalHours,
        enabled: v.enabled,
        autoApply: v.autoApply,
        minScore: v.minScore,
      });
      if (res.ok) {
        if (onSaved) onSaved(res.id);
        else router.push("/searches");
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
            <select id="source" className={selectClass} value={v.source} onChange={(e) => set({ source: e.target.value as Source })}>
              <option value="linkedin">LinkedIn search</option>
              <option value="greenhouse">Greenhouse company boards</option>
              <option value="lever">Lever company boards</option>
              <option value="ashby">Ashby company boards</option>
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
            </>
          ) : (
            <TagInput
              label="Company slugs"
              className="sm:col-span-2"
              placeholder="vercel, linear, ramp"
              hint={`Comma-separated. ${BOARD_HINT[v.source]}`}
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

      {v.source === "linkedin" && (
        <Card>
          <CardHeader>
            <CardTitle>Auto-apply</CardTitle>
            <CardDescription>
              Send Easy Apply applications for this search's best matches, with a CV tailored to each. Follows the limits,
              dry-run and on/off switch in Settings.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-center gap-2 self-center text-sm">
              <input type="checkbox" checked={v.autoApply} onChange={(e) => set({ autoApply: e.target.checked })} />
              Apply automatically to matches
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

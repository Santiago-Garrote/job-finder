/**
 * "How is the search going", from jobs, applications and what happened after applying.
 * Pure: the web app loads the rows, this turns them into the funnel and the rates.
 */

export interface MetricsJob {
  id: string;
  source: string;
  /** easy_apply / offsite / unknown / null (not checked yet). */
  applyMethod: string | null;
  matchScore: number | null;
  /** The minimum score of the search that found it; a match is at or above it. */
  minScore: number;
}

export interface MetricsApplication {
  id: string;
  jobId: string;
  status: string;
  submittedAt: Date | null;
  /** Kind of CV it went with: tailored / base / null. */
  cv: string | null;
}

export interface MetricsEvent {
  applicationId: string;
  type: string;
  at: Date;
}

/** A person answered: anything past an automatic "we received it" or "viewed". */
export const REPLY_EVENTS = new Set(["response", "assessment", "interview", "offer", "rejected"]);
const INTERVIEW_EVENTS = new Set(["interview", "offer"]);

export interface FunnelStep {
  key: "discovered" | "matched" | "applied" | "replied" | "interview" | "offer";
  label: string;
  count: number;
}

export interface Rates {
  label: string;
  applied: number;
  replied: number;
  interviews: number;
}

export interface RouteHealth {
  label: string;
  sent: number;
  needsYou: number;
  failed: number;
  applyYourself: number;
}

export interface FlowNode {
  id: string;
  label: string;
  /** Stage, left to right: found, scored, applied, replied, next step, outcome. */
  column: number;
  /** progress: moved on; stop: where jobs/applications ended (for now). */
  kind: "progress" | "stop";
}

/** The funnel as flows between stages, for a Sankey diagram. Only links with a value. */
export interface Flow {
  nodes: FlowNode[];
  links: { source: string; target: string; value: number }[];
}

export interface Metrics {
  funnel: FunnelStep[];
  flow: Flow;
  /** Replied / applied and interviews / applied, split different ways. */
  byRoute: Rates[];
  bySource: Rates[];
  byScore: Rates[];
  byCv: Rates[];
  /** Sent per day (local date YYYY-MM-DD), oldest first, `days` long and ending today. */
  perDay: { day: string; sent: number }[];
  /** Where attempts ended, per way of applying. */
  health: RouteHealth[];
  /** Median days from sending to the first reply, over applications that got one. */
  medianDaysToReply: number | null;
  /** Applications marked "no reply" after waiting. */
  noReply: number;
  /** Sent and still waiting: no reply and not marked "no reply" yet. */
  waiting: number;
}

const ROUTE: Record<string, string> = { easy_apply: "Easy Apply", offsite: "Company site" };
const SOURCE: Record<string, string> = {
  linkedin: "LinkedIn",
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workable: "Workable",
  manual: "Added by hand",
};
const SCORE_BUCKETS = [
  { label: "80–100", min: 80 },
  { label: "60–79", min: 60 },
  { label: "Below 60", min: -Infinity },
];

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function computeMetrics(
  input: { jobs: MetricsJob[]; applications: MetricsApplication[]; events: MetricsEvent[] },
  opts: { days?: number; now?: Date } = {},
): Metrics {
  const days = opts.days ?? 14;
  const now = opts.now ?? new Date();
  const jobs = new Map(input.jobs.map((j) => [j.id, j]));
  const eventsOf = new Map<string, MetricsEvent[]>();
  for (const e of input.events) eventsOf.set(e.applicationId, [...(eventsOf.get(e.applicationId) ?? []), e]);

  const sent = input.applications.filter((a) => a.submittedAt);
  const outcome = (a: MetricsApplication) => {
    const evs = (eventsOf.get(a.id) ?? []).filter((e) => e.at >= a.submittedAt!);
    const replies = evs.filter((e) => REPLY_EVENTS.has(e.type)).sort((x, y) => +x.at - +y.at);
    return {
      replied: replies.length > 0,
      firstReply: replies[0]?.at ?? null,
      interview: evs.some((e) => INTERVIEW_EVENTS.has(e.type)),
      offer: evs.some((e) => e.type === "offer"),
      noReply: !replies.length && evs.some((e) => e.type === "ghosted"),
      rejected: evs.some((e) => e.type === "rejected"),
    };
  };
  const results = sent.map((a) => ({ app: a, job: jobs.get(a.jobId), ...outcome(a) }));

  const funnel: FunnelStep[] = [
    { key: "discovered", label: "Found", count: input.jobs.length },
    { key: "matched", label: "Matched", count: input.jobs.filter((j) => j.matchScore != null && j.matchScore >= j.minScore).length },
    { key: "applied", label: "Applied", count: sent.length },
    { key: "replied", label: "Replied", count: results.filter((r) => r.replied).length },
    { key: "interview", label: "Interview", count: results.filter((r) => r.interview).length },
    { key: "offer", label: "Offer", count: results.filter((r) => r.offer).length },
  ];

  const split = (key: (r: (typeof results)[number]) => string, order?: string[]): Rates[] => {
    const groups = new Map<string, Rates>();
    for (const label of order ?? []) groups.set(label, { label, applied: 0, replied: 0, interviews: 0 });
    for (const r of results) {
      const label = key(r);
      const g = groups.get(label) ?? { label, applied: 0, replied: 0, interviews: 0 };
      g.applied++;
      if (r.replied) g.replied++;
      if (r.interview) g.interviews++;
      groups.set(label, g);
    }
    return [...groups.values()].filter((g) => g.applied > 0 || order?.includes(g.label));
  };

  const perDay: Metrics["perDay"] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    perDay.push({ day: dayKey(d), sent: 0 });
  }
  const dayIndex = new Map(perDay.map((p, i) => [p.day, i]));
  for (const a of sent) {
    const i = dayIndex.get(dayKey(a.submittedAt!));
    if (i !== undefined) perDay[i]!.sent++;
  }

  const health = new Map<string, RouteHealth>();
  for (const a of input.applications) {
    const label = ROUTE[jobs.get(a.jobId)?.applyMethod ?? ""] ?? "Not checked";
    const h = health.get(label) ?? { label, sent: 0, needsYou: 0, failed: 0, applyYourself: 0 };
    if (a.status === "submitted") h.sent++;
    else if (a.status === "needs_attention") h.needsYou++;
    else if (a.status === "failed") h.failed++;
    else if (a.status === "external") h.applyYourself++;
    else continue; // queued, running, dry runs and cancelled ones haven't ended in a result
    health.set(label, h);
  }

  const daysToReply = results.filter((r) => r.firstReply).map((r) => (+r.firstReply! - +r.app.submittedAt!) / 86_400_000);

  return {
    funnel,
    flow: flowOf(input.jobs, results),
    byRoute: split((r) => ROUTE[r.job?.applyMethod ?? ""] ?? "Not checked", ["Easy Apply", "Company site"]),
    bySource: split((r) => SOURCE[r.job?.source ?? ""] ?? r.job?.source ?? "Unknown"),
    byScore: split(
      (r) => (r.job?.matchScore == null ? "No score" : SCORE_BUCKETS.find((b) => r.job!.matchScore! >= b.min)!.label),
      SCORE_BUCKETS.map((b) => b.label),
    ),
    byCv: split((r) => (r.app.cv === "tailored" ? "Tailored CV" : r.app.cv === "base" ? "Base CV" : "No CV recorded"), [
      "Tailored CV",
      "Base CV",
    ]),
    perDay,
    health: [...health.values()],
    medianDaysToReply: median(daysToReply),
    noReply: results.filter((r) => r.noReply).length,
    waiting: results.filter((r) => !r.replied && !r.noReply).length,
  };
}

const FLOW_NODES: FlowNode[] = [
  { id: "found", label: "Found", column: 0, kind: "progress" },
  { id: "matched", label: "Matched", column: 1, kind: "progress" },
  { id: "unmatched", label: "Below match score", column: 1, kind: "stop" },
  { id: "unscored", label: "Not scored", column: 1, kind: "stop" },
  { id: "applied", label: "Applied", column: 2, kind: "progress" },
  { id: "notApplied", label: "Not applied", column: 2, kind: "stop" },
  { id: "replied", label: "Replied", column: 3, kind: "progress" },
  { id: "waiting", label: "Waiting", column: 3, kind: "stop" },
  { id: "noReply", label: "No reply", column: 3, kind: "stop" },
  { id: "interview", label: "Interview", column: 4, kind: "progress" },
  { id: "inProcess", label: "In process", column: 4, kind: "stop" },
  { id: "rejected", label: "Rejected", column: 4, kind: "stop" },
  { id: "offer", label: "Offer", column: 5, kind: "progress" },
  { id: "interviewing", label: "Interviewing", column: 5, kind: "stop" },
  { id: "rejectedLate", label: "Rejected", column: 5, kind: "stop" },
];

/**
 * Every job's path: scored as a match or not, applied or not; every sent application's:
 * replied or not, then interview, rejection or still in process, then offer.
 */
function flowOf(
  jobs: MetricsJob[],
  results: { job?: MetricsJob; replied: boolean; interview: boolean; offer: boolean; noReply: boolean; rejected: boolean }[],
): Flow {
  const counts = new Map<string, number>();
  const add = (source: string, target: string, n = 1) => counts.set(`${source}>${target}`, (counts.get(`${source}>${target}`) ?? 0) + n);
  const group = (j: MetricsJob | undefined) =>
    !j || j.matchScore == null ? "unscored" : j.matchScore >= j.minScore ? "matched" : "unmatched";

  for (const j of jobs) add("found", group(j));
  const appliedFrom = new Map<string, number>();
  for (const r of results) appliedFrom.set(group(r.job), (appliedFrom.get(group(r.job)) ?? 0) + 1);
  for (const [g, n] of appliedFrom) add(g, "applied", n);
  const matched = jobs.filter((j) => group(j) === "matched").length;
  add("matched", "notApplied", Math.max(0, matched - (appliedFrom.get("matched") ?? 0)));

  for (const r of results) {
    if (!r.replied) {
      add("applied", r.noReply ? "noReply" : "waiting");
      continue;
    }
    add("applied", "replied");
    if (!r.interview) {
      add("replied", r.rejected ? "rejected" : "inProcess");
      continue;
    }
    add("replied", "interview");
    add("interview", r.offer ? "offer" : r.rejected ? "rejectedLate" : "interviewing");
  }

  const links = [...counts]
    .filter(([, value]) => value > 0)
    .map(([key, value]) => {
      const [source, target] = key.split(">") as [string, string];
      return { source, target, value };
    });
  const used = new Set(links.flatMap((l) => [l.source, l.target]));
  return { nodes: FLOW_NODES.filter((n) => used.has(n.id)), links };
}

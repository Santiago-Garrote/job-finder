import type { Flow, Metrics, Rates, RouteHealth } from "@jf/core";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/** Under this many applications a rate is shown, but flagged as too few to compare. */
const FEW = 5;

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");

/** The search in numbers: headline rates, funnel, pace vs cap, and the splits. */
export function MetricsSection({ metrics: m, cap }: { metrics: Metrics; cap: number }) {
  const applied = m.funnel.find((s) => s.key === "applied")!.count;
  const replied = m.funnel.find((s) => s.key === "replied")!.count;
  const interviews = m.funnel.find((s) => s.key === "interview")!.count;
  const tiles = [
    { label: "Applied", value: String(applied), note: `${m.waiting} waiting · ${m.noReply} no reply` },
    { label: "Reply rate", value: pct(replied, applied), note: `${replied} of ${applied} got a reply from a person` },
    { label: "Interview rate", value: pct(interviews, applied), note: `${interviews} interview${interviews === 1 ? "" : "s"}` },
    {
      label: "Time to first reply",
      value: m.medianDaysToReply == null ? "—" : `${m.medianDaysToReply < 1 ? "<1" : Math.round(m.medianDaysToReply)}d`,
      note: "median, over applications with a reply",
    },
  ];

  return (
    <div className="grid gap-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.label} size="sm">
            <CardHeader>
              <CardDescription>{t.label}</CardDescription>
              <p className="text-3xl font-semibold">{t.value}</p>
              <CardDescription className="text-xs">{t.note}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>
      {applied > 0 && applied < FEW && (
        <p className="-mt-2 text-xs text-muted-foreground">
          Only {applied} application{applied === 1 ? "" : "s"} sent so far: rates move a lot with each reply until there are more.
        </p>
      )}

      <FlowChart flow={m.flow} />

      <Card>
        <CardHeader>
          <CardTitle>What gets replies</CardTitle>
          <CardDescription>Reply and interview rate of sent applications, split four ways. Rows with fewer than {FEW} are faded.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <RatesTable title="Way of applying" rows={m.byRoute} />
          <RatesTable title="Match score" rows={m.byScore} />
          <RatesTable title="Where it was found" rows={m.bySource} />
          <RatesTable title="CV" rows={m.byCv} />
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <PerDay days={m.perDay} cap={cap} />
        <Health rows={m.health} />
      </div>
    </div>
  );
}

/** Sankey layout in viewBox units: plot height, node width, gap between nodes, room for labels. */
const SK = { width: 1000, plot: 260, node: 10, gap: 14, slot: 30, labels: 150 };

/**
 * The funnel as a Sankey diagram: every job found flows to where it stopped (below the
 * match score, not applied, waiting for a reply…) or on to the next stage. Band widths
 * are to scale, so a few applications out of many jobs show as thin threads.
 */
function FlowChart({ flow }: { flow: Flow }) {
  const total = flow.links.filter((l) => l.source === "found").reduce((n, l) => n + l.value, 0);
  if (!total) return null;
  const inflow = (id: string) => flow.links.filter((l) => l.target === id).reduce((n, l) => n + l.value, 0);
  const outflow = (id: string) => flow.links.filter((l) => l.source === id).reduce((n, l) => n + l.value, 0);
  const value = (id: string) => Math.max(inflow(id), outflow(id));
  const lastColumn = Math.max(...flow.nodes.map((n) => n.column));
  const k = SK.plot / total;
  const thick = (v: number) => Math.max(2, v * k);
  const step = (SK.width - SK.node - SK.labels) / Math.max(1, lastColumn);

  // Stack each column top to bottom; small nodes still get a label-sized slot.
  const pos = new Map<string, { x: number; y: number; h: number }>();
  for (let c = 0; c <= lastColumn; c++) {
    let y = 0;
    for (const n of flow.nodes.filter((x) => x.column === c)) {
      const h = thick(value(n.id));
      pos.set(n.id, { x: c * step, y, h });
      y += Math.max(h, SK.slot) + SK.gap;
    }
  }
  const height = Math.max(...[...pos.values()].map((p) => p.y + Math.max(p.h, SK.slot)));

  // Bands leave each node in the order of their targets and arrive in the order of their sources.
  const order = (id: string) => flow.nodes.findIndex((n) => n.id === id);
  const outAt = new Map<string, number>();
  const inAt = new Map<string, number>();
  const bands = [...flow.links]
    .sort((a, b) => order(a.source) - order(b.source) || order(a.target) - order(b.target))
    .map((l) => {
      const s = pos.get(l.source)!;
      const t = pos.get(l.target)!;
      const w = thick(l.value);
      const y0 = s.y + (outAt.get(l.source) ?? 0);
      const y1 = t.y + (inAt.get(l.target) ?? 0);
      outAt.set(l.source, (outAt.get(l.source) ?? 0) + w);
      inAt.set(l.target, (inAt.get(l.target) ?? 0) + w);
      const x0 = s.x + SK.node;
      const x1 = t.x;
      const xm = (x0 + x1) / 2;
      return {
        ...l,
        kind: flow.nodes.find((n) => n.id === l.target)!.kind,
        d: `M${x0},${y0} C${xm},${y0} ${xm},${y1} ${x1},${y1} L${x1},${y1 + w} C${xm},${y1 + w} ${xm},${y0 + w} ${x0},${y0 + w} Z`,
      };
    });
  const label = (id: string) => flow.nodes.find((n) => n.id === id)!.label;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Funnel</CardTitle>
        <CardDescription>
          Where every job found ended up. Blue moves on to the next stage; gray stopped there (for now). Widths are to scale.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <svg
          viewBox={`-2 -4 ${SK.width + 4} ${height + 8}`}
          className="w-full min-w-[640px]"
          role="img"
          aria-label={`Funnel: ${flow.links.map((l) => `${l.value} from ${label(l.source)} to ${label(l.target)}`).join(", ")}`}
        >
          {bands.map((b) => (
            <path
              key={`${b.source}>${b.target}`}
              d={b.d}
              className={
                b.kind === "progress"
                  ? "fill-primary opacity-30 transition-opacity hover:opacity-60"
                  : "fill-muted-foreground opacity-20 transition-opacity hover:opacity-45"
              }
            >
              <title>{`${label(b.source)} → ${label(b.target)}: ${b.value} (${pct(b.value, outflow(b.source))} of ${label(b.source).toLowerCase()})`}</title>
            </path>
          ))}
          {flow.nodes.map((n) => {
            const p = pos.get(n.id)!;
            const v = value(n.id);
            return (
              <g key={n.id}>
                <rect
                  x={p.x}
                  y={p.y}
                  width={SK.node}
                  height={p.h}
                  rx={2}
                  className={n.kind === "progress" ? "fill-primary" : "fill-muted-foreground/60"}
                >
                  <title>{`${n.label}: ${v} (${pct(v, total)} of all found)`}</title>
                </rect>
                <text x={p.x + SK.node + 6} y={p.y + Math.min(p.h, SK.slot) / 2} dominantBaseline="middle" className="text-[13px]">
                  <tspan className="fill-foreground">{n.label}</tspan>
                  <tspan className="fill-muted-foreground"> {v}</tspan>
                </text>
              </g>
            );
          })}
        </svg>
      </CardContent>
    </Card>
  );
}

/** Columns of applications sent per day, with the daily cap as a reference line. */
function PerDay({ days, cap }: { days: Metrics["perDay"]; cap: number }) {
  const top = Math.max(1, cap, ...days.map((d) => d.sent));
  const total = days.reduce((n, d) => n + d.sent, 0);
  const label = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sent per day</CardTitle>
        <CardDescription>
          Last {days.length} days: {total} sent{cap ? `, against the LinkedIn cap of ${cap}/day` : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="relative h-40 border-b border-border">
          {cap > 0 && (
            <div className="absolute inset-x-0 border-t border-border" style={{ bottom: `${(cap / top) * 100}%` }}>
              <span className="absolute -top-4 right-0 text-[11px] text-muted-foreground">cap {cap}</span>
            </div>
          )}
          <div className="absolute inset-0 flex items-end gap-0.5">
            {days.map((d) => (
              <div key={d.day} className="group relative flex h-full flex-1 items-end justify-center">
                {d.sent > 0 && (
                  <div className="w-full max-w-6 rounded-t-[4px] bg-primary" style={{ height: `${(d.sent / top) * 100}%` }} />
                )}
                <Tip>
                  {label(d.day)}: {d.sent} sent
                </Tip>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{label(days[0]!.day)}</span>
          <span>Today</span>
        </div>
      </CardContent>
    </Card>
  );
}

function RatesTable({ title, rows }: { title: string; rows: Rates[] }) {
  return (
    <div className="grid content-start gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {rows.every((r) => !r.applied) ? (
        <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead className="text-right">Sent</TableHead>
              <TableHead className="w-2/5">Replied</TableHead>
              <TableHead className="text-right">Interview</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.label} className={r.applied < FEW ? "text-muted-foreground" : undefined}>
                <TableCell>{r.label}</TableCell>
                <TableCell className="text-right tabular-nums">{r.applied}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 flex-1 rounded-full bg-primary/15">
                      <div className="h-full rounded-full bg-primary" style={{ width: r.applied ? `${(r.replied / r.applied) * 100}%` : 0 }} />
                    </div>
                    <span className="w-9 text-right tabular-nums">{pct(r.replied, r.applied)}</span>
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{pct(r.interviews, r.applied)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

/** Where each attempt ended, per way of applying: how often it works without you. */
function Health({ rows }: { rows: RouteHealth[] }) {
  if (!rows.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>How applying goes</CardTitle>
        <CardDescription>Where each application attempt ended. Dry runs and queued ones aren&apos;t counted.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead className="text-right">Sent</TableHead>
              <TableHead className="text-right">Needs you</TableHead>
              <TableHead className="text-right">Apply yourself</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead className="text-right">Done alone</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const total = r.sent + r.needsYou + r.applyYourself + r.failed;
              return (
                <TableRow key={r.label}>
                  <TableCell>{r.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.sent}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.needsYou}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.applyYourself}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.failed}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{pct(r.sent, total)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** Hover tooltip for a chart mark; the parent needs `group relative`. */
function Tip({ children }: { children: React.ReactNode }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md ring-1 ring-foreground/10 group-hover:block"
    >
      {children}
    </span>
  );
}

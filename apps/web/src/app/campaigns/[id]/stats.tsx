import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TONE_CLASS } from "@/lib/application-status";
import { ago } from "@/lib/format";
import { CHANNEL_LABEL, REPLY_CLASS } from "@/lib/outreach";
import { loadCampaignStats } from "@/server/outreach-queries";

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");

function duration(hours: number | null): string {
  if (hours === null) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} days`;
}

function Tile({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="grid gap-0.5 rounded-lg border p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

/** How a campaign is going (every campaign together without an id): funnel, channels, which message got the answer, how people answered and why they said no. */
export async function CampaignStats({ id, title = "Results" }: { id?: string; title?: string }) {
  const s = await loadCampaignStats(id);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>Answers count only when a person wrote: auto-replies and bounces don&apos;t. Read receipts only show for people who keep them on.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Tile label="Targets" value={s.targets} hint={`${s.byStage.new} not contacted`} />
          <Tile label="Contacted" value={s.contacted} />
          <Tile label="Answered" value={s.replied} hint={s.replyRate === null ? undefined : `${Math.round(s.replyRate * 100)}% of contacted`} />
          <Tile label="Interested" value={s.positive} hint={`${s.byStage.meeting} meeting · ${s.byStage.won} won`} />
          <Tile label="Lost" value={s.byStage.lost} />
          <Tile label="Time to answer" value={duration(s.medianHoursToReply)} hint="median" />
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          {s.byChannel.length > 0 && (
            <div className="grid content-start gap-2">
              <h3 className="text-sm font-medium">By channel</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Channel</TableHead>
                    <TableHead className="text-right">Sent</TableHead>
                    <TableHead className="text-right">Answered</TableHead>
                    <TableHead className="text-right">Delivered</TableHead>
                    <TableHead className="text-right">Read</TableHead>
                    <TableHead className="text-right">Bounced</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.byChannel.map((c) => (
                    <TableRow key={c.channel}>
                      <TableCell>{CHANNEL_LABEL[c.channel] ?? c.channel}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.sent}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.replied} <span className="text-xs text-muted-foreground">{pct(c.replied, c.contacted)}</span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.channel === "whatsapp" ? c.delivered : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.channel === "whatsapp" ? c.read : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.bounced || ""}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {s.byStep.length > 0 && (
            <div className="grid content-start gap-2">
              <h3 className="text-sm font-medium">Which message got the answer</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Message</TableHead>
                    <TableHead className="text-right">Sent</TableHead>
                    <TableHead className="text-right">First answers after it</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.byStep.map((r) => (
                    <TableRow key={r.label}>
                      <TableCell>{r.label}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.sent}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {r.answered} <span className="text-xs text-muted-foreground">{pct(r.answered, r.sent)}</span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {s.classes.length > 0 && (
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">How they answered</h3>
            <div className="flex flex-wrap gap-2">
              {s.classes.map(({ cls, n }) => {
                const c = REPLY_CLASS[cls] ?? { label: cls, tone: "muted" as const };
                return (
                  <Badge key={cls} className={TONE_CLASS[c.tone]}>
                    {c.label} · {n}
                  </Badge>
                );
              })}
            </div>
          </div>
        )}

        {s.objections.length > 0 && (
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">Objections</h3>
            <ul className="grid gap-3 text-sm">
              {s.objections.map((o, i) => (
                <li key={i} className="grid gap-0.5">
                  <span className="flex gap-2">
                    <span className="font-medium">{o.target}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{ago(o.at)}</span>
                  </span>
                  {o.texts.map((t, j) => (
                    <span key={j} className="text-muted-foreground">
                      {t}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

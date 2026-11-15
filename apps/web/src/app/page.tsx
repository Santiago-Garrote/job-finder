import { ArrowRight, Upload, Wand2 } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { loadMetrics, loadOverview, loadPipeline, loadProfile, loadRecentCvs } from "@/server/queries";
import { MetricsSection } from "./metrics";
import { PipelineCard } from "./pipeline";

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="Where the search stands: what's found, what's sent, and what comes back." />
      <Suspense fallback={<Loading />}>
        <Overview />
      </Suspense>
    </>
  );
}

async function Overview() {
  const [stored, overview, recent, { metrics, cap }, pipeline] = await Promise.all([
    loadProfile(),
    loadOverview(),
    loadRecentCvs(),
    loadMetrics(),
    loadPipeline(),
  ]);

  if (!stored) {
    return (
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>Start with your profile</CardTitle>
          <CardDescription>
            Everything (CVs, tailoring, form answers) is built from it. Import your current CV and review the result.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex gap-2">
          <Link href="/profile/import" className={buttonVariants()}>
            <Upload /> Import CV
          </Link>
          <Link href="/profile" className={buttonVariants({ variant: "outline" })}>
            Start from scratch
          </Link>
        </CardContent>
      </Card>
    );
  }

  const apply = overview.settings;
  const stats = [
    {
      label: "Jobs to review",
      value: overview.toReview,
      note: `${overview.jobs} found${overview.pending ? ` · ${overview.pending} being read` : ""}`,
      href: "/jobs",
    },
    { label: "Tailored CVs", value: overview.tailored },
  ];

  return (
    <div className="grid gap-6">
      <div className="grid gap-4 sm:grid-cols-3">
        {stats.map((s) => (
          <Card key={s.label} size="sm">
            <CardHeader>
              <CardDescription>{s.label}</CardDescription>
              <p className="text-3xl font-semibold tabular-nums">
                {s.href ? (
                  <Link href={s.href} className="hover:underline">
                    {s.value}
                  </Link>
                ) : (
                  s.value
                )}
              </p>
              {s.note && <CardDescription className="text-xs">{s.note}</CardDescription>}
            </CardHeader>
          </Card>
        ))}
        <Card size="sm">
          <CardHeader>
            <CardDescription>Auto-apply</CardDescription>
            <CardTitle className="flex items-center gap-2">
              {!apply.enabled ? (
                <Badge variant="secondary">Off</Badge>
              ) : apply.dryRun ? (
                <Badge variant="outline">Dry run</Badge>
              ) : (
                <Badge>Live</Badge>
              )}
            </CardTitle>
            <CardDescription className="text-xs">LinkedIn cap {apply.dailyCap.linkedin ? `${apply.dailyCap.linkedin}/day` : "none"}</CardDescription>
          </CardHeader>
        </Card>
      </div>

      <PipelineCard p={pipeline} />

      <MetricsSection metrics={metrics} cap={cap} />

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div className="grid gap-1">
            <CardTitle>Recent tailored CVs</CardTitle>
            <CardDescription>Profile v{stored.version}</CardDescription>
          </div>
          <Link href="/tailor" className={buttonVariants({ size: "sm" })}>
            <Wand2 /> Tailor for a job
          </Link>
        </CardHeader>
        <CardContent>
          {recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">None yet. Paste a job offer to get your first tailored CV.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Role</TableHead>
                  <TableHead className="text-right">Match</TableHead>
                  <TableHead className="text-right">Rejected edits</TableHead>
                  <TableHead className="text-right">Created</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {recent.map((cv) => (
                  <TableRow key={cv.id}>
                    <TableCell>
                      <span className="font-medium">{cv.title}</span>
                      <span className="text-muted-foreground"> · {cv.company}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {cv.matchScore != null ? `${Math.round(cv.matchScore)}%` : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{cv.issues?.length ?? 0}</TableCell>
                    <TableCell className="text-right text-muted-foreground">{cv.createdAt.toLocaleDateString()}</TableCell>
                    <TableCell className="text-right">
                      <Link href={`/cv/${cv.id}`} className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label="Open">
                        <ArrowRight />
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

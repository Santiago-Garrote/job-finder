import { indexBullets, requirementCoverage, type ValidationIssue } from "@jf/core";
import { Download, ExternalLink, ShieldCheck } from "lucide-react";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadCv, loadValidProfile } from "@/server/queries";

export default function CvPage({ params }: PageProps<"/cv/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <CvDetail params={params} />
    </Suspense>
  );
}

const ISSUE_LABEL: Record<ValidationIssue["kind"], string> = {
  new_term: "Mentioned something the source doesn't back",
  new_number: "Introduced a number not in the source",
  too_long: "Rewrite much longer than the original",
  unknown_id: "Referenced an item not in your profile",
  foreign_bullet: "Moved a bullet to a different job",
  missing_experience: "Left out a job (restored)",
};

async function CvDetail({ params }: { params: PageProps<"/cv/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [row, stored] = await Promise.all([loadCv(id), loadValidProfile()]);
  if (!row?.job || !stored) notFound();
  const { cv, job } = row;

  const coverage = job.requirements ? requirementCoverage(stored.profile, job.requirements) : null;
  const bullets = indexBullets(stored.profile);
  const issues = cv.issues ?? [];
  const where = (at: string) => {
    const text = bullets.get(at)?.bullet.text;
    if (text) return `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`;
    return at === "summary" || at === "headline" ? `the ${at}` : at;
  };

  return (
    <>
      <PageHeader
        title={`${job.title} · ${job.company}`}
        description={job.requirements?.summary}
        actions={
          <>
            {!job.url.endsWith(".invalid/manual") && (
              <a href={job.url} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}>
                <ExternalLink /> Posting
              </a>
            )}
            <a href={`/pdf/${cv.id}?download`} className={buttonVariants()}>
              <Download /> Download PDF
            </a>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="grid content-start gap-6">
          {coverage && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between">
                  Requirements
                  <Badge variant={coverage.score >= 70 ? "default" : "secondary"}>{coverage.score}% match</Badge>
                </CardTitle>
                <CardDescription>What the posting asks for, and whether your profile covers it.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                {(["must", "nice"] as const).map((kind) => {
                  const ms = coverage.matches.filter((m) => m.kind === kind);
                  if (!ms.length) return null;
                  return (
                    <div key={kind}>
                      <p className="mb-1.5 text-xs font-medium text-muted-foreground uppercase">
                        {kind === "must" ? "Required" : "Nice to have"}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {ms.map((m) => (
                          <span
                            key={m.term}
                            title={m.coveredBy ? `Covered by ${m.coveredBy}` : "Not in your profile"}
                            className={
                              m.coveredBy
                                ? "rounded-md bg-success/15 px-2 py-0.5 text-success"
                                : "rounded-md bg-muted px-2 py-0.5 text-muted-foreground line-through decoration-muted-foreground/50"
                            }
                          >
                            {m.term}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Rewrites ({cv.plan?.rewrites.length ?? 0})</CardTitle>
              <CardDescription>Bullets rephrased for this role, next to your original wording.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {cv.plan?.rewrites.length ? (
                cv.plan.rewrites.map((r) => (
                  <div key={r.bulletId} className="grid gap-1 rounded-lg border p-3">
                    <p className="text-muted-foreground line-through decoration-muted-foreground/40">
                      {bullets.get(r.bulletId)?.bullet.text ?? "(bullet no longer in profile)"}
                    </p>
                    <p>{r.text}</p>
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground">Your original wording was used throughout.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-success" /> Truth check
              </CardTitle>
              <CardDescription>
                {issues.length
                  ? `${issues.length} change${issues.length === 1 ? "" : "s"} the LLM proposed were rejected; the CV uses your original data there instead.`
                  : "Every line on this CV traces back to your profile."}
              </CardDescription>
            </CardHeader>
            {issues.length > 0 && (
              <CardContent>
                <ul className="grid gap-1.5 text-sm">
                  {issues.map((issue, i) => (
                    <li key={i}>
                      <span className="font-medium">{ISSUE_LABEL[issue.kind]}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        · {issue.detail} in {where(issue.at)}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            )}
          </Card>

          <p className="text-xs text-muted-foreground">
            {cv.provider}/{cv.model} · profile v{cv.profileVersion} · {cv.createdAt.toLocaleString()}
          </p>
        </div>

        <iframe
          title="CV preview"
          src={`/pdf/${cv.id}`}
          className="h-[80dvh] min-h-[600px] w-full rounded-xl border bg-white lg:sticky lg:top-4"
        />
      </div>
    </>
  );
}

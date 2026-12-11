import { NEEDS_ACCOUNT, SYSTEM_LABEL, type ApplySystem } from "@jf/apply";
import { requirementCoverage } from "@jf/core";
import { ArrowRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { RequirementsCard } from "@/components/requirements-card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ago } from "@/lib/format";
import { loadLlmChoices } from "@/server/llm";
import { APPLICATION_STATUS, TONE_CLASS } from "@/lib/application-status";
import { cn } from "@/lib/utils";
import { loadApplyState, loadJob, loadValidProfile } from "@/server/queries";
import { JobActions } from "../job-actions";
import { ApplyMethodBadge } from "../apply-method";
import { JobTerms } from "../job-terms";
import { ApplyOnLinkedIn } from "./apply-on-linkedin";
import { FetchDescription } from "./fetch-description";
import { TailorFromJob } from "./tailor-from-job";

export default function JobPage({ params }: PageProps<"/jobs/[id]">) {
  return (
    <>
      <Suspense fallback={<Loading />}>
        <JobDetail params={params} />
      </Suspense>
    </>
  );
}

async function JobDetail({ params }: { params: PageProps<"/jobs/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [data, stored, llm, apply] = await Promise.all([loadJob(id), loadValidProfile(), loadLlmChoices(), loadApplyState()]);
  if (!data) notFound();
  const { job, cvs, application } = data;
  const coverage = job.requirements && stored ? requirementCoverage(stored.profile, job.requirements) : null;

  return (
    <>
      <PageHeader
        title={`${job.title} · ${job.company}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {job.remote && <Badge variant="outline">Remote</Badge>}
            <ApplyMethodBadge method={job.applyMethod} />
            <JobTerms engagement={job.engagement} pay={job.pay} />
            {job.location && <span>{job.location}</span>}
            <span>· {job.source} · posted {ago(job.postedAt ?? job.discoveredAt).replace(/^(?=[A-Z])/, "in ")}</span>
          </span>
        }
        actions={
          <>
            <JobActions id={job.id} status={job.status} size="sm" />
            <a href={job.url} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline", size: "sm" })}>
              <ExternalLink /> Posting
            </a>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="grid content-start gap-6">
          {coverage ? (
            <RequirementsCard coverage={coverage} addable />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Requirements</CardTitle>
                <CardDescription>
                  {job.analyzeError
                    ? `Couldn't read this offer: ${job.analyzeError.split("\n")[0]}`
                    : !stored
                      ? "Save your profile to see how you match."
                      : job.description == null
                        ? "Waiting for the description. The worker fetches one every 1–2 minutes, or get this one now."
                        : "Not read yet. The worker will get to it, or tailoring reads it now."}
                </CardDescription>
              </CardHeader>
              {job.description == null && (
                <CardContent>
                  <FetchDescription jobId={job.id} />
                </CardContent>
              )}
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Tailor your CV</CardTitle>
              <CardDescription>
                {job.requirements ? "Uses the requirements already read, so only one AI call." : "Reads the offer first, then tailors."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!job.description ? (
                <p className="text-sm text-muted-foreground">Available once the description has been fetched.</p>
              ) : stored ? (
                <TailorFromJob jobId={job.id} choices={llm.choices} automatic={llm.routes.tailor ?? []} />
              ) : (
                <Link href="/profile" className={buttonVariants()}>
                  Set up your profile first
                </Link>
              )}
            </CardContent>
          </Card>
          {job.source !== "freelancer" && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center justify-between gap-2">
                  {job.source !== "linkedin"
                    ? job.applyHow?.method === "email"
                      ? "Apply by email"
                      : "Apply"
                    : job.applyMethod === "offsite"
                      ? "Apply on the company's site"
                      : "Apply on LinkedIn"}
                  {application && (
                    <Link
                      href={`/applications/${application.id}`}
                      className={cn("rounded-md px-2 py-0.5 text-xs font-medium", TONE_CLASS[APPLICATION_STATUS[application.status]!.tone])}
                    >
                      {APPLICATION_STATUS[application.status]!.label}
                    </Link>
                  )}
                </CardTitle>
                <CardDescription>
                  {job.source !== "linkedin" && !job.applyHow
                    ? "Reads the posting for how to apply (an email address, or an application page), then emails it or fills the page, with a CV tailored to this job. "
                    : ""}
                  {job.applyHow?.method === "email"
                    ? apply.settings.dryRun || apply.settings.email.dryRun
                      ? "Email dry run is on: writes the email with your tailored CV attached, without sending it."
                      : "Sends a real email from your Gmail with a CV tailored to this job."
                    : apply.settings.dryRun
                      ? "Dry run is on: fills in every step with a tailored CV, then discards instead of sending. Turn it off in Settings once the answers look right."
                      : "Sends a real application with a CV tailored to this job."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {job.source === "linkedin" && !apply.session ? (
                  <p className="text-sm text-muted-foreground">
                    Connect LinkedIn first: in a terminal, run <code className="font-mono text-xs">nix develop -c pnpm linkedin:login</code>{" "}
                    and log in.
                  </p>
                ) : !job.description || !stored ? (
                  <p className="text-sm text-muted-foreground">Needs the job description and your profile.</p>
                ) : application?.status === "submitted" ? (
                  <p className="text-sm text-muted-foreground">Already applied.</p>
                ) : job.applySystem && NEEDS_ACCOUNT.has(job.applySystem as ApplySystem) ? (
                  <p className="text-sm text-muted-foreground">
                    It applies on {SYSTEM_LABEL[job.applySystem as ApplySystem]}, which needs an account for each company, so this one is
                    yours to do
                    {job.applyUrl && (
                      <>
                        :{" "}
                        <a href={job.applyUrl} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
                          open the application
                        </a>
                      </>
                    )}
                    .
                  </p>
                ) : (
                  <div className="grid gap-3">
                    {job.applyHow && job.applyHow.method !== "site" && (
                      <p className="text-sm text-muted-foreground">
                        {job.applyHow.method === "email"
                          ? `By email to ${job.applyHow.email}${job.applyHow.subject ? `, with "${job.applyHow.subject}" in the subject` : ""}.`
                          : "The posting doesn't say how to apply; this one is yours."}
                        {job.applyHow.instructions && ` It asks: ${job.applyHow.instructions}`}
                      </p>
                    )}
                    {job.applyMethod === "offsite" && job.source === "linkedin" && (
                      <p className="text-sm text-muted-foreground">
                        Applies on the company&apos;s site
                        {job.applySystem && ` (${SYSTEM_LABEL[job.applySystem as ApplySystem] ?? job.applySystem})`}: it follows
                        LinkedIn&apos;s Apply button there and fills the form the same way, using saved steps for that site when it has
                        them.
                      </p>
                    )}
                    <ApplyOnLinkedIn
                      jobId={job.id}
                      dryRun={apply.settings.dryRun}
                      companySite={job.applyMethod === "offsite"}
                      outside={job.source !== "linkedin"}
                      choices={llm.choices}
                      automatic={llm.routes.answer ?? []}
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          )}
          {cvs.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>CVs for this job</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-1 text-sm">
                {cvs.map((cv) => (
                  <Link key={cv.id} href={`/cv/${cv.id}`} className="flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-muted">
                    <span>
                      {cv.createdAt.toLocaleString()} <span className="text-muted-foreground">· {cv.model}</span>
                    </span>
                    <ArrowRight className="size-4" />
                  </Link>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Description</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-sm leading-relaxed whitespace-pre-wrap">
              {job.description || (
                <span className="text-muted-foreground">
                  {job.description == null ? "Not fetched yet. Use “Fetch description now”, or the worker gets it within the next hour or so." : "This posting was taken down."}
                </span>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

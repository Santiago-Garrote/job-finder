import { Upload } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadMetrics, loadProfile } from "@/server/queries";
import { CampaignStats } from "./campaigns/[id]/stats";
import { MetricsSection } from "./metrics";
import { Today } from "./today-section";

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="What needs you today, and how the job search and your prospecting are going." />
      <Suspense fallback={<Loading />}>
        <Overview />
      </Suspense>
    </>
  );
}

async function Overview() {
  const stored = await loadProfile();

  return (
    <div className="grid gap-8">
      {!stored && (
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
      )}

      <section className="grid gap-3">
        <h2 className="text-lg font-semibold">Today</h2>
        <Today />
      </section>

      <section className="grid gap-3">
        <h2 className="text-lg font-semibold">Job search</h2>
        <Suspense fallback={<Loading label="Working out the numbers…" />}>
          <JobSearchResults />
        </Suspense>
      </section>

      <section className="grid gap-3">
        <h2 className="text-lg font-semibold">Prospecting</h2>
        <Suspense fallback={<Loading label="Working out the numbers…" />}>
          <CampaignStats title="Every campaign together" />
        </Suspense>
      </section>
    </div>
  );
}

/** The funnel and rates across every hunt. */
async function JobSearchResults() {
  const { metrics, cap } = await loadMetrics();
  return <MetricsSection metrics={metrics} cap={cap} />;
}

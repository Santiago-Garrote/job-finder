import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { loadLlmChoices } from "@/server/llm";
import { GithubFlow } from "./github-flow";

export const metadata: Metadata = { title: "Add from GitHub" };

export default function GithubPage() {
  return (
    <>
      <PageHeader
        title="Add from GitHub"
        description="Paste your GitHub profile, an organisation you've built things in, or single repos. The AI reads each public repo's README, languages and dependency files and adds them to your profile as projects and skills. Nothing is saved until you review it and click Save."
      />
      <Suspense fallback={<Loading />}>
        <Flow />
      </Suspense>
    </>
  );
}

async function Flow() {
  const { choices, routes } = await loadLlmChoices();
  return <GithubFlow choices={choices} automatic={routes.import ?? []} />;
}

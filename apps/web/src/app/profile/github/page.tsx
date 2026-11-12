import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { loadGithubRepos } from "@/server/github";
import { loadLlmChoices } from "@/server/llm";
import { GithubFlow } from "./github-flow";

export const metadata: Metadata = { title: "Add from GitHub" };

export default function GithubPage() {
  return (
    <>
      <PageHeader
        title="Add from GitHub"
        description="Pick repos from your connected account, or paste links. The AI reads each repo's README, languages and dependency files, and with your account your own commits and pull requests, and adds them to your profile as projects and skills. Nothing is saved until you review it and click Save."
      />
      <Suspense fallback={<Loading />}>
        <Flow />
      </Suspense>
    </>
  );
}

async function Flow() {
  const [{ choices, routes }, account] = await Promise.all([loadLlmChoices(), loadGithubRepos()]);
  return <GithubFlow choices={choices} automatic={routes.import ?? []} account={account} />;
}

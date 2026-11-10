import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { loadLlmChoices } from "@/server/llm";
import { TailorForm } from "./tailor-form";

export const metadata: Metadata = { title: "Tailor CV" };

export default function TailorPage() {
  return (
    <>
      <PageHeader
        title="Tailor a CV for a job"
        description="Paste an offer. Its requirements are extracted, a CV is built from your profile to match them, and anything that can't be traced to your profile is removed."
      />
      <Suspense fallback={<Loading />}>
        <Form />
      </Suspense>
    </>
  );
}

async function Form() {
  const { choices, routes } = await loadLlmChoices();
  return <TailorForm choices={choices} automatic={routes.tailor ?? []} />;
}

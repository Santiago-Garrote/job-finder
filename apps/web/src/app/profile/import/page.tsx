import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { ImportFlow } from "./import-flow";

export const metadata: Metadata = { title: "Import profile" };

export default function ImportPage() {
  return (
    <>
      <PageHeader
        title="Import from your CV"
        description="Paste your CV or upload a PDF (LinkedIn's “More → Save to PDF” works). The LLM transcribes it into the profile editor. Nothing is saved until you review it and click Save."
      />
      <ImportFlow />
    </>
  );
}

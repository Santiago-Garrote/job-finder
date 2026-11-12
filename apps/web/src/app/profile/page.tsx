import { GitBranch, Upload } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { ProfileEditor } from "@/components/profile-editor/editor";
import { buttonVariants } from "@/components/ui/button";
import { loadPendingQuestions, loadProfile } from "@/server/queries";

export const metadata: Metadata = { title: "Profile" };

export default function ProfilePage() {
  return (
    <>
      <PageHeader
        title="Profile"
        description="Your real data, the single source for every CV. Tailoring can select, reorder and rephrase what's here, never add to it."
        actions={
          <>
            <Link href="/profile/github" className={buttonVariants({ variant: "outline" })}>
              <GitBranch /> Add from GitHub
            </Link>
            <Link href="/profile/import" className={buttonVariants({ variant: "outline" })}>
              <Upload /> Import from CV
            </Link>
          </>
        }
      />
      <Suspense fallback={<Loading />}>
        <StoredProfile />
      </Suspense>
    </>
  );
}

async function StoredProfile() {
  const [stored, pendingQuestions] = await Promise.all([loadProfile(), loadPendingQuestions()]);
  return <ProfileEditor initial={stored?.data ?? null} version={stored?.version ?? null} pendingQuestions={pendingQuestions} />;
}

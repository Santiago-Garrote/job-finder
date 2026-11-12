"use client";

import type { ProfileInput } from "@jf/core";
import { FileText, Loader2, Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { saveProfile, type FieldError } from "@/server/actions";
import { clean, describePath, toDraft, type Draft } from "./model";
import {
  AnswersSection,
  BasicsSection,
  EducationSection,
  ExperienceSection,
  ProjectsSection,
  SkillsSection,
  sameQuestion,
  type AskedQuestion,
  type Update,
} from "./sections";

export function ProfileEditor({
  initial,
  version: initialVersion,
  afterSave,
  pendingQuestions = [],
  startDirty = false,
}: {
  initial: ProfileInput | null;
  version: number | null;
  /** Required questions applications stopped on, shown under Form answers to answer. */
  pendingQuestions?: AskedQuestion[];
  /** Where to go after a successful save (the import flow returns to /profile). */
  afterSave?: string;
  /** `initial` is a change to the saved profile (Add from GitHub), not what's saved. */
  startDirty?: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  const [dirty, setDirty] = useState(startDirty);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [saving, startSaving] = useTransition();
  const [version, setVersion] = useState(initialVersion);

  const update: Update = useCallback((fn) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      fn(next);
      return next;
    });
    setDirty(true);
  }, []);

  const save = () =>
    startSaving(async () => {
      const result = await saveProfile(clean(draft));
      if (result.ok) {
        setErrors([]);
        setDraft(toDraft(result.saved));
        setDirty(false);
        setVersion(result.version);
        toast.success(
          `Profile saved (v${result.version})${result.restarted ? `. ${result.restarted} application${result.restarted === 1 ? "" : "s"} waiting on your answers will start again within a minute.` : ""}`,
        );
        if (afterSave) router.push(afterSave);
        else router.refresh();
      } else {
        setErrors(result.errors);
        toast.error(result.errors.length === 1 ? "1 field needs fixing" : `${result.errors.length} fields need fixing`);
      }
    });

  const unanswered = pendingQuestions.filter((q) => !draft.screeningAnswers.some((a) => sameQuestion(a.question, q.question)));
  const counts = {
    experience: draft.experiences.length,
    projects: draft.projects.length,
    skills: draft.skills.length,
    answers: draft.screeningAnswers.length,
  };

  return (
    <div className="grid gap-6">
      <div className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-b bg-background/90 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <p className="text-sm text-muted-foreground">
          {version !== null ? `Saved version ${version}` : "Not saved yet"}
          {dirty && <span className="text-warning"> · unsaved changes</span>}
        </p>
        <div className="flex gap-2">
          {version !== null && !dirty && (
            <a href="/pdf/base" target="_blank" className={buttonVariants({ variant: "outline" })}>
              <FileText /> Base CV
            </a>
          )}
          <Button onClick={save} disabled={saving || (!dirty && version !== null)}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />} Save profile
          </Button>
        </div>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="mb-2 font-medium text-destructive">Fix these before saving:</p>
          <ul className="grid gap-1">
            {errors.map((e) => (
              <li key={e.path + e.message}>
                <span className="font-medium">{describePath(draft, e.path) || "Profile"}</span>: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Tabs defaultValue="basics">
        <TabsList className="flex-wrap">
          <TabsTrigger value="basics">Basics</TabsTrigger>
          <TabsTrigger value="experience">Experience ({counts.experience})</TabsTrigger>
          <TabsTrigger value="projects">Projects ({counts.projects})</TabsTrigger>
          <TabsTrigger value="skills">Skills ({counts.skills})</TabsTrigger>
          <TabsTrigger value="education">Education & languages</TabsTrigger>
          <TabsTrigger value="answers">
            Form answers ({counts.answers})
            {unanswered.length > 0 && <span className="ml-1 rounded bg-warning/15 px-1.5 text-xs text-warning">{unanswered.length} to answer</span>}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="basics" className="pt-4">
          <BasicsSection draft={draft} update={update} />
        </TabsContent>
        <TabsContent value="experience" className="pt-4">
          <ExperienceSection draft={draft} update={update} />
        </TabsContent>
        <TabsContent value="projects" className="pt-4">
          <ProjectsSection draft={draft} update={update} />
        </TabsContent>
        <TabsContent value="skills" className="pt-4">
          <SkillsSection draft={draft} update={update} />
        </TabsContent>
        <TabsContent value="education" className="pt-4">
          <EducationSection draft={draft} update={update} />
        </TabsContent>
        <TabsContent value="answers" className="pt-4">
          <AnswersSection draft={draft} update={update} asked={unanswered} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

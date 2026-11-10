"use client";

import { Loader2, Plus, Sparkles } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DocumentUpload } from "@/components/document-upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { suggestSkillCategories } from "@/server/actions";
import { AddButton, ItemControls, move, TagInput, TextAreaField, TextField } from "./fields";
import { idMaker, type Draft } from "./model";

export type Update = (fn: (d: Draft) => void) => void;
type Props = { draft: Draft; update: Update };

const LEVELS = ["", "basic", "intermediate", "advanced", "expert"] as const;
const selectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export function BasicsSection({ draft, update }: Props) {
  const b = draft.basics;
  return (
    <Card>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <TextField label="Full name" value={b.name} onChange={(v) => update((d) => void (d.basics.name = v))} />
        <TextField
          label="Headline"
          hint="Default headline; tailoring may adjust it per job."
          value={b.headline}
          onChange={(v) => update((d) => void (d.basics.headline = v))}
        />
        <TextField label="Email" type="email" value={b.email} onChange={(v) => update((d) => void (d.basics.email = v))} />
        <TextField label="Phone" value={b.phone} onChange={(v) => update((d) => void (d.basics.phone = v))} />
        <TextField
          label="Location"
          placeholder="Córdoba, Argentina"
          value={b.location}
          onChange={(v) => update((d) => void (d.basics.location = v))}
        />
        <TextAreaField
          label="Summary"
          className="sm:col-span-2"
          rows={4}
          value={b.summary}
          onChange={(v) => update((d) => void (d.basics.summary = v))}
        />
        <div className="grid gap-3 sm:col-span-2">
          <Label>Links</Label>
          {b.links.map((link, i) => (
            <div key={i} className="flex items-end gap-2">
              <TextField
                label="Label"
                className="w-40"
                value={link.label}
                onChange={(v) => update((d) => void (d.basics.links[i]!.label = v))}
              />
              <TextField
                label="URL"
                className="flex-1"
                value={link.url}
                onChange={(v) => update((d) => void (d.basics.links[i]!.url = v))}
              />
              <ItemControls
                index={i}
                count={b.links.length}
                what="link"
                onMove={(f, t) => update((d) => move(d.basics.links, f, t))}
                onRemove={() => update((d) => void d.basics.links.splice(i, 1))}
              />
            </div>
          ))}
          <AddButton onClick={() => update((d) => void d.basics.links.push({ label: "", url: "" }))}>Add link</AddButton>
        </div>
      </CardContent>
    </Card>
  );
}

/** Bullets with their skills. Shared by experiences and projects. */
function BulletList({
  ownerId,
  bullets,
  update,
  select,
}: {
  ownerId: string;
  bullets: Draft["experiences"][number]["bullets"];
  update: Update;
  select: (d: Draft) => Draft["experiences"][number]["bullets"];
}) {
  return (
    <div className="grid gap-3">
      <Label>Achievements</Label>
      <p className="-mt-2 text-xs text-muted-foreground">
        One fact per bullet. List the skills each bullet shows: tailoring can only attribute those skills to it.
      </p>
      {bullets.map((bullet, i) => (
        <div key={bullet.id} className="grid gap-2 rounded-lg border bg-muted/30 p-3">
          <div className="flex gap-2">
            <Textarea
              aria-label={`Bullet ${i + 1}`}
              rows={2}
              value={bullet.text}
              onChange={(e) => update((d) => void (select(d)[i]!.text = e.target.value))}
            />
            <ItemControls
              index={i}
              count={bullets.length}
              what="bullet"
              onMove={(f, t) => update((d) => move(select(d), f, t))}
              onRemove={() => update((d) => void select(d).splice(i, 1))}
            />
          </div>
          <TagInput
            label="Skills shown"
            placeholder="PostgreSQL, Redis"
            value={bullet.skills}
            onChange={(v) => update((d) => void (select(d)[i]!.skills = v))}
          />
        </div>
      ))}
      <AddButton
        onClick={() => update((d) => void select(d).push({ id: idMaker(d).child(ownerId), text: "", skills: [] }))}
      >
        Add bullet
      </AddButton>
    </div>
  );
}

export function ExperienceSection({ draft, update }: Props) {
  return (
    <div className="grid gap-4">
      {draft.experiences.map((e, i) => (
        <Card key={e.id}>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>{e.title || e.company ? `${e.title} — ${e.company}` : "New experience"}</CardTitle>
            <ItemControls
              index={i}
              count={draft.experiences.length}
              what="experience"
              onMove={(f, t) => update((d) => move(d.experiences, f, t))}
              onRemove={() => update((d) => void d.experiences.splice(i, 1))}
            />
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <TextField label="Company" value={e.company} onChange={(v) => update((d) => void (d.experiences[i]!.company = v))} />
            <TextField label="Title" value={e.title} onChange={(v) => update((d) => void (d.experiences[i]!.title = v))} />
            <TextField
              label="Location"
              value={e.location}
              onChange={(v) => update((d) => void (d.experiences[i]!.location = v))}
            />
            <div className="grid grid-cols-2 gap-4">
              <TextField
                label="Start"
                type="month"
                value={e.start}
                onChange={(v) => update((d) => void (d.experiences[i]!.start = v))}
              />
              <TextField
                label="End"
                type="month"
                hint="Empty = current"
                value={e.end}
                onChange={(v) => update((d) => void (d.experiences[i]!.end = v))}
              />
            </div>
            <div className="sm:col-span-2">
              <BulletList ownerId={e.id} bullets={e.bullets} update={update} select={(d) => d.experiences[i]!.bullets} />
            </div>
          </CardContent>
        </Card>
      ))}
      <AddButton
        onClick={() =>
          update((d) =>
            void d.experiences.unshift({ id: idMaker(d).make("experience"), company: "", title: "", start: "", bullets: [] }),
          )
        }
      >
        Add experience
      </AddButton>
    </div>
  );
}

export function ProjectsSection({ draft, update }: Props) {
  return (
    <div className="grid gap-4">
      {draft.projects.map((p, i) => (
        <Card key={p.id}>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>{p.name || "New project"}</CardTitle>
            <ItemControls
              index={i}
              count={draft.projects.length}
              what="project"
              onMove={(f, t) => update((d) => move(d.projects, f, t))}
              onRemove={() => update((d) => void d.projects.splice(i, 1))}
            />
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <TextField label="Name" value={p.name} onChange={(v) => update((d) => void (d.projects[i]!.name = v))} />
            <TextField label="URL" value={p.url} onChange={(v) => update((d) => void (d.projects[i]!.url = v))} />
            <TextAreaField
              label="Description"
              className="sm:col-span-2"
              rows={2}
              value={p.description}
              onChange={(v) => update((d) => void (d.projects[i]!.description = v))}
            />
            <TagInput
              label="Skills used"
              className="sm:col-span-2"
              value={p.skills}
              onChange={(v) => update((d) => void (d.projects[i]!.skills = v))}
            />
            <div className="sm:col-span-2">
              <BulletList ownerId={p.id} bullets={p.bullets} update={update} select={(d) => d.projects[i]!.bullets} />
            </div>
          </CardContent>
        </Card>
      ))}
      <AddButton
        onClick={() =>
          update((d) => void d.projects.push({ id: idMaker(d).make("project"), name: "", description: "", skills: [], bullets: [] }))
        }
      >
        Add project
      </AddButton>
    </div>
  );
}

/**
 * Ask the AI for categories of the skills that have none (they'd show under "Other" on
 * the CV). Applied to the draft only, so you review them and Save profile.
 */
function CategorizeSkills({ draft, update }: Props) {
  const [running, start] = useTransition();
  const missing = draft.skills.filter((s) => s.name.trim() && !s.category?.trim());
  if (!missing.length) return null;
  const existing = [...new Set(draft.skills.map((s) => s.category?.trim()).filter((c): c is string => !!c))];
  const run = () =>
    start(async () => {
      const res = await suggestSkillCategories(
        missing.map((s) => s.name.trim()),
        existing,
      );
      if (!res.ok) return void toast.error(res.error);
      const n = Object.keys(res.categories).length;
      update((d) => {
        for (const s of d.skills) if (!s.category?.trim() && res.categories[s.name.trim()]) s.category = res.categories[s.name.trim()];
      });
      if (n) toast.success(`Categorized ${n} skill${n === 1 ? "" : "s"}. Check them, then Save profile.`);
      else toast.warning("No categories came back; try again.");
    });
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3">
      <Button type="button" size="sm" variant="outline" disabled={running} onClick={run}>
        {running ? <Loader2 className="animate-spin" /> : <Sparkles />} Categorize {missing.length} skill{missing.length === 1 ? "" : "s"}
      </Button>
      <p className="text-xs text-muted-foreground">
        These have no category, so the CV lists them under &ldquo;Other&rdquo;. The AI groups them, reusing your existing categories
        {existing.length ? ` (${existing.slice(0, 5).join(", ")}${existing.length > 5 ? "…" : ""})` : ""}; only categories, never
        levels. Nothing is saved until you Save profile.
      </p>
    </div>
  );
}

export function SkillsSection({ draft, update }: Props) {
  return (
    <Card>
      <CardContent className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          Skills you can back up. Aliases are other spellings that count as the same skill (Postgres for PostgreSQL). Order is
          the default order on the base CV.
        </p>
        <CategorizeSkills draft={draft} update={update} />
        {draft.skills.map((s, i) => (
          <div key={s.id} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_8rem_5rem_1.5fr_auto]">
            <TextField label="Skill" value={s.name} onChange={(v) => update((d) => void (d.skills[i]!.name = v))} />
            <TextField
              label="Category"
              placeholder="Databases"
              value={s.category}
              onChange={(v) => update((d) => void (d.skills[i]!.category = v))}
            />
            <div className="grid gap-1.5">
              <Label htmlFor={`level-${s.id}`}>Level</Label>
              <select
                id={`level-${s.id}`}
                className={selectClass}
                value={s.level ?? ""}
                onChange={(e) =>
                  update((d) => void (d.skills[i]!.level = (e.target.value || undefined) as Draft["skills"][number]["level"]))
                }
              >
                {LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {l || "—"}
                  </option>
                ))}
              </select>
            </div>
            <TextField
              label="Years"
              type="number"
              min={0}
              step={0.5}
              value={s.years?.toString()}
              onChange={(v) => update((d) => void (d.skills[i]!.years = v === "" ? undefined : Number(v)))}
            />
            <TagInput label="Aliases" value={s.aliases} onChange={(v) => update((d) => void (d.skills[i]!.aliases = v))} />
            <ItemControls
              index={i}
              count={draft.skills.length}
              what="skill"
              onMove={(f, t) => update((d) => move(d.skills, f, t))}
              onRemove={() => update((d) => void d.skills.splice(i, 1))}
            />
          </div>
        ))}
        <AddButton onClick={() => update((d) => void d.skills.push({ id: idMaker(d).make("skill"), name: "", aliases: [] }))}>
          Add skill
        </AddButton>
      </CardContent>
    </Card>
  );
}

export function EducationSection({ draft, update }: Props) {
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Education</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          {draft.education.map((e, i) => (
            <div key={e.id} className="grid items-end gap-2 sm:grid-cols-[1.5fr_1fr_1fr_9rem_9rem_auto]">
              <TextField
                label="Institution"
                value={e.institution}
                onChange={(v) => update((d) => void (d.education[i]!.institution = v))}
              />
              <TextField label="Degree" value={e.degree} onChange={(v) => update((d) => void (d.education[i]!.degree = v))} />
              <TextField label="Field" value={e.field} onChange={(v) => update((d) => void (d.education[i]!.field = v))} />
              <TextField
                label="Start"
                type="month"
                value={e.start}
                onChange={(v) => update((d) => void (d.education[i]!.start = v))}
              />
              <TextField label="End" type="month" value={e.end} onChange={(v) => update((d) => void (d.education[i]!.end = v))} />
              <ItemControls
                index={i}
                count={draft.education.length}
                what="education"
                onMove={(f, t) => update((d) => move(d.education, f, t))}
                onRemove={() => update((d) => void d.education.splice(i, 1))}
              />
            </div>
          ))}
          <AddButton
            onClick={() =>
              update((d) => void d.education.push({ id: idMaker(d).make("education"), institution: "", degree: "" }))
            }
          >
            Add education
          </AddButton>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Languages</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          {draft.languages.map((l, i) => (
            <div key={l.id} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <TextField label="Language" value={l.name} onChange={(v) => update((d) => void (d.languages[i]!.name = v))} />
              <TextField
                label="Level"
                placeholder="Native, C1, B2…"
                value={l.level}
                onChange={(v) => update((d) => void (d.languages[i]!.level = v))}
              />
              <ItemControls
                index={i}
                count={draft.languages.length}
                what="language"
                onMove={(f, t) => update((d) => move(d.languages, f, t))}
                onRemove={() => update((d) => void d.languages.splice(i, 1))}
              />
            </div>
          ))}
          <AddButton
            onClick={() => update((d) => void d.languages.push({ id: idMaker(d).make("language"), name: "", level: "" }))}
          >
            Add language
          </AddButton>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Certifications</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          {draft.certifications.map((c, i) => (
            <div key={c.id} className="grid items-end gap-2 sm:grid-cols-[1.5fr_1fr_9rem_1fr_auto]">
              <TextField label="Name" value={c.name} onChange={(v) => update((d) => void (d.certifications[i]!.name = v))} />
              <TextField
                label="Issuer"
                value={c.issuer}
                onChange={(v) => update((d) => void (d.certifications[i]!.issuer = v))}
              />
              <TextField
                label="Date"
                type="month"
                value={c.date}
                onChange={(v) => update((d) => void (d.certifications[i]!.date = v))}
              />
              <TextField label="URL" value={c.url} onChange={(v) => update((d) => void (d.certifications[i]!.url = v))} />
              <ItemControls
                index={i}
                count={draft.certifications.length}
                what="certification"
                onMove={(f, t) => update((d) => move(d.certifications, f, t))}
                onRemove={() => update((d) => void d.certifications.splice(i, 1))}
              />
            </div>
          ))}
          <AddButton
            onClick={() => update((d) => void d.certifications.push({ id: idMaker(d).make("certification"), name: "" }))}
          >
            Add certification
          </AddButton>
        </CardContent>
      </Card>
    </div>
  );
}

const SUGGESTED_QUESTIONS = [
  "Are you legally authorized to work in this country?",
  "Will you now or in the future require visa sponsorship?",
  "What are your salary expectations?",
  "What is your notice period?",
  "Are you willing to relocate?",
  "How did you hear about this position?",
];

/** A required question an application stopped on (see pending_question). */
export interface AskedQuestion {
  id: string;
  question: string;
  kind: string;
  options: string[];
  timesAsked: number;
}

export const sameQuestion = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, " ").trim() === b.toLowerCase().replace(/\s+/g, " ").trim();

/** One asked question with an answer box; "Add" puts it in the draft like any other answer. */
function AskedRow({ q, update }: { q: AskedQuestion; update: Update }) {
  const [answer, setAnswer] = useState("");
  // Distinct, real choices ("on" is a browser default for unlabelled options, not a choice).
  const options = [...new Set(q.options.filter((o) => o && o !== "on"))];
  const id = `asked-${q.id}`;
  return (
    <div className="grid gap-2 rounded-lg border border-warning/40 p-3">
      <label htmlFor={id} className="text-sm font-medium">
        {q.question}
      </label>
      <p className="text-xs text-muted-foreground">
        Asked by {q.timesAsked} application{q.timesAsked === 1 ? "" : "s"}
        {q.kind === "file" && " · a document to upload; it's saved right away and reused for every form that asks for it"}
      </p>
      {q.kind === "file" ? (
        // Saved immediately; also added to the draft so a later "Save profile" keeps it.
        <DocumentUpload
          questionId={q.id}
          inputId={id}
          onSaved={(saved) =>
            update((d) => void d.screeningAnswers.push({ id: idMaker(d).make(q.question.slice(0, 40)), question: q.question, answer: saved, aliases: [] }))
          }
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.length > 0 && options.length <= 12 ? (
            <select id={id} className={`${selectClass} max-w-md`} value={answer} onChange={(e) => setAnswer(e.target.value)}>
              <option value="">Choose…</option>
              {options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : (
            <Input id={id} className="max-w-md" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" />
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!answer.trim()}
            onClick={() =>
              update((d) => void d.screeningAnswers.push({ id: idMaker(d).make(q.question.slice(0, 40)), question: q.question, answer: answer.trim(), aliases: [] }))
            }
          >
            <Plus /> Add
          </Button>
        </div>
      )}
    </div>
  );
}

export function AnswersSection({ draft, update, asked = [] }: Props & { asked?: AskedQuestion[] }) {
  const missing = SUGGESTED_QUESTIONS.filter((q) => !draft.screeningAnswers.some((a) => a.question === q));
  return (
    <Card>
      <CardContent className="grid gap-4">
        {asked.length > 0 && (
          <div className="grid gap-3">
            <div>
              <p className="text-sm font-medium text-warning">Asked by applications, not answered yet ({asked.length})</p>
              <p className="text-xs text-muted-foreground">
                These stopped an application because nothing below answers them. Add an answer, then Save profile: the
                applications waiting on them start again by themselves within a minute.
              </p>
            </div>
            {asked.map((q) => (
              <AskedRow key={q.id} q={q} update={update} />
            ))}
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          Answers the auto-apply worker uses for application forms. A required question that matches nothing here stops that
          application for you to review. The worker never makes up an answer.
        </p>
        {draft.screeningAnswers.map((a, i) => (
          <div key={a.id} className="grid gap-2 rounded-lg border p-3">
            <div className="flex items-end gap-2">
              <TextField
                label="Question"
                className="flex-1"
                value={a.question}
                onChange={(v) => update((d) => void (d.screeningAnswers[i]!.question = v))}
              />
              <ItemControls
                index={i}
                count={draft.screeningAnswers.length}
                what="answer"
                onMove={(f, t) => update((d) => move(d.screeningAnswers, f, t))}
                onRemove={() => update((d) => void d.screeningAnswers.splice(i, 1))}
              />
            </div>
            <TextAreaField
              label="Answer"
              rows={2}
              value={a.answer}
              onChange={(v) => update((d) => void (d.screeningAnswers[i]!.answer = v))}
            />
            <TagInput
              label="Other phrasings"
              hint="Comma-separated variants of the question that should get this answer."
              value={a.aliases}
              onChange={(v) => update((d) => void (d.screeningAnswers[i]!.aliases = v))}
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <AddButton
            onClick={() =>
              update((d) => void d.screeningAnswers.push({ id: idMaker(d).make("answer"), question: "", answer: "", aliases: [] }))
            }
          >
            Add answer
          </AddButton>
          {missing.map((q) => (
            <AddButton
              key={q}
              onClick={() =>
                update((d) => void d.screeningAnswers.push({ id: idMaker(d).make("answer"), question: q, answer: "", aliases: [] }))
              }
            >
              {q}
            </AddButton>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

# job-finder — plan

Goal: run the job search end to end, from finding offers to applying, and track it with numbers.

1. **Profile**: enter your real data once (experience, projects, skills, education, standard screening answers).
2. **CV builder**: render a base CV from that profile (Typst → PDF).
3. **Tailoring**: for each offer, an LLM selects, reorders and rephrases *only* items from your profile. A validator rejects anything that isn't backed by the profile.
4. **Discovery**: scheduled searches on LinkedIn and ATS boards (Greenhouse, Lever, Ashby), plus freelance and contract work (Freelancer.com, the Hacker News hiring thread, We Work Remotely), with dedup and match scoring.
5. **Auto-apply**: a Playwright worker submits applications with the tailored CV (fully automatic, LinkedIn included), protected by safeguards.
6. **Metrics**: a funnel, response rates, and comparisons by source and CV variant, to answer "how is the search going".

## Decisions

| Area | Choice | Why |
|---|---|---|
| Language | All TypeScript | Playwright, official LLM SDKs, and types shared with the UI |
| Web | Next.js 16 + Tailwind 4 | Same stack as uroboros |
| DB | Postgres + Drizzle | Drizzle has no native engine, so it avoids the Prisma pain on NixOS |
| Scheduling | A polling worker (`apps/worker`); the database is the queue | Single user, single process: "searches due" and "jobs without requirements" are just queries |
| LLM | Router over providers per task (import, extract, tailor, answer) with fallback; Claude subscription via `claude -p`, any OpenAI-compatible API, Anthropic API | Subscriptions and free tiers, no lock-in |
| CV render | Typst | Good typography, fast, and templates are plain text |
| Browser | Playwright, persistent profile per platform | Reuses your real logged-in session |
| Hosting | Home server (Docker / NixOS service) | Cron jobs run all the time and your data stays at home |

## Truthfulness guarantee (tailoring)

The LLM never writes a CV freely. It returns a **plan**:

```
{ summary, experiences: [{ id, bulletIds[], rewrites: {bulletId: text} }], skillIds[], projectIds[] }
```

`validateTailoredCv` then checks the plan:
- every id exists in the profile
- rewrites introduce no numbers, dates, or skill/tech names that are missing from the source bullet or the profile
- the summary only mentions skills from the profile

If validation fails, the bad rewrite is dropped and the original bullet text is used instead. The CV is rendered from profile data plus the rewrites that passed.

## Pipeline (search → reply, all automatic)

The worker (`apps/worker`) runs every step as soon as there's something for it; the database is the queue. The dashboard's Pipeline card shows what's waiting at each step.

| # | Step | Picks up | Paced by | Ends in |
|---|---|---|---|---|
| 1 | Search | saved searches past their interval | `intervalHours`; source back-off on 429 | new `job` rows |
| 2 | Read postings | LinkedIn jobs with no description or no apply method | one every 1–2 min | description + Easy Apply / company site |
| 3 | Score | jobs with a description and no requirements (< 3 attempts) | 10 per tick; 15 min pause on LLM rate limit | requirements + `matchScore` |
| 4 | Queue | jobs from auto-apply searches with score ≥ `minScore`, real requirements, no application, not on account-only systems | each apply gap | `application` queued |
| 5 | Apply | queued applications, best match first (re-runs you asked for first) | random gap, daily cap, kill switch, LinkedIn login | sent / dry run / needs you / failed |
| 6 | Re-queue | failed (after 30 min × attempts, max 3), stuck mid-run, dry runs once dry run is off, unresolved company-site stops (max 3) | each apply tick | queued again |
| 7 | Needs you | unanswered questions, captchas, sites that need an account | you | answering a question re-queues by itself |
| 8 | Replies | new emails (Gmail IMAP IDLE, read-only) | instant | `application_event` (received → … → offer / rejected) |
| 9 | No reply | sent, no reply from a person in 30 days | every 6 h | `ghosted` event |

The only steps that wait for you are 7 and the emails it couldn't match to an application.

## Auto-apply safeguards (on by default)

- daily cap per platform (LinkedIn default: 15/day) and random gaps between applications
- `DRY_RUN` mode: fills every field, takes a screenshot, and does not submit
- kill switch in settings, checked before every application
- on a captcha, checkpoint, or unknown required question → stop, set the application to `needs_attention`, and notify. No captcha solving.
- every run saves a Playwright trace and screenshots, so a failure can be inspected

## Data model (core tables)

`profile`: one row holding the whole profile as a zod-validated JSON document (experiences → bullets, projects, skills + aliases, education, screening answers), read and written whole
`job_hunt` (a track of the job search: what you want, what a yes is, paused) → `search` (saved search configs) → `job` (dedup by source + external id) → `cv_version` (base or tailored for a job)
`application` (+ `application_event`: queued → submitted → viewed → interview → offer / rejected / ghosted)
`setting` (caps, dry-run, kill switch)

## Metrics

- funnel: discovered → matched → applied → responded → interview → offer
- response and interview rate by source, by match-score bucket, and by CV variant (tailored vs base)
- applications per day vs cap, failure / needs-attention rate per platform
- median time to first response; ghosted = no event within 21 days

## Milestones

- **M1 Foundation** ✅: monorepo, DB schema + migrations, LLM providers, tailoring + truth validator (tested), Typst CV (en/es), web UI: profile import (paste / PDF → LLM → review), tabbed profile editor, "tailor for this job" with requirement coverage + rewrite diff + truth-check report, PDF preview/download, dashboard
- **AI providers** ✅: per-task routing with fallback + rate-limit cooldown; Claude Pro/Max via Claude Code CLI, OpenRouter (free), Gemini, Anthropic API, Ollama; usage/cost log; Settings page
- **M2 Discovery** ✅: Greenhouse / Lever / Ashby board APIs, LinkedIn guest search (no account), pre-LLM filters, dedup, requirement extraction + scoring (worker and "Run now"), Searches page, Jobs inbox (shortlist/skip), job page with one-call tailoring
- **Freelance & contract work** ✅ discovery: every job has a kind of work (full-time / part-time / contract / freelance / temporary / internship; from the source, the HN header, LinkedIn's employment type, or the AI) and stated pay converted to USD; searches filter on both (min hourly rate, min project budget); sources Freelancer.com (public API), HN "Who is hiring?", We Work Remotely, LinkedIn job type filter. Auto-bidding on Freelancer.com ✅: for auto-apply searches the AI judges each fresh project (bid or skip, hours, price within the budget, days, proposal from the profile); the only hard floor is the search's minimum pay over its own hour estimate; proposals are truth-checked like CVs (rewritten once, else skipped); own switch, dry run (default) and daily cap; every decision, skips included, on the application page; Personal Access Token in `FREELANCER_TOKEN` (30 days, reminded before it expires)
- **M3 Auto-apply** (LinkedIn Easy Apply ✅): logged-in browser profile (`pnpm linkedin:login`), step-by-step form filler (contact details → saved screening answers → AI from profile facts; unknown required question stops), tailored CV upload, dry run, daily cap, random gaps, kill switch that trips on a security check, screenshots and answers per application, Applications page. Next: Greenhouse / Lever / Ashby form fillers
- **M4 Metrics + ops**: email-based status updates ✅ (Gmail IMAP IDLE watcher, matching, en/es classification with AI fallback, timeline + manual events, emails to sort, ghosted after 30 days); next: dashboard funnel metrics, deploy to the home server, Grafana export

## Layout

```
apps/web      Next.js UI + server actions
apps/worker   polling worker: due searches, requirement extraction (later: apply)
packages/core domain schemas (zod), LLM providers, tailoring, validator, scoring
packages/db   drizzle schema, migrations, client
packages/cv   Typst template + renderer
packages/discovery  job sources, filters, search pipeline, analysis
```

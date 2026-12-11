# Outreach campaigns: design proposal

Answers to "What I want from you first" in [PLAN-outreach.md](PLAN-outreach.md), with the decisions taken so far:
first campaign = selling a SaaS to companies; email first, then LinkedIn, contact forms and WhatsApp; personal
Gmail now, one mailbox per campaign later; tracking and per-target pages on a separate public host; **every
channel may send on its own when a campaign turns it on, and you're only told about what's urgent**; new
communications are **pushed** to the platform, never polled.

Nothing here is built yet. I'm waiting for your OK (or changes) before writing code.

---

## 1. What already exists, step by step

| Step | What the repo has today | Reusable as is? | Missing |
|---|---|---|---|
| 1 Idea / goal | Implicit: "get a job" lives in the profile and searches | No | A `campaign` with goal, offer, what a "yes" is |
| 2 Target profile | Search filters + `matchScore` against the profile | The idea (AI scores fit with a reason) | A written target profile per campaign |
| 3 Find targets | `@jf/discovery`: sources → dedup by `(source, externalId)` → AI requirements → score | Dedup + pipeline shape, LLM router | Sources for *organizations/people* (AI web research, CSV/paste import), research notes |
| 4 Verify | Profile import has "AI extracts, you review". Nothing for scraped data | The review pattern | Per-field provenance + `unverified` flag + correction UI |
| 5 Personalize | Tailored CV per job (`cv_version`), truth validator | **Truth validator approach**, per-target file (CV ≈ material) | Per-target material that isn't a CV (demo link, branded page) |
| 6 Contact | Gmail SMTP (`@jf/mail send.ts`), email applications with resend guard, Playwright form filler (`site-form.ts`), LinkedIn browser session | SMTP, form filler, session handling, daily caps + random gaps + kill switch | Channel abstraction, per-target channel choice with fallback, idempotent send |
| 7 Track | `application_event` (email/manual/system), `mail_message`, `apply_attempt`, `activity` | Event-log idea, mail record | Generic event per target with raw payload, human/automated flag, delivery/bounce/visit |
| 8 Follow up | `markGhosted` after 30 days (marks only, never sends) | Scheduler shape | Follow-up sequence, cap, stop on reply |
| 9 Answer | IMAP IDLE watcher (push), en/es classifier with AI fallback, matching by company name | **Watcher**, classifier pattern | Exact threading (`In-Reply-To`/`References`), outreach classes, suggested replies, one conversation across channels |
| 10 Stages | `application.status` + events → status on the Applications page; Pipeline card | UI building blocks | Campaign stages, "next action", **Today** view |
| 11 Learn | `@jf/core metrics.ts` funnel, rates by source/CV variant | Pure-metrics pattern | Objections, rate per channel / message variant |
| Notify | `@jf/notify` (Telegram, Discord, Slack, webhook, desktop), phone app notes over a WebSocket | **Both, as is** | An "urgent" class of event |
| Push | Gmail IMAP IDLE. Phone server = outbound-WS pattern | **Both** | Push from the public host, LinkedIn, WhatsApp |

## 2. Data model

New tables in `@jf/db`, next to the job tables. Job search becomes one campaign *kind*. Its existing tables stay
as they are, so nothing that works today changes.

```
campaign ─┬─< target ─┬─< contact_point          (how to reach them, verified or not)
          │           ├─< material               (per-target demo link, file, branded page)
          │           ├─< message ─< outreach_event
          │           └─< outreach_event         (events not tied to one message: visit, stage change)
          └── facts (truth source, like the profile is for CVs)
```

- **campaign**: `kind` (`job_search | sales | services | collaborators`), name, goal, `yes` (what counts as
  won), target profile (text the AI and you both read), **facts** (product, real clients, prices, links: the only
  things messages may claim), message guidelines, follow-up policy (`days: [4, 9]`, max 2), per-channel
  settings `{ mode: "draft" | "approve" | "auto", dailyCap, gapMinutes }`, `mailbox` (null = the default Gmail),
  `paused`. One `job_search` campaign is seeded. Its "targets" are the existing applications (see below).
- **target**: an organization or a person. Name, org, website, `fit` 0–100 + `fitReason`, `research`
  (notes the AI wrote and you edited, with source URLs), `foundVia` (how it was found), `stage`
  (`new → contacted → engaged → meeting → won | lost`), `doNotContact` (opt-out, permanent for the campaign),
  `nextActionAt` + `nextAction` (drives Today), `verifiedAt`. Unique per `(campaign, normalized domain or email)`,
  so the same company is never added twice.
- **contact_point**: `channel` (`email | linkedin | whatsapp | form | phone`), value, person name/role, `source`
  (URL or "you"), `status` (`unverified | verified | wrong | bounced`), `priority`. The channel is chosen per
  target as the best working contact point the campaign allows. A bounce marks it `bounced` and falls back to
  the next one.
- **material**: `kind` (`link | file | page`), URL or path, an id on the public host, `token` (the
  per-target secret in links). Built by a campaign-kind hook (for the SaaS: "create a branded demo on the
  product's site via its API"). For job search, the tailored CV is the material.
- **message**: direction (`out | in`), channel, contact point, `kind` (`first | followup | reply`), step,
  subject, body, `status` (`draft → approved → sending → sent | failed | cancelled`), `approvedBy`
  (`you | auto`), **`idempotencyKey`** (unique), `externalId` (the Message-ID *we* generate, the WhatsApp id…),
  `threadKey`, and for inbound: `class`, `objection`, `urgent`, `suggestedReply`.
- **outreach_event**: type (`sent, delivered, bounced, opened, visited, clicked, replied, opted_out,
  stage, note`), `at`, `raw` (jsonb, the original payload), `human` (`true | false | null = unknown`),
  source (`email | relay | linkedin | whatsapp | manual | system`).

**Job search as a campaign:** v1 shows it through an adapter. The Today view and stage counts read
`application` + `application_event` and map statuses to stages (`submitted → contacted`,
`response/assessment → engaged`, `interview → meeting`, `offer → won`, `rejected/ghosted → lost`).
No data moves. Later, once outreach is proven, applications can also write `target`/`message` rows, and
the adapter goes away.

## 3. How it runs

### Worker steps (same shape as today's pipeline, the database is the queue)

1. **Research.** For targets the campaign wants (from a CSV/paste, or "find N more like this"), the AI
   researches one at a time with web access. It runs `claude -p` with **only** `WebSearch`/`WebFetch` allowed,
   for this task only. It writes fit + reason, research notes with sources, and contact points marked
   `unverified`. Fields it isn't sure of stay empty.
2. **Verify.** A queue in the UI: you confirm/correct each field. Cheap automatic checks run first
   (MX record exists, website resolves, email domain matches the website) and set a hint, never `verified`.
3. **Draft.** For each verified target, the AI writes the first message from campaign facts + research +
   material. A **campaign truth validator** (same approach as the CV one) rejects numbers, client names,
   results and claims not in `facts`, plus semicolons and filler. A failing draft is rewritten once, else
   left for you.
4. **Send.** By channel mode: `draft` = you send it yourself (copy button / phone note), `approve` = it waits
   for your click, `auto` = it goes. Every send respects per-channel daily cap, random gaps, working hours in
   the target's timezone, the global kill switch, and `doNotContact`.
5. **Follow up.** A target with no human reply after `days[i]` gets follow-up `i`: shorter, different, with
   the easy way out ("if it's not for you, tell me and I'll stop"). It stops at the cap or the moment
   anything human arrives. A visit can bring a follow-up earlier or push it later. It's never mentioned.
6. **Answer.** Each inbound message is classified (`interested, meeting, question, not_interested,
   opt_out, automatic, bounce`) with the objection extracted. `opt_out`/`not_interested` → `lost` +
   `doNotContact`, nothing more is sent. `automatic` (out of office) → the follow-up shifts past the return
   date. `bounce` → fall back to the next contact point. Everything else gets a suggested reply and is
   **urgent**.

### Idempotent sending (safe to resume)

A send is: claim the row (`approved → sending`, with a generated Message-ID stored first) → send → `sent`.
If the worker dies in between, a `sending` row is never just retried. It's checked first: for email, search
the Gmail Sent folder for our Message-ID (IMAP `HEADER Message-ID`). Found = mark sent. Not found = send. For
channels where that can't be checked, it goes to you as "did this go out?". Nobody gets the same message twice.

### "Only tell me what's urgent"

Urgent = a human reply classified `interested`, `meeting` or `question`, or one the classifier isn't sure
about. Each becomes a high-priority notification (Telegram/phone note via the existing `@jf/notify` and
`@jf/phone`) with the suggested reply and buttons: **Send**, **Edit**, **Mark won/lost**. Everything else
(sends, bounces, opt-outs, follow-ups) is silent and shows up in the daily summary and the Today view.

Auto-replying to *human* replies is a separate switch (see decisions). By default replies to people are
always yours to send, even in `auto` campaigns.

### Push, not polling

Every source of new communication tells the platform the moment it happens. The home server stays
Tailscale-only: nothing needs an inbound port.

| Source | How it arrives |
|---|---|
| Email replies, bounces, out-of-office | The existing **IMAP IDLE** watcher (already push). Extended to match by `In-Reply-To`/`References` against our Message-IDs (exact, before the company-name heuristics) and to parse DSN bounces. |
| Visits, clicks, demo use, form submits on the product site, WhatsApp Cloud API webhooks | A small **relay** on the public host receives them (it has the public HTTPS URL). The worker keeps **one outbound WebSocket** to the relay (same pattern as the phone server, reversed). Events arrive instantly, are acked, and are buffered by the relay while the worker is down. HMAC-signed. |
| LinkedIn messages | No webhook exists. The LinkedIn lane keeps the messaging page open in its browser and listens to LinkedIn's own realtime connection (Playwright `page.on("websocket")` / a DOM observer). That's push, but unofficial (see risks). |
| Contact forms | Answers come back by email → IMAP IDLE. |

Scheduled work (follow-ups due, caps resetting) still uses the worker's tick, since time is the trigger
there. Nothing *incoming* is polled.

### Tracking that doesn't lie

- **No open pixels.** They're unreliable (Apple Mail Privacy Protection opens everything, scanners fetch
  them) and they hurt cold-email deliverability. Emails go out as plain text, like today.
- **Visits:** only via material links (`https://<product>/d/<token>`). The relay marks a hit `human: false`
  when it's a known scanner/preview agent (Safe Links, Proofpoint, Mimecast, Slack/WhatsApp unfurlers,
  HEAD/prefetch), or arrives within ~30 s of delivery with no JS. It marks it `human: true` only when the
  page's script reports real interaction (scroll, focus, time on page). Otherwise `null`.
- "Not read" is shown as **unknown**, never "ignored".

## Status (2026-12-10)

**M1 + M2 built**: tables (`packages/db/src/outreach.ts`, migration 0022), `packages/outreach`
(check, classify, stages, targets, write, send, pipeline, inbound), worker wiring (each tick: recover
interrupted sends → first drafts → follow-ups → one send; replies pushed in by the IMAP IDLE watcher),
notifications on stage changes and answers waiting for you, and the pages **Today**, **Campaigns**, a campaign
(settings, paste a list, add one) and a target (research, contacts with verify/wrong, material, the thread
with edit/approve/"I sent it", log a reply from another channel, stage, do-not-contact).

**WhatsApp read (2026-12-10)**: `packages/whatsapp` listens inside WhatsApp Web (ZapZap with its DevTools port, the official client; nothing is sent) and pushes every message with a target number to the worker: their replies go through the same handling as email; what you send from your phone marks the waiting draft sent; delivered/read receipts become events. On connect it catches up on the messages WhatsApp Web has loaded. Low risk, not zero: it reads the official client's page, the way an extension would.

Not yet: LinkedIn sending (LinkedIn is a "draft for me" channel until its browser sender is built and tried
on your account), AI target research (M3), the relay (M4), forms (M5), the Learn page (M6). The job search
shows on Today through its applications; it isn't a campaign row yet.

To try the database tests: `createdb -h localhost -p 5433 -U jobfinder jobfinder_test`,
`DATABASE_URL=postgres://jobfinder@localhost:5433/jobfinder_test pnpm db:migrate`, then
`TEST_DATABASE_URL=postgres://jobfinder@localhost:5433/jobfinder_test pnpm --filter @jf/outreach test`.

## 4. Build order

Each milestone is usable on its own.

1. **M1: the smallest useful version.** Tables + migrations. Campaign form (goal, yes, target profile,
   facts). Targets: paste/CSV import + manual add, research notes, contact points with verify/correct.
   Drafts written by the AI, truth-checked, **approved by you**, sent from Gmail with idempotent send. Replies
   matched by thread headers through the existing watcher, classified, shown as one conversation per
   target. Stages. A **Today** page (replies to answer, drafts to approve, targets to verify, follow-ups
   due), with job search included through the adapter.
2. **M2: follow-ups + auto + urgent.** Follow-up sequences with cap and stop-on-reply, opt-out handling,
   bounce fallback, `auto` mode per channel, urgent notifications with Send/Edit buttons on Telegram and the
   phone.
3. **M3: AI research.** "Find N targets like this profile" with web-enabled research, fit ranking, automatic
   sanity checks.
4. **M4: relay + material.** The relay service and the worker's outbound socket. Per-target material via the
   product's API (branded demo). Visit events with the human/automated filter.
5. **M5: contact forms** through the existing Playwright form filler (`sites` lane).
6. **M6: Learn.** Objections grouped per campaign, reply rate per channel / message variant / follow-up
   step, time to reply.
7. **M7: WhatsApp and LinkedIn** (see risks before this one), then a **mailbox per campaign** (SMTP/IMAP
   settings per campaign, a watcher per mailbox).

## 5. Decisions

**Taken (2026-12-10):**
- Auto campaigns answer human replies too. You're notified only when a prospect **changes stage**
  (engaged, meeting, won, lost/not interested). A reply it can't answer from the facts waits for you,
  and that's notified too.
- LinkedIn: automated on the same account, very low caps, risk accepted.
- WhatsApp: pending the research below.
- Build M1 + M2 together. M3 (AI research) is next.

**WhatsApp research (summary).** No published ban rate exists, from Meta or the library projects. What
there is: a 2026 survey of ~600 SMB accounts found 68% of businesses using unofficial tools (Baileys,
whatsapp-web.js, WAHA) had at least one ban within 12 months. Practitioners report ~10–30 cold messages to
non-contacts as enough to get flagged, and individual reports of 4 numbers banned in 20 minutes. The
official Cloud API needs opt-in for business-initiated messages, and cold sends there lower the template and
number quality rating until messaging is restricted. Conclusion: cold WhatsApp on a number you care about
will very likely be lost. A spare number + unofficial library, at a few messages a day, is a gamble with
a real chance of a ban per campaign.

**Still open:**

1. **Auto-reply to humans.** In an `auto` campaign, may the system also answer *human* replies on its own
   (for example "send me more info" → the demo link + facts)? My proposal: no, always urgent → you, since
   that's where a sale is won or lost.
2. **Auto-send to unverified data.** May `auto` send to contact points nobody verified? Proposal: only
   `verified`, or ones that passed the automatic checks *and* came from the target's own website.
3. **WhatsApp.** The only sanctioned way is the WhatsApp Business **Cloud API**. It needs a business number
   (not your personal one) and Meta-approved templates for the first message, and its policy requires the
   person to have opted in, so **cold** WhatsApp outreach breaks its terms either way. Unofficial libraries
   (whatsapp-web.js, Baileys) get numbers banned. Proposal: WhatsApp only once a target has written to you or
   given their number for that purpose.
4. **LinkedIn.** No API allows sending or reading DMs, so automating them breaks LinkedIn's terms. If it runs
   on the account Easy Apply uses, a restriction would stop the job search too. Options: (a) draft only, you
   send; (b) automate on that account with very low caps (risk accepted, like auto-apply); (c) a separate
   account. Proposal: (a) for first messages, push-reading replies only.
5. **The SaaS's site.** Does it have (or can you add) an API to create a branded demo per company and a
   place to run the relay (a route in the same app, a Cloudflare Worker…)? M4 depends on this.
6. **Which LLMs may see target data.** Proposal: target research and messages only through Claude (CLI).
   No free OpenRouter models, whose providers may log or train on prompts.

## 6. Risks

- **Legal.** Cold B2B email is generally allowed in Argentina and the US (CAN-SPAM: a truthful sender, an
  opt-out, honoured fast, and a postal address for commercial email). In the EU (GDPR + ePrivacy/LSSI)
  emailing *named individuals* without consent is restricted in several countries, while generic company
  addresses are safer. Keep `foundVia` per target so you can answer "where did you get my data". Honour
  opt-outs permanently. Argentina's Ley 25.326 applies to the data you store.
- **Gmail reputation.** Cold email from your personal Gmail risks spam complaints, which could push *job*
  replies into spam. Keep volume low (≈20/day max, gaps, working hours), use plain text, no tracking pixels,
  and avoid attachments on first messages. Move to a per-campaign mailbox on a product domain (with SPF/DKIM/DMARC)
  before scaling.
- **Platform terms.** LinkedIn and unofficial WhatsApp automation can get accounts banned (above).
- **Privacy.** Targets' data lives only in Postgres and the backups under `.data/` (git-ignored). Never in
  git, logs that leave the machine, or notifications beyond a name + one line. The relay stores only token →
  event, never names or emails.
- **Truthfulness at scale.** Auto mode multiplies any invented claim. That's why the campaign `facts` +
  validator gate every outbound message, auto or not.

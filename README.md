# job-finder

Automated job search: build your CV from your real profile, tailor it to each offer (without inventing anything), auto-apply, and track how the search is going. See [PLAN.md](PLAN.md).

## Dev

```sh
nix develop            # or `direnv allow` — node, pnpm, postgres, typst, playwright browsers
cp .env.example .env   # optional keys (OPENROUTER_API_KEY…); Claude Pro works via a logged-in `claude` CLI
pnpm install
pnpm db:start          # local postgres on :5433, data in .data/pg (`pnpm dev` also starts it; needed here so migrate can run)
pnpm db:migrate        # first run, and after schema changes — `pnpm dev` doesn't run it
pnpm db:stop           # stop postgres (`pnpm dev` leaves it running when you quit)
pnpm test && pnpm typecheck
pnpm dev              # starts postgres if needed, then web on http://localhost:3000 + the worker
pnpm linkedin:login   # once: log in to LinkedIn for Easy Apply (opens a browser window)
pnpm data:backup      # database + documents + screenshots + .env → .data/backups/*.tar.gz
pnpm data:restore F   # load a backup here (asks before replacing)
pnpm migrate user@host[:dir] [--linkedin]   # code + data to another machine, installed and restored there
```

The phone app ([apps/android](apps/android/README.md)) builds in its own shell (Android SDK, JDK 17, gradle):

```sh
nix develop .#android -c gradle -p apps/android assembleDebug       # → apps/android/app/build/outputs/apk/debug/app-debug.apk
nix develop .#android -c gradle -p apps/android testDebugUnitTest
pnpm phone:apk        # build it and copy it where the worker serves it: <PHONE_URL>/app.apk
nix develop .#android -c adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk   # or over USB
```

## Packages

| Path | What |
|---|---|
| `packages/core` | Profile/job schemas, pluggable LLM providers, CV tailoring + truth validator |
| `packages/db` | Drizzle schema, migrations, apply safeguards settings |
| `packages/cv` | Typst templates → PDF |
| `packages/discovery` | Job sources (LinkedIn guest search, Greenhouse, Lever, Ashby), filters, search pipeline, requirement analysis |
| `packages/apply` | LinkedIn Easy Apply: browser session, form filler, answer resolution, application queue and caps; Freelancer.com bidding (AI decision, pay floor, truth-checked proposal) |
| `packages/mail` | Inbox watcher (Gmail IMAP IDLE, read-only): matches replies to applications, classifies them (patterns, AI fallback) and records them as events |
| `packages/outreach` | Outreach campaigns (see [DESIGN-outreach.md](DESIGN-outreach.md)): targets with verification, truth-checked drafts, idempotent email sends within caps and hours, follow-ups, replies classified and answered as they arrive (through the inbox watcher), stages |
| `packages/whatsapp` | Reads (never sends) your WhatsApp through WhatsApp Web open on this machine with DevTools on (`QTWEBENGINE_REMOTE_DEBUGGING=127.0.0.1:9222 zapzap`, or `WHATSAPP_DEVTOOLS`): messages with your outreach targets arrive the moment WhatsApp Web gets them |
| `packages/phone` | Phone companion server (see [PLAN-phone.md](PLAN-phone.md)): notes derived from questions, handoffs and news, kept in step over one WebSocket; pairing; `pnpm phone:client <url> <code>` to try it from a terminal |
| `apps/android` | The phone app (Kotlin, not in the pnpm workspace): one WebSocket to `packages/phone`, notes as notifications with buttons and reply boxes |
| `apps/web` | Next.js UI: dashboard (what needs you today, plus results for the job search and for prospecting), profile, Job search (searches, each a track of the job search: Overview, Queries, Jobs, Applications, Chats, Results; plus all jobs, all queries, automation, tailoring), Prospecting (campaigns, the same structure per campaign), settings |
| `apps/worker` | Runs due queries, fetches and reads new job offers, sends queued applications and Freelancer.com bids within the caps |

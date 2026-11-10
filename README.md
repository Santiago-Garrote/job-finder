# job-finder

Automated job search: build your CV from your real profile, tailor it to each offer (without inventing anything), auto-apply, and track how the search is going. See [PLAN.md](PLAN.md).

## Dev

```sh
nix develop            # or `direnv allow` — node, pnpm, postgres, typst, playwright browsers
cp .env.example .env   # optional keys (OPENROUTER_API_KEY…); Claude Pro works via a logged-in `claude` CLI
pnpm install
pnpm db:start          # local postgres on :5433, data in .data/pg
pnpm db:migrate
pnpm test && pnpm typecheck
pnpm dev              # http://localhost:3000
```

## Packages

| Path | What |
|---|---|
| `packages/core` | Profile/job schemas, pluggable LLM providers, CV tailoring + truth validator |
| `packages/db` | Drizzle schema, migrations, apply safeguards settings |
| `packages/cv` | Typst templates → PDF |
| `apps/web` | Next.js UI: profile editor + import, tailoring, CV preview, dashboard |

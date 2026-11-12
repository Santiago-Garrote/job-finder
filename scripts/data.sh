#!/usr/bin/env bash
# Back up, restore, or move everything job-finder knows to another machine.
#
#   pnpm data:backup [file]                 database + documents + screenshots + .env → one .tar.gz
#   pnpm data:restore <file> [--yes]        load a backup here (replaces this database)
#   pnpm migrate <user@host[:dir]> [--linkedin]
#                                           code + data to another machine, set up and restored there
#   pnpm migrate <user@host[:dir]> --code-only
#                                           just the code: update a machine that already runs it, keeping its data
#
# Runs inside the nix devShell (pg_dump, pg_restore). Backups go to .data/backups by default.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

# .env without overriding what's already in the environment (so a test can point elsewhere).
load_env() {
  local file=$1
  [ -f "$file" ] || return 0
  while IFS='=' read -r key value; do
    [[ "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
    [ -n "${!key:-}" ] || export "$key=$value"
  done <"$file"
}

storage_dir() {
  local dir="${STORAGE_DIR:-.data/storage}"
  [[ "$dir" = /* ]] && echo "$dir" || echo "$ROOT/$dir"
}

# The local dev Postgres (scripts/pg.sh) has to be running to dump or restore it.
ensure_local_db() {
  if [[ "${DATABASE_URL:-}" == *"localhost:5433"* ]]; then scripts/pg.sh start >/dev/null; fi
}

backup() {
  load_env .env
  : "${DATABASE_URL:?DATABASE_URL is not set (.env)}"
  local include_linkedin=0 out=""
  for arg in "$@"; do
    case "$arg" in
      --linkedin) include_linkedin=1 ;;
      *) out="$arg" ;;
    esac
  done
  out="${out:-.data/backups/job-finder-$(date +%Y%m%d-%H%M%S).tar.gz}"
  mkdir -p "$(dirname "$out")"
  ensure_local_db

  local tmp storage
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' RETURN
  storage=$(storage_dir)

  echo "Dumping the database…"
  pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL" --file "$tmp/db.dump"

  mkdir -p "$tmp/storage"
  # Documents you uploaded (transcripts) and each application's screenshots and form snapshots.
  # Tailored CV PDFs are regenerated from the database, but the ones sent are kept with their application.
  for part in documents applications; do
    [ -d "$storage/$part" ] && cp -a "$storage/$part" "$tmp/storage/"
  done
  if [ "$include_linkedin" = 1 ] && [ -d "$storage/browser/linkedin" ]; then
    echo "Including the LinkedIn browser session (your login)."
    mkdir -p "$tmp/storage/browser"
    # Chromium's lock files would block the browser on the other machine.
    tar -C "$storage/browser" --exclude='Singleton*' --exclude='*/Cache/*' --exclude='*/Code Cache/*' -cf - linkedin | tar -C "$tmp/storage/browser" -xf -
  fi
  [ -f .env ] && cp .env "$tmp/env"
  {
    echo "created=$(date -Iseconds)"
    echo "commit=$(git rev-parse HEAD 2>/dev/null || echo unknown)"
    echo "host=$(hostname)"
  } >"$tmp/manifest"

  tar -czf "$out" -C "$tmp" .
  chmod 600 "$out" # it holds your personal data and API keys
  echo "Backup: $out ($(du -h "$out" | cut -f1))"
}

restore() {
  local file="" yes=0
  for arg in "$@"; do
    case "$arg" in
      --yes) yes=1 ;;
      *) file="$arg" ;;
    esac
  done
  [ -f "$file" ] || { echo "usage: pnpm data:restore <backup.tar.gz> [--yes]" >&2; exit 1; }

  local tmp
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' RETURN
  tar -xzf "$file" -C "$tmp"
  [ -f "$tmp/db.dump" ] || { echo "$file isn't a job-finder backup (no db.dump)" >&2; exit 1; }

  # This machine's .env wins; a fresh machine gets the backup's.
  if [ ! -f .env ] && [ -f "$tmp/env" ]; then
    cp "$tmp/env" .env
    chmod 600 .env
    echo "Installed .env from the backup."
  elif [ -f "$tmp/env" ]; then
    cp "$tmp/env" .env.from-backup
    chmod 600 .env.from-backup
    echo "Kept this machine's .env; the backup's is in .env.from-backup."
  fi
  load_env .env
  : "${DATABASE_URL:?DATABASE_URL is not set (.env)}"
  local storage
  storage=$(storage_dir)

  echo "Backup: $(tr '\n' ' ' <"$tmp/manifest")"
  if [ "$yes" != 1 ]; then
    read -r -p "Replace the job-finder data at $DATABASE_URL and $storage with this backup? [y/N] " answer
    [[ "$answer" =~ ^[yY] ]] || { echo "Cancelled."; exit 1; }
  fi

  ensure_local_db
  echo "Restoring the database…"
  # --clean replaces what's there; on an empty database the "doesn't exist" notices are expected.
  pg_restore --clean --if-exists --no-owner --no-privileges --dbname "$DATABASE_URL" "$tmp/db.dump" 2> >(grep -v -E "does not exist|^pg_restore: (warning|error): errors ignored" >&2) || true
  echo "Bringing the database up to this code's version…"
  pnpm --silent db:migrate

  mkdir -p "$storage"
  cp -a "$tmp/storage/." "$storage/"
  echo "Restored files into $storage."
  echo "Done. $(psql "$DATABASE_URL" -Atc "select count(*) || ' jobs, ' || (select count(*) from application) || ' applications, profile v' || coalesce((select version from profile), 0) from job")"
}

migrate() {
  local target="" linkedin="" code_only=""
  for arg in "$@"; do
    case "$arg" in
      --linkedin) linkedin="--linkedin" ;;
      --code-only) code_only=1 ;;
      *) target="$arg" ;;
    esac
  done
  [ -n "$target" ] || { echo "usage: pnpm migrate <user@host[:dir]> [--linkedin | --code-only]" >&2; exit 1; }
  local host="${target%%:*}" dir="job-finder"
  [[ "$target" == *:* ]] && dir="${target#*:}"

  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Note: uncommitted changes aren't sent, only commits:"
    git status --short --untracked-files=no
  fi

  local tmp
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' RETURN
  if [ -z "$code_only" ]; then
    echo "1/4 Backing up this machine…"
    backup "$tmp/data.tar.gz" $linkedin
  fi
  echo "2/4 Packing the code ($(git rev-parse --short HEAD))…"
  git bundle create "$tmp/repo.bundle" --all 2>/dev/null

  echo "3/4 Copying to $host…"
  ssh "$host" "mkdir -p ~/.job-finder-migrate && chmod 700 ~/.job-finder-migrate"
  scp -q "$tmp/repo.bundle" $([ -z "$code_only" ] && echo "$tmp/data.tar.gz") "$host:.job-finder-migrate/"

  echo "4/4 Setting up $dir on $host…"
  # -t: restore asks before replacing data that's already there.
  ssh -t "$host" "bash -lc '
    set -e
    if [ -d \"$dir/.git\" ]; then
      cd \"$dir\" && git fetch -q ~/.job-finder-migrate/repo.bundle HEAD && git merge --ff-only -q FETCH_HEAD
    else
      git clone -q ~/.job-finder-migrate/repo.bundle \"$dir\" && cd \"$dir\"
    fi
    nix develop -c pnpm install --frozen-lockfile
    if [ -f ~/.job-finder-migrate/data.tar.gz ]; then
      # The running worker would write to the database while it is replaced.
      systemctl stop job-finder-worker job-finder-web 2>/dev/null || true
      nix develop -c pnpm data:restore ~/.job-finder-migrate/data.tar.gz
    fi
    # The old worker must not act on data the new code migrated (it would send what it doesn't understand).
    systemctl stop job-finder-worker 2>/dev/null || true
    nix develop -c pnpm db:migrate
    # A server runs the production build (the job-finder services, see the homeserver repo).
    if systemctl cat job-finder-web >/dev/null 2>&1; then
      nix develop -c pnpm --filter web build
      systemctl restart job-finder-web job-finder-worker
      echo "Restarted the job-finder services."
    fi
    rm -rf ~/.job-finder-migrate
  '"

  if [ -n "$code_only" ]; then
    echo "Updated the code on $host:$dir ($(git rev-parse --short HEAD))."
    return
  fi
  cat <<EOF

Moved to $host:$dir. To finish there:
  - Claude subscription: run \`claude\` once on $host and log in (or set OPENROUTER_API_KEY in .env).
  - LinkedIn: $( [ -n "$linkedin" ] && echo "your session was copied; if applications say you're logged out, run \`nix develop -c pnpm linkedin:login\` with a screen (ssh -X)." || echo "run \`nix develop -c pnpm linkedin:login\` there (needs a screen: ssh -X, or migrate again with --linkedin to copy this session)." )
  - Settings → Applying: turn off "Show the browser" if $host has no screen.
  - Start it: cd $dir && nix develop -c pnpm dev
EOF
}

case "${1:-}" in
  backup) shift; backup "$@" ;;
  restore) shift; restore "$@" ;;
  migrate) shift; migrate "$@" ;;
  *) echo "usage: $0 backup [file] | restore <file> [--yes] | migrate <user@host[:dir]> [--linkedin]" >&2; exit 1 ;;
esac

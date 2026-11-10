#!/usr/bin/env bash
# Local Postgres for dev (from the nix devShell). Data lives in .data/pg, port 5433.
set -euo pipefail
cd "$(dirname "$0")/.."
PGDATA="$PWD/.data/pg"
PORT=5433
case "${1:-}" in
  start)
    if [ ! -d "$PGDATA" ]; then
      mkdir -p "$PGDATA"
      initdb -D "$PGDATA" -U jobfinder --auth=trust >/dev/null
    fi
    pg_ctl -D "$PGDATA" -o "-p $PORT -k $PGDATA" -l "$PGDATA/log" status >/dev/null 2>&1 \
      || pg_ctl -D "$PGDATA" -o "-p $PORT -k $PGDATA" -l "$PGDATA/log" -w start
    psql -h localhost -p $PORT -U jobfinder -d postgres -tc "SELECT 1 FROM pg_database WHERE datname='jobfinder'" | grep -q 1 \
      || createdb -h localhost -p $PORT -U jobfinder jobfinder
    echo "postgres running on :$PORT"
    ;;
  stop) pg_ctl -D "$PGDATA" stop ;;
  *) echo "usage: $0 start|stop" >&2; exit 1 ;;
esac

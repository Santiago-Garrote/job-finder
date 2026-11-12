#!/usr/bin/env bash
# Build the phone app (apps/android, debug-signed) and put it where the worker serves it,
# at <PHONE_URL>/app.apk (STORAGE_DIR/phone/app.apk).
#
#   pnpm phone:apk
#
# Uses the android devShell (SDK, JDK 17, gradle), so it runs from any shell with nix.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

if [ -z "${STORAGE_DIR:-}" ] && [ -f .env ]; then
  STORAGE_DIR=$(sed -n 's/^STORAGE_DIR=//p' .env | tail -1)
fi
dir="${STORAGE_DIR:-.data/storage}"
[[ "$dir" = /* ]] || dir="$ROOT/$dir"

nix develop "$ROOT#android" -c gradle -p apps/android assembleDebug
install -D -m 644 apps/android/app/build/outputs/apk/debug/app-debug.apk "$dir/phone/app.apk"
echo "→ $dir/phone/app.apk (served at <PHONE_URL>/app.apk)"

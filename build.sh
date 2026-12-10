#!/usr/bin/env bash
# Build the UI into web/dist.
#
# ~/Desktop is synced by iCloud Drive, which stalls and mangles node_modules, so the build runs in a copy of
# web/ under ~/Library/Caches (not synced) and only the finished dist/ comes back.
set -euo pipefail
cd "$(dirname "$0")"
CACHE="${OPENSHELF_BUILD_DIR:-$HOME/Library/Caches/openshelf-demo-web}"
mkdir -p "$CACHE"

rsync -a --delete --exclude node_modules --exclude dist web/ "$CACHE/"
(
  cd "$CACHE"
  if [ ! -x node_modules/.bin/vite ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    echo "Installing packages in ${CACHE}…"
    npm ci --no-audit --no-fund
  fi
  npm run build
)
rsync -a --delete "$CACHE/dist/" web/dist/
echo "Built web/dist"

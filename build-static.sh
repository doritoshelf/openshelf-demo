#!/usr/bin/env bash
# Build the public web version (simulator in the browser, no server) into docs/, for GitHub Pages.
# Like build.sh, it builds in a copy under ~/Library/Caches because ~/Desktop is synced by iCloud Drive.
set -euo pipefail
cd "$(dirname "$0")"
CACHE="${OPENSHELF_BUILD_DIR:-$HOME/Library/Caches/openshelf-demo-web}"
mkdir -p "$CACHE"

rsync -a --delete --exclude node_modules --exclude dist --exclude dist-static web/ "$CACHE/"
(
  cd "$CACHE"
  if [ ! -x node_modules/.bin/vite ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    echo "Installing packages in ${CACHE}..."
    npm ci --no-audit --no-fund
  fi
  npm run build:static
)
mkdir -p docs
rsync -a --delete "$CACHE/dist-static/" docs/
touch docs/.nojekyll  # GitHub Pages: serve the files as they are
echo "Built docs/ (the public web version)"

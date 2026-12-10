#!/usr/bin/env bash
# Build the UI if needed and start the demo server.
#   ./run.sh                                   simulator, http://localhost:8090
#   ./run.sh --device http://192.168.1.16:8000 also point "Live device" at the real OpenShelf
#   ./run.sh --host 0.0.0.0                    reachable from other machines on the network
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/index.html -type f -newer web/dist/index.html 2>/dev/null | head -1)" ]; then
  echo "Building the UI…"
  ./build.sh
fi

exec python3 server.py "$@"

#!/usr/bin/env bash
# ensure-sites.sh <full sha>... — make the signed site (kind normal) of each sha that is missing, through remote.sh (a fresh checkout of the sha).
# The site lands in ~/hm/sites/<sha>-normal on the server remote.sh picks: pin it with FY_REMOTE_ON=test-3 (the matrix run needs it on ITS server).
# Run from a computer that has /tmp/claude-1000/heavy/remote.sh; builds nothing here.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
remote=${REMOTE_SH:-/tmp/claude-1000/heavy/remote.sh}
for sha in "$@"; do
  [ "${#sha}" = 40 ] || {
    echo "need the full 40-char sha, got $sha" >&2
    exit 2
  }
  FY_REMOTE_NOCACHE=1 "$remote" hm-site "$sha" bash -c "$(cat "$here/build-site.sh")" _ normal 2>&1 | grep -E "built site|have site|EXIT CODE" || true
done

#!/usr/bin/env bash
# The full-disk rows of the copy before an update, on a REAL small file system: a 200 MB tmpfs in a private mount namespace
# (no root needed where unprivileged user namespaces are on), with 150 MB of it already used. Usage: run.sh (from the repo root).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
mnt="$(mktemp -d "${TMPDIR:-/tmp}/fy-small-disk-XXXXXX")"
trap 'rmdir "$mnt" 2>/dev/null || true' EXIT
inner() {
  mount -t tmpfs -o size=200m tmpfs "$mnt"
  dd if=/dev/zero of="$mnt/filler" bs=1M count=150 status=none
  df -h "$mnt" | tail -1
  FY_TEST_SMALL_DISK="$mnt" CI=true "$root/scripts/test/swept.sh" bun test --timeout 120000 \
    "$root/packages/core/kernel/tests/integration/host/full-disk.test.ts"
}
export -f inner
export mnt root
unshare --user --map-root-user --mount bash -c inner

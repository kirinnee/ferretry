#!/usr/bin/env bash
set -euo pipefail
#
# Where a test run's homes live. Tests make their homes under scripts/test/swept.sh's run root, which is under /tmp by
# default. On a runner whose /tmp is an overlay filesystem with its layers on different filesystems and `xino` off, a
# FOLDER's inode number there is not persistent (kernel Documentation/filesystems/overlayfs.rst, "Inode properties"),
# so the private-files fence cannot pin a folder by identity and fails closed for the whole disk (docs/grants.md). A
# test that fences a home on such a disk would then refuse what it expects to serve. So when, and only when, /tmp is
# such an overlay, this step mounts a tmpfs at /fyt (as short as /tmp, so socket paths keep their length) and exports
# FY_TEST_TMP_BASE=/fyt for the later steps; swept.sh reads it. On any other runner it changes nothing.
#
# It always PRINTS the facts it decided on, so a run's log says whether /tmp was such an overlay.
#
#   GITHUB_ENV   the file a later step's environment is appended to (unset locally: the variable is only printed)
#   FY_TEST_TMP_BASE_MOUNT   where the tmpfs goes (default /fyt; tests point it at a folder they own)
#
# Usage: scripts/ci/test-tmp-base.sh

mount_at="${FY_TEST_TMP_BASE_MOUNT:-/fyt}"
probe_root="${FY_TEST_TMP_BASE_PROBE:-/tmp}"

fstype="$(stat -f -c %T "${probe_root}" 2>/dev/null || echo unknown)"
echo "test-tmp-base: ${probe_root} filesystem type: ${fstype}"
if command -v findmnt >/dev/null 2>&1; then
  echo "test-tmp-base: findmnt: $(findmnt -no FSTYPE,OPTIONS -T "${probe_root}" 2>/dev/null || echo unavailable)"
fi

probe="$(mktemp -d "${probe_root%/}/fyt-probe.XXXXXX")"
trap 'rm -rf -- "${probe}"' EXIT
: >"${probe}/file"
folder_dev="$(stat -c %d "${probe}")"
file_dev="$(stat -c %d "${probe}/file")"
echo "test-tmp-base: st_dev of a folder: ${folder_dev}; of a file in it: ${file_dev}"

# `stat -f -c %T` names overlayfs "overlayfs" on current coreutils and "overlay" on some.
if [[ ${fstype} != overlay* || ${folder_dev} == "${file_dev}" ]]; then
  echo "test-tmp-base: ${probe_root} keeps one device for folders and files; tests keep it"
  exit 0
fi

echo "test-tmp-base: ${probe_root} is an overlay with split devices; mounting a tmpfs at ${mount_at} for the test homes"
if ! sudo -n mkdir -p "${mount_at}" ||
  ! sudo -n mount -t tmpfs -o size=50%,mode=1777 tmpfs "${mount_at}"; then
  echo "test-tmp-base: could not mount a tmpfs at ${mount_at}; refusing to run the tests on the overlay" >&2
  exit 1
fi
if [[ -n ${GITHUB_ENV:-} ]]; then
  echo "FY_TEST_TMP_BASE=${mount_at}" >>"${GITHUB_ENV}"
fi
echo "test-tmp-base: FY_TEST_TMP_BASE=${mount_at}"

#!/usr/bin/env bash
set -euo pipefail
#
# The ONE owner of a build's STAMP: the unix time (seconds) of the commit it was built from. A build is older or newer
# than another by this number when their semver is the same (the 5.0 preview is `5.0.0` on every commit), so the app,
# the daemon and the stop page all compare it. Every consumer asks this script; none reads `FY_BUILD_TIME` itself.
#
#   build-time.sh            the stamp (stdout)
#   build-time.sh --defines  the `KEY=VALUE` build define, `__FY_BUILD_TIME__=<n>`
#
# `FY_BUILD_TIME` wins when set: a nix build has no `.git` in its sandbox and passes the flake's `src.lastModified`,
# which is the commit's committer time. Otherwise the checkout's `git log -1 --format=%ct` (GoReleaser, compile.sh, the
# Pages build). With neither the script FAILS: a build must never ship a stamp of 0 by accident, because 0 means "older
# than every real build". A run from source (no define) is 0 on purpose.

repository="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

fail() {
  echo "❌ build-time.sh: $*" >&2
  exit 1
}

stamp="$(printf '%s' "${FY_BUILD_TIME:-}" | tr -d '[:space:]')"
if [[ -z ${stamp} ]]; then
  stamp="$(git -C "${repository}" log -1 --format=%ct 2>/dev/null || true)"
  [[ -n ${stamp} ]] || fail "FY_BUILD_TIME is not set and ${repository} has no git commit to read it from"
fi
[[ ${stamp} =~ ^[1-9][0-9]{0,15}$ ]] || fail "the build stamp must be a positive whole number of seconds, not '${stamp}'"

case "${1:-}" in
'') printf '%s\n' "${stamp}" ;;
--defines) printf '__FY_BUILD_TIME__=%s\n' "${stamp}" ;;
*) fail "unknown argument '${1}'" ;;
esac

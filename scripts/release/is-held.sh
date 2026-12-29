#!/usr/bin/env bash
# Is this release tag HELD BACK from everybody?  usage: is-held.sh <tag>      (e.g. v5.0.0, v4.297.5, v5.0.0-rc.1)
#
# The one rule: a release is held when its major version is NOT the major that everybody gets, which is the single
# number in scripts/release/everyone-major. Nothing else spells that rule. A held release is still published, but it is
# never "latest", has no plain Homebrew cask and no Gemfury push (publish.sh hands this answer to GoReleaser, cd.yaml reads it).
# "Not the same" also holds a late repair of an older major after the switch: a 4.x made once everybody has 5 must not become
# "latest" or take the plain cask back (ferretry@4 still gets it).
# To let everybody have the next major, change that one number in a pull request.
#
# Prints `true` (held) or `false` (goes everywhere) and exits 0. It FAILS CLOSED: a missing or odd fact, or a tag it cannot read,
# prints nothing and exits 2, so a caller under `set -e` stops instead of treating the release as open.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fail() {
  echo "is-held.sh: $*" >&2
  exit 2
}

[ $# -eq 1 ] || fail "usage: is-held.sh <tag>"
tag="$1"
[[ ${tag} =~ ^v([0-9]+)\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || fail "'${tag}' is not vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-rc.N"
major="${BASH_REMATCH[1]}"

[ -f "${here}/everyone-major" ] || fail "${here}/everyone-major is missing"
everyone="$(cat "${here}/everyone-major")"
[[ ${everyone} =~ ^[1-9][0-9]*$ ]] || fail "${here}/everyone-major must hold one whole number such as 4, not '${everyone}'"

# 10# keeps a leading zero from reading as octal.
if ((10#${major} != 10#${everyone})); then echo true; else echo false; fi

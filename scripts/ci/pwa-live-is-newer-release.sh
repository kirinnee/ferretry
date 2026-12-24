#!/usr/bin/env bash
set -euo pipefail

# IS THE LIVE APP ALREADY A NEWER RELEASE? `pwa-live-is-newer-release.sh <live commit> <this release tag>`.
# Exit 0 (and say which tag): the live commit itself carries a stable tag vX.Y.Z of the app's major with a HIGHER version than this release tag,
# so a release run for an older tag finds a newer release live already and has nothing to do (the one case where "the live commit is not in
# this tag's history" is green). Exit 1: it does not (the caller then says the way out and goes red). Needs the checkout's tags.
# Environment: FY_APP_MAJOR.

live="${1:?usage: pwa-live-is-newer-release.sh <live commit> <tag>}"
tag="${2:?usage: pwa-live-is-newer-release.sh <live commit> <tag>}"
major="${FY_APP_MAJOR:?FY_APP_MAJOR is required}"
[[ ${tag} =~ ^v${major}\.[0-9]+\.[0-9]+$ ]] || exit 1
while IFS= read -r other; do
  [[ ${other} =~ ^v${major}\.[0-9]+\.[0-9]+$ ]] || continue
  [[ ${other} != "${tag}" ]] || continue
  newest="$(printf '%s\n%s\n' "${tag}" "${other}" | sort -V | tail -n 1)"
  if [[ ${newest} == "${other}" ]]; then
    echo "${other} is on the live commit ${live} and is newer than ${tag}"
    exit 0
  fi
done < <(git tag --points-at "${live}")
exit 1

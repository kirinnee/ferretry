#!/usr/bin/env bash
set -euo pipefail

# WAIT UNTIL A RELEASE IS PUBLIC WITH ALL ITS FILES: `pwa-release-public.sh <tag>`. pwa-pages-v5.yaml's `wait-release` job runs it so that
# nobody meets an app whose release is not there. Read-only: it holds no secret (only the job's own read token) and changes nothing.
#
# Public means: the release exists, is not a draft and not a pre-release, has `checksums.txt`, `checksums.txt.sig` and `install.sh`, and
# every file `checksums.txt` names is also an asset (cd.yaml publishes them over some minutes, the signature last).
#
# A release that does not exist YET (HTTP 404) or is still incomplete is waited for, every FY_RELEASE_POLL_SECONDS (default 60) up to
# FY_RELEASE_WAIT_SECONDS (default 3000, 50 minutes: more than cd.yaml takes). Any other answer from GitHub, or the end of the
# wait, ends the run red: never a deploy on a guess.
#
# Environment: REPOSITORY, GH_TOKEN (for `gh`).

tag="${1:?usage: pwa-release-public.sh <tag>}"
repository="${REPOSITORY:?REPOSITORY is required}"
wait_seconds="${FY_RELEASE_WAIT_SECONDS:-3000}"
poll_seconds="${FY_RELEASE_POLL_SECONDS:-60}"
required=(checksums.txt checksums.txt.sig install.sh)
errors="$(mktemp)"
trap 'rm -f "${errors}"' EXIT

started="${SECONDS}"
while :; do
  reason=""
  if release="$(gh api "repos/${repository}/releases/tags/${tag}" 2>"${errors}")"; then
    draft="$(jq -r '.draft' <<<"${release}")"
    prerelease="$(jq -r '.prerelease' <<<"${release}")"
    mapfile -t assets < <(jq -r '.assets[].name' <<<"${release}")
    if [[ ${draft} != false || ${prerelease} != false ]]; then
      reason="the release is still a draft or a pre-release"
    else
      for name in "${required[@]}"; do
        [[ " ${assets[*]} " == *" ${name} "* ]] || reason="${reason}${reason:+, }${name} is not an asset yet"
      done
      if [[ -z ${reason} ]]; then
        if ! checksums="$(gh release download "${tag}" --repo "${repository}" --pattern checksums.txt --output - 2>"${errors}")"; then
          echo "❌ could not read checksums.txt of ${tag}: $(<"${errors}")" >&2
          exit 1
        fi
        while read -r _ name; do
          [[ -n ${name} ]] || continue
          name="${name#\*}"
          [[ " ${assets[*]} " == *" ${name} "* ]] || reason="${reason}${reason:+, }${name} (named in checksums.txt) is not an asset yet"
        done <<<"${checksums}"
      fi
    fi
    if [[ -z ${reason} ]]; then
      echo "release ${tag} is public with all its files"
      exit 0
    fi
  elif grep -q 'HTTP 404' "${errors}"; then
    reason="the release does not exist yet"
  else
    echo "❌ GitHub did not answer for ${repository} ${tag}: $(<"${errors}")" >&2
    exit 1
  fi
  if ((SECONDS - started >= wait_seconds)); then
    echo "❌ release ${tag} is still not public after ${wait_seconds} s: ${reason}" >&2
    exit 1
  fi
  echo "waiting for release ${tag}: ${reason}"
  sleep "${poll_seconds}"
done

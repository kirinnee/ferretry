#!/usr/bin/env bash
set -euo pipefail

# WAIT UNTIL A RELEASE IS PUBLIC WITH ALL ITS FILES: `pwa-release-public.sh <tag>`. pwa-pages-v5.yaml's `wait-release` job runs it so that
# nobody meets an app whose release is not there. Read-only: it holds no secret (only the job's own read token) and changes nothing.
#
# Public means: the release exists, is not a draft and not a pre-release, has `checksums.txt` and `install.sh`, and every file `checksums.txt`
# names is also an asset (cd.yaml publishes them over some minutes). `checksums.txt.sig` is NOT waited for: it exists only when a release key
# is set (cd.yaml's `sign` job signs nothing without one, and v4.297.4 has no .sig), and the app does not read it.
#
# A release that does not exist YET (HTTP 404) or is still incomplete is waited for, every FY_RELEASE_POLL_SECONDS (default 60) up to
# FY_RELEASE_WAIT_SECONDS (default 3000, 50 minutes: more than cd.yaml takes). ONE bad answer from GitHub (a 5xx, a timeout) does not end the
# run: it is asked again. The run is red when GitHub has answered wrongly for FY_RELEASE_BAD_SECONDS (default 300, 5 minutes) in a row, or
# when the wait is over. Never a deploy on a guess.
#
# Environment: REPOSITORY, GH_TOKEN (for `gh`).

tag="${1:?usage: pwa-release-public.sh <tag>}"
repository="${REPOSITORY:?REPOSITORY is required}"
wait_seconds="${FY_RELEASE_WAIT_SECONDS:-3000}"
poll_seconds="${FY_RELEASE_POLL_SECONDS:-60}"
bad_seconds="${FY_RELEASE_BAD_SECONDS:-300}"
required=(checksums.txt install.sh)
errors="$(mktemp)"
trap 'rm -f "${errors}"' EXIT

started="${SECONDS}"
bad_since=""
while :; do
  reason=""
  bad=""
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
        if checksums="$(gh release download "${tag}" --repo "${repository}" --pattern checksums.txt --output - 2>"${errors}")"; then
          while read -r _ name; do
            [[ -n ${name} ]] || continue
            name="${name#\*}"
            [[ " ${assets[*]} " == *" ${name} "* ]] || reason="${reason}${reason:+, }${name} (named in checksums.txt) is not an asset yet"
          done <<<"${checksums}"
        else
          bad="could not read checksums.txt of ${tag}: $(<"${errors}")"
        fi
      fi
    fi
    if [[ -z ${reason} && -z ${bad} ]]; then
      echo "release ${tag} is public with all its files"
      exit 0
    fi
  elif grep -q 'HTTP 404' "${errors}"; then
    reason="the release does not exist yet"
  else
    bad="GitHub did not answer for ${repository} ${tag}: $(<"${errors}")"
  fi
  if [[ -n ${bad} ]]; then
    bad_since="${bad_since:-${SECONDS}}"
    if ((SECONDS - bad_since >= bad_seconds)); then
      echo "❌ ${bad} (wrong answers for ${bad_seconds} s in a row)" >&2
      exit 1
    fi
    reason="${bad} (asking again)"
  else
    bad_since=""
  fi
  if ((SECONDS - started >= wait_seconds)); then
    echo "❌ release ${tag} is still not public after ${wait_seconds} s: ${reason}" >&2
    exit 1
  fi
  echo "waiting for release ${tag}: ${reason}"
  sleep "${poll_seconds}"
done

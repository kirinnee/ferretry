#!/usr/bin/env bash
set -euo pipefail

# WAIT UNTIL A RELEASE IS PUBLIC WITH ALL ITS FILES: `pwa-release-public.sh <tag>`. pwa-pages-v5.yaml's `wait-release` job runs it so that
# nobody meets an app whose release is not there. Read-only: it holds no secret (only the job's own read token) and changes nothing.
#
# Public means: the release exists, is not a draft and not a pre-release, and:
#   - an asset counts only when its state is "uploaded" and its size is above 0 (a file still being uploaded, or cut to nothing, is not there);
#   - `checksums.txt` and `install.sh` are assets;
#   - `checksums.txt` is WHOLE: every line is 64 hex digits and a file name (an empty or cut-off file is "not yet"), and it names at least the archive
#     of every platform (fy_darwin_arm64, fy_linux_amd64, fy_linux_arm64 .tar.gz: .goreleaser.yaml's archives) and a .deb AND a .rpm package for amd64 AND for arm64 (fy_<version>_linux_<arch>.deb|rpm);
#   - every file `checksums.txt` names is an asset, by the rule above.
# `checksums.txt.sig` is NOT waited for: it exists only when a release key is set (cd.yaml's `sign` job signs nothing without one, and
# v4.297.4 has no .sig), and the app does not read it.
#
# A release that does not exist YET (HTTP 404) or is still incomplete is waited for, every FY_RELEASE_POLL_SECONDS (default 60) up to
# FY_RELEASE_WAIT_SECONDS (default 3000, 50 minutes: more than cd.yaml takes). ONE bad answer from GitHub (a 5xx, a timeout, an answer that
# is not JSON) does not end the run: it is asked again. The run is red when GitHub has answered wrongly for FY_RELEASE_BAD_SECONDS
# (default 300, 5 minutes) in a row, or when the wait is over. Never a deploy on a guess.
#
# Environment: REPOSITORY, GH_TOKEN (for `gh`).

tag="${1:?usage: pwa-release-public.sh <tag>}"
repository="${REPOSITORY:?REPOSITORY is required}"
wait_seconds="${FY_RELEASE_WAIT_SECONDS:-3000}"
poll_seconds="${FY_RELEASE_POLL_SECONDS:-60}"
bad_seconds="${FY_RELEASE_BAD_SECONDS:-300}"
required=(checksums.txt install.sh)
# The archive of every platform .goreleaser.yaml builds (`fy_{{ .Os }}_{{ .Arch }}.tar.gz`; darwin amd64 is ignored there).
platform_archives=(fy_darwin_arm64.tar.gz fy_linux_amd64.tar.gz fy_linux_arm64.tar.gz)
errors="$(mktemp)"
trap 'rm -f "${errors}"' EXIT

started="${SECONDS}"
bad_since=""
while :; do
  reason=""
  bad=""
  if release="$(gh api "repos/${repository}/releases/tags/${tag}" 2>"${errors}")"; then
    if ! jq -e '(.draft | type == "boolean") and (.prerelease | type == "boolean") and (.assets | type == "array")' <<<"${release}" >/dev/null 2>&1; then
      bad="GitHub answered ${repository} ${tag} with something that is not a release"
    else
      draft="$(jq -r '.draft' <<<"${release}")"
      prerelease="$(jq -r '.prerelease' <<<"${release}")"
      # Only an asset that is fully uploaded and not empty counts.
      mapfile -t assets < <(jq -r '.assets[] | select(.state == "uploaded" and (.size | type == "number") and .size > 0) | .name' <<<"${release}")
      if [[ ${draft} != false || ${prerelease} != false ]]; then
        reason="the release is still a draft or a pre-release"
      else
        for name in "${required[@]}"; do
          [[ " ${assets[*]} " == *" ${name} "* ]] || reason="${reason}${reason:+, }${name} is not an uploaded, non-empty asset yet"
        done
        if [[ -z ${reason} ]]; then
          if checksums="$(gh release download "${tag}" --repo "${repository}" --pattern checksums.txt --output - 2>"${errors}")"; then
            if [[ -z ${checksums//[[:space:]]/} ]]; then
              reason="checksums.txt is empty"
            elif [[ -n "$(grep -Ev '^[0-9a-f]{64} [ *][^[:space:]]+$' <<<"${checksums}" | grep -v '^[[:space:]]*$' || true)" ]]; then
              reason="checksums.txt has a line that is not a checksum and a name (cut off?)"
            else
              names="$(awk 'NF == 2 { n = $2; sub(/^\*/, "", n); print n }' <<<"${checksums}")"
              for name in "${platform_archives[@]}"; do
                grep -qxF "${name}" <<<"${names}" || reason="${reason}${reason:+, }checksums.txt does not name ${name}"
              done
              for arch in amd64 arm64; do
                for kind in deb rpm; do
                  grep -Eq "^fy_.+_linux_${arch}\.${kind}$" <<<"${names}" || reason="${reason}${reason:+, }checksums.txt names no ${arch} .${kind} package"
                done
              done
              if [[ -z ${reason} ]]; then
                while IFS= read -r name; do
                  [[ " ${assets[*]} " == *" ${name} "* ]] || reason="${reason}${reason:+, }${name} (named in checksums.txt) is not an uploaded, non-empty asset yet"
                done <<<"${names}"
              fi
            fi
          else
            bad="could not read checksums.txt of ${tag}: $(<"${errors}")"
          fi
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

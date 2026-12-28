#!/usr/bin/env bash
# Proves that the app a hosted ADDRESS serves is the signed release, byte for byte (docs/pwa-release-signing.md).
#
#   scripts/ci/check-served-app.sh <origin> [--key <public-key.pem>] [--commit <sha>]
#
# WHY. The app checks every file it loads against the signed list's SHA-256, so a file that arrives with one changed byte
# makes the app refuse its update. At a name that sits behind a Cloudflare zone (a bought domain beside the pages.dev name)
# the zone may rewrite what it serves: Email Address Obfuscation is ON by default, and analytics or script "helpers" can add
# code. pages.dev has none of that. This script is how that is noticed: after a deploy, for each accepted address, and every
# night, because a helper can be switched on later.
#
# WHAT IT DOES. (1) reads release-manifest.json and release-manifest.sig from <origin>; (2) proves the signature with the
# committed key (scripts/ci/verify-pwa-release.sh); (3) fetches EVERY listed file as a browser gets it (the decoded body, after
# redirects) and compares its SHA-256 with the signed list. A wrong byte names the file.
#
# --commit <sha>: the signed list must name EXACTLY this commit (the one that was just deployed), else it fails: an edge that still serves a
# complete older release is a good signature on the wrong release. A caller that has no commit to name (the nightly run) passes none.
# The list of files is read into a file first, jq's exit status is checked, the count (taken from the signed list itself) must be above
# zero, and exactly as many files must have been compared as the signed list names, so a failure to list can never end as a success with fewer files.
#
# It holds no secret and needs none: curl, openssl, jq and coreutils only. <origin> is https (http only on a loopback address,
# for the test's own small server).
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
origin=""
key=""
commit=""
while [[ $# -gt 0 ]]; do
  case "$1" in
  --key) key="${2:?--key needs a file}" && shift 2 ;;
  --commit) commit="${2:?--commit needs a commit sha}" && shift 2 ;;
  -*) echo "usage: check-served-app.sh <origin> [--key <public-key.pem>] [--commit <sha>]" >&2 && exit 2 ;;
  *) origin="$1" && shift ;;
  esac
done

fail() {
  echo "❌ $*" >&2
  exit 1
}

[[ -n ${origin} ]] || fail "usage: check-served-app.sh <origin> [--key <public-key.pem>] [--commit <sha>]"
[[ -z ${commit} || ${commit} =~ ^[0-9a-f]{40}$ ]] || fail "--commit must be a full 40-character commit sha, not '${commit}'"
[[ ${origin} =~ ^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$ || ${origin} =~ ^http://(127\.0\.0\.1|localhost):[0-9]{1,5}$ ]] ||
  fail "the origin must be a plain https origin (no path, query or credentials), not '${origin}'"
[[ -n ${key} ]] || key="$("${script_dir}/hosted-app-origin.sh" --key-file)"

work_dir="$(mktemp -d)"
trap 'rm -rf "${work_dir}"' EXIT

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# --compressed: the body a browser's page gets, with the content-encoding undone. -L: Pages answers some paths with a redirect.
fetch() { # path, output
  curl -fsSL --compressed --max-time 60 --retry 2 -H 'Cache-Control: no-cache' -o "$2" "${origin}/$1" ||
    fail "${origin}/$1 could not be fetched"
}

mkdir -p "${work_dir}/signed"
fetch release-manifest.json "${work_dir}/signed/release-manifest.json"
fetch release-manifest.sig "${work_dir}/signed/release-manifest.sig"
"${script_dir}/verify-pwa-release.sh" "${work_dir}/signed" "${key}" >/dev/null ||
  fail "the signed list at ${origin} is not signed by the key in ${key}"
jq -e '.files | type == "object" and length > 0' "${work_dir}/signed/release-manifest.json" >/dev/null 2>&1 ||
  fail "the signed list at ${origin} names no files"

if [[ -n ${commit} ]]; then
  signed_commit="$(jq -r '.commit // empty' "${work_dir}/signed/release-manifest.json")" || fail "the signed list at ${origin} could not be read"
  [[ ${signed_commit} == "${commit}" ]] ||
    fail "${origin} serves a signed release for commit '${signed_commit}', not the deployed commit ${commit} (an edge may still hold the older release)"
fi

# The list of files goes into a file FIRST: a failure of jq inside a process substitution is ignored, and the loop would run on nothing.
jq -r '.files | to_entries[] | "\(.key)\t\(.value)"' "${work_dir}/signed/release-manifest.json" >"${work_dir}/listed.tsv" ||
  fail "the signed list at ${origin} could not be turned into a list of files"
# What the list SHOULD hold comes from the signed list itself, never from the file just written from it.
listed="$(jq '.files | length' "${work_dir}/signed/release-manifest.json")" || fail "the signed list at ${origin} could not be counted"
[[ ${listed} =~ ^[0-9]+$ && ${listed} -gt 0 ]] || fail "the signed list at ${origin} names no files"

count=0
status=0
while IFS=$'\t' read -r path hash; do
  # A listed path is a plain relative path (check-pwa-release.sh), so it cannot leave the work directory.
  mkdir -p "${work_dir}/files/$(dirname "${path}")"
  fetch "${path}" "${work_dir}/files/${path}"
  served="$(openssl dgst -sha256 -binary "${work_dir}/files/${path}" | b64url)"
  if [[ ${served} != "${hash}" ]]; then
    echo "❌ ${origin}/${path} is not the signed file: it differs from the signed list (SHA-256 ${served}, signed ${hash})." >&2
    echo "   A Cloudflare helper in front of this address may have changed it: Email Address Obfuscation, analytics, or a script helper (Rocket Loader, Auto Minify). Switch them off for this name." >&2
    status=1
  fi
  count=$((count + 1))
done <"${work_dir}/listed.tsv"

[[ ${status} -eq 0 ]] || exit 1
[[ ${count} -eq ${listed} && ${count} -gt 0 ]] || fail "compared ${count} files but the signed list names ${listed}"
echo "✅ ${origin} serves the signed release: ${count} files, every byte as signed"

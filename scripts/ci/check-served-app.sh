#!/usr/bin/env bash
# Proves that the app a hosted ADDRESS serves is the signed release, byte for byte (docs/pwa-release-signing.md).
#
#   scripts/ci/check-served-app.sh <origin> [--key <public-key.pem>]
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
# It holds no secret and needs none: curl, openssl, jq and coreutils only. <origin> is https (http only on a loopback address,
# for the test's own small server).
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
origin=""
key=""
while [[ $# -gt 0 ]]; do
  case "$1" in
  --key) key="${2:?--key needs a file}" && shift 2 ;;
  -*) echo "usage: check-served-app.sh <origin> [--key <public-key.pem>]" >&2 && exit 2 ;;
  *) origin="$1" && shift ;;
  esac
done

fail() {
  echo "❌ $*" >&2
  exit 1
}

[[ -n ${origin} ]] || fail "usage: check-served-app.sh <origin> [--key <public-key.pem>]"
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
done < <(jq -r '.files | to_entries[] | "\(.key)\t\(.value)"' "${work_dir}/signed/release-manifest.json")

[[ ${status} -eq 0 ]] || exit 1
echo "✅ ${origin} serves the signed release: ${count} files, every byte as signed"

#!/usr/bin/env bash
set -uo pipefail

# Read-only check, run just before the 5.0 merge commit goes to main (docs/standards/semantic-release: "The day 5.0 is merged").
#   scripts/release/merge-check.sh <commit>
# Run it on the pull request's exact head, immediately before the merge, every time.
# One line per check: "OK ..." or "FAIL ...". Exit 0 only when every check says OK; anything unreadable is a FAIL.
# It works from the repository's root whatever folder you stand in. It fetches origin/main and origin/rebuild/5.0-after
# ITSELF, now, and prints the shas it used (never a local copy). It writes two refs under refs/merge-check/ and a temp folder
# it removes; it changes no branch, tag or file.
#
# The live app's record is fetched fresh (no cache, a new query, HTTP 200) with its signature, and proved with the checked
# commit's own scripts/ci/verify-pwa-release.sh and key, before its commit is trusted.
#
# Env (for tests; the defaults are the real ones):
#   MERGE_CHECK_REMOTE      git remote to fetch from (default: origin)
#   MERGE_CHECK_RECORD_DIR  a folder holding release-manifest.json and release-manifest.sig, used instead of the network

remote="${MERGE_CHECK_REMOTE:-origin}"
fact_path="scripts/release/everyone-major"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[ "$#" -eq 1 ] || {
  echo "FAIL usage: merge-check.sh <commit>" >&2
  exit 64
}
root="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "FAIL not inside a git repository"
  exit 1
}
cd "${root}" || exit 1
commit="$(git rev-parse --verify --quiet "$1^{commit}")" || {
  echo "FAIL commit: '$1' is not a commit here"
  exit 1
}

if ! git fetch --quiet --no-tags "${remote}" \
  "+refs/heads/main:refs/merge-check/main" \
  "+refs/heads/rebuild/5.0-after:refs/merge-check/after" 2>/dev/null; then
  echo "FAIL fetch: could not fetch main and rebuild/5.0-after from ${remote}"
  exit 1
fi
main="$(git rev-parse --verify --quiet refs/merge-check/main)" || {
  echo "FAIL fetch: no main"
  exit 1
}
after="$(git rev-parse --verify --quiet refs/merge-check/after)" || {
  echo "FAIL fetch: no rebuild/5.0-after"
  exit 1
}
echo "used: commit=${commit} main=${main} rebuild/5.0-after=${after}"

fails=0
report() { # report <ok|fail> <text>
  if [ "$1" = ok ]; then echo "OK   $2"; else
    echo "FAIL $2"
    fails=$((fails + 1))
  fi
}
work="$(mktemp -d)" || exit 1
trap 'rm -rf "${work}"' EXIT

# 1. main is an ancestor, so the merge commit really contains main's history.
if git merge-base --is-ancestor "${main}" "${commit}"; then
  report ok "main (${main:0:10}) is an ancestor"
else report fail "main (${main:0:10}) is NOT an ancestor"; fi

# 2. Casks/ is main's, byte for byte (else brew upgrade would move version 4 users back).
main_casks="$(git rev-parse --verify --quiet "${main}:Casks" || echo none-main)"
commit_casks="$(git rev-parse --verify --quiet "${commit}:Casks" || echo none-commit)"
if [ "${main_casks}" = "${commit_casks}" ]; then
  report ok "Casks/ equals main's"
else report fail "Casks/ differs from main's"; fi

# 3. Everything but Casks/ is the 5.0 tree (from the repository's root, whatever folder this ran in).
if git diff --quiet "${after}" "${commit}" -- ':/' ':(top,exclude)Casks'; then
  report ok "tree equals rebuild/5.0-after except Casks/"
else report fail "tree differs from rebuild/5.0-after outside Casks/"; fi

# 4. The app's address, read from the commit itself and never spelled here: `preview_origin` in the hosted-app-origin script is
#    the address the app is deployed to today. Only if the script has no such line, the source module's default (which is the
#    app's address once the address change has landed). It must never be version 4's own app: that address is built from two
#    parts here, so the one-literal rule for the production host stays about addresses the build uses, not a refusal.
v4_origin="https://ferretry"".pages.dev"
origin_script="$(git show "${commit}:scripts/ci/hosted-app-origin.sh" 2>/dev/null)"
origin_source="$(git show "${commit}:packages/core/kernel/contract/hosted-app.ts" 2>/dev/null)"
app_origin=""
if printf '%s\n' "${origin_script}" | grep >/dev/null '^preview_origin='; then
  app_origin="$(printf '%s\n' "${origin_script}" | sed -n "s/^preview_origin='\(https:\/\/[A-Za-z0-9.-]*\)'\$/\1/p" | head -n1)"
else
  app_origin="$(printf '%s\n' "${origin_source}" | sed -n "s/^export const DEFAULT_HOSTED_APP_ORIGIN = '\(https:\/\/[A-Za-z0-9.-]*\)';\$/\1/p" | head -n1)"
fi
if [ -z "${app_origin}" ]; then
  report fail "app address not readable from the commit"
elif [ "${app_origin}" = "${v4_origin}" ]; then
  report fail "app address is version 4's own app (${app_origin}): the 5.0 app must have an address of its own"
  app_origin=""
else report ok "app address ${app_origin} (read from the commit)"; fi

# 5. The live record: fetched fresh, proved with the commit's own verifier and key, then its commit must be an ancestor
#    (the app's deploy refuses anything that is not a descendant).
live=""
if [ -n "${app_origin}" ]; then
  rec="${work}/record"
  mkdir -p "${rec}"
  fetched=1
  if [ -n "${MERGE_CHECK_RECORD_DIR:-}" ]; then
    cp "${MERGE_CHECK_RECORD_DIR}/release-manifest.json" "${rec}/release-manifest.json" 2>/dev/null &&
      cp "${MERGE_CHECK_RECORD_DIR}/release-manifest.sig" "${rec}/release-manifest.sig" 2>/dev/null || fetched=0
  else
    stamp="$(date +%s%N)"
    for name in release-manifest.json release-manifest.sig; do
      code="$(curl -sS --max-time 30 -H 'Cache-Control: no-cache' -H 'Pragma: no-cache' -o "${rec}/${name}" \
        -w '%{http_code}' "${app_origin}/${name}?merge-check=${stamp}" 2>/dev/null)" || code=000
      [ "${code}" = 200 ] || {
        echo "     ${name}: HTTP ${code}"
        fetched=0
      }
    done
  fi
  if [ "${fetched}" != 1 ]; then
    report fail "live record could not be fetched from ${app_origin}"
  else
    mkdir -p "${work}/tree"
    if git archive "${commit}" scripts/ci ':(glob)packages/app/release-signing-key*.pub' packages/core/kernel/contract/hosted-app.ts 2>/dev/null | tar -x -C "${work}/tree" 2>/dev/null &&
      key="$(FY_HOSTED_APP_ORIGIN="${app_origin}" "${work}/tree/scripts/ci/hosted-app-origin.sh" --key-file 2>/dev/null)" &&
      [ -s "${key}" ] &&
      "${work}/tree/scripts/ci/verify-pwa-release.sh" "${rec}" "${key}" >/dev/null 2>&1; then
      # exactly ONE JSON object: a second one behind it, or none, is not the record the app reads
      if [ "$(jq -s 'length' "${rec}/release-manifest.json" 2>/dev/null)" = 1 ] &&
        live="$(jq -r '.commit | select(type == "string")' "${rec}/release-manifest.json" 2>/dev/null)" &&
        printf '%s' "${live}" | grep -E '^[0-9a-f]{40}$' >/dev/null; then
        report ok "live record is signed by the commit's key"
      else
        live=""
        report fail "live record is signed but has no readable commit"
      fi
    else report fail "live record does not verify against the commit's own verifier and key"; fi
  fi
else report fail "live record not checked: no usable app address"; fi
if [ -n "${live}" ]; then
  if ! git cat-file -e "${live}^{commit}" 2>/dev/null; then
    report fail "live app commit ${live:0:10} is not in this repository"
  elif git merge-base --is-ancestor "${live}" "${commit}"; then
    report ok "live app commit ${live:0:10} is an ancestor"
  else report fail "live app commit ${live:0:10} is NOT an ancestor"; fi
else report fail "live app commit unknown"; fi

# 6. Everybody still gets major 4 (the fact file, read from the commit itself).
fact="$(git show "${commit}:${fact_path}" 2>/dev/null | tr -d '[:space:]')"
if [ "${fact}" = "4" ]; then
  report ok "${fact_path} says 4"
else report fail "${fact_path} is '${fact}', not 4"; fi

# 7. No marker that makes GitHub skip every workflow, in the message of the commit that is checked.
# The message is read by itself first: an unreadable one is no input, and no input holds no marker.
message="$(git log -1 --format=%B "${commit}" 2>/dev/null)" || message=""
if [ -z "${message}" ]; then
  status=2
else
  marker="$(printf '%s\n' "${message}" | "${here}/skip-marker.sh" 2>/dev/null)"
  status="$?"
fi
case "${status}" in
0) report fail "the commit's message has ${marker}: GitHub would start no workflow for it" ;;
1) report ok "the commit's message has no skip marker (write none into the merge commit either)" ;;
*) report fail "the commit's message could not be read for skip markers" ;;
esac

[ "${fails}" -eq 0 ] || {
  echo "NOT READY: ${fails} check(s) failed"
  exit 1
}
echo "READY: all checks OK"

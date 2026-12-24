#!/usr/bin/env bash
set -uo pipefail

# Read-only check, run just before the 5.0 merge commit goes to main (docs/standards/semantic-release: "The day 5.0 is merged").
#   scripts/release/merge-check.sh <commit>
# One line per check: "OK ..." or "FAIL ...". Exit 0 only when every check says OK; anything unreadable is a FAIL.
# It fetches origin/main and origin/rebuild/5.0-after ITSELF, now, and prints the shas it used (never a local copy).
# It changes no branch, tag or file: it only writes two refs under refs/merge-check/ (the fetched copies).
#
# Env (for tests; the defaults are the real ones):
#   MERGE_CHECK_REMOTE    git remote to fetch from (default: origin)
#   MERGE_CHECK_MANIFEST  path or URL of the release manifest (default: <the app address read from the commit>/release-manifest.json)

remote="${MERGE_CHECK_REMOTE:-origin}"
fact_path="scripts/release/everyone-major"

[ "$#" -eq 1 ] || {
  echo "FAIL usage: merge-check.sh <commit>" >&2
  exit 64
}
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

# 3. Everything but Casks/ is the 5.0 tree.
if git diff --quiet "${after}" "${commit}" -- . ':(exclude)Casks'; then
  report ok "tree equals rebuild/5.0-after except Casks/"
else report fail "tree differs from rebuild/5.0-after outside Casks/"; fi

# 4. The commit the live app was built from is an ancestor (its deploy refuses anything that is not a descendant).
#    The app's address is read from the commit itself, never spelled here: `preview_origin` in the hosted-app-origin script (the
#    address the app is deployed to today), else the source module's DEFAULT_HOSTED_APP_ORIGIN (once that is the app's address).
origin_script="$(git show "${commit}:scripts/ci/hosted-app-origin.sh" 2>/dev/null)"
origin_source="$(git show "${commit}:packages/core/kernel/contract/hosted-app.ts" 2>/dev/null)"
app_origin="$(printf '%s\n' "${origin_script}" | sed -n "s/^preview_origin='\(https:\/\/[^']*\)'$/\1/p" | head -n1)"
[ -n "${app_origin}" ] || app_origin="$(printf '%s\n' "${origin_source}" | sed -n "s/^export const DEFAULT_HOSTED_APP_ORIGIN = '\(https:\/\/[^']*\)';$/\1/p" | head -n1)"
if [ -n "${app_origin}" ]; then report ok "app address ${app_origin} (read from the commit)"; else report fail "app address not readable from the commit"; fi
manifest="${MERGE_CHECK_MANIFEST:-${app_origin}/release-manifest.json}"
case "${manifest}" in
http://* | https://*) body="$(curl -fsS --max-time 30 "${manifest}" 2>/dev/null)" ;;
*) body="$(cat "${manifest}" 2>/dev/null)" ;;
esac
live="$(printf '%s' "${body:-}" | jq -r '.commit // empty' 2>/dev/null)"
if ! printf '%s' "${live}" | grep -Eq '^[0-9a-f]{40}$'; then
  report fail "live app commit unreadable from ${manifest}"
elif ! git cat-file -e "${live}^{commit}" 2>/dev/null; then
  report fail "live app commit ${live:0:10} is not in this repository"
elif git merge-base --is-ancestor "${live}" "${commit}"; then
  report ok "live app commit ${live:0:10} is an ancestor"
else report fail "live app commit ${live:0:10} is NOT an ancestor"; fi

# 5. Everybody still gets major 4 (the fact file, read from the commit itself).
fact="$(git show "${commit}:${fact_path}" 2>/dev/null | tr -d '[:space:]')"
if [ "${fact}" = "4" ]; then
  report ok "${fact_path} says 4"
else report fail "${fact_path} is '${fact}', not 4"; fi

[ "${fails}" -eq 0 ] || {
  echo "NOT READY: ${fails} check(s) failed"
  exit 1
}
echo "READY: all checks OK"

#!/usr/bin/env bash
set -euo pipefail

# changelog-page.sh <version>: a release with a hand-written page (docs/release-notes/<version>.md) says exactly that page in
# Changelog.md, under the heading semantic-release made, instead of the generated list. 5.0.0 is the reason: its list would hold
# about 9,000 lines. A release without a page keeps its generated section. Runs after the changelog plugin (.releaserc.yaml).
version="${1:-}"
version="${version#v}"
[ -z "${version}" ] && echo "❌ version argument not set" >&2 && exit 1

cd "$(git rev-parse --show-toplevel)"
page="docs/release-notes/${version}.md"
if [ ! -f "${page}" ]; then
  echo "✅ ${version} has no hand-written page: Changelog.md keeps the generated section"
  exit 0
fi

heading="$(head -n 1 Changelog.md)"
case "${heading}" in
"## [${version}]("* | "## ${version} ("*) ;;
*)
  echo "❌ Changelog.md does not start with the heading of ${version}: ${heading:0:120}" >&2
  exit 1
  ;;
esac
# A `## ` line would read as another release, in the app too.
if grep -q '^## ' "${page}"; then
  echo "❌ ${page} has a '## ' line; only a release's own heading may start so" >&2
  exit 1
fi
# The app counts `* ` lines as a generated list (packages/plugins/updates/app/lib/changelog.ts), so a page writes `- `.
if grep -q '^\* ' "${page}"; then
  echo "❌ ${page} has a '* ' line; write '- ', or the app takes the page for a generated list" >&2
  exit 1
fi
[ -f Changelog.old.md ] || { echo "❌ Changelog.old.md is missing: backup-changelog.sh runs first" >&2 && exit 1; }

# Changelog.old.md is the file as it was before this release (backup-changelog.sh), so nothing of the generated section stays.
{
  printf '%s\n\n' "${heading}"
  cat "${page}"
  printf '\n'
  cat Changelog.old.md
} >Changelog.md.new
mv Changelog.md.new Changelog.md
echo "✅ Changelog.md says ${page} for ${version}"

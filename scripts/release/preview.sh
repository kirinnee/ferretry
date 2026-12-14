#!/usr/bin/env bash
set -euo pipefail

# The ROLLING 5.0 PREVIEW: one GitHub pre-release with the fixed, non-semver tag `v5-preview`, replaced on every green
# build of `rebuild/5.0-after` (.github/workflows/rolling-preview.yaml calls this; int-after.yaml starts it). The
# installer reads the same tag: `CHANNEL=preview` in scripts/release/install.sh.
#
#   preview.sh assemble <dist-dir> <sha> <version> <run-url> <out-dir>
#       Turns GoReleaser's snapshot (the three `fy_<os>_<arch>.tar.gz` archives) into the release's file set in <out-dir>:
#       the archives, `install.sh`, `preview.txt` (the commit, the version, the run) and `checksums.txt` over the archives AND
#       `preview.txt`, so the installer can prove the commit it prints. It builds nothing and talks to nobody.
#
#   preview.sh publish <out-dir> <sha>
#       Moves the tag to <sha> and replaces the release's files with <out-dir>'s. Needs `gh` and GH_TOKEN with
#       `contents: write` (GITHUB_REPOSITORY names the repository). Never touches a `v*.*.*` tag, never marks the release
#       latest, never touches Casks/, Gemfury or apt. It refuses to move the tag BACKWARDS: an older commit that finishes
#       after a newer one is skipped, not published.
#
# The tag is written once, here; install.sh spells it too and scripts/release/tests/preview.test.ts holds the two together.

PREVIEW_TAG='v5-preview'
ARCHIVES=(fy_linux_amd64.tar.gz fy_linux_arm64.tar.gz fy_darwin_arm64.tar.gz)

fail() {
  echo "❌ $*" >&2
  exit 1
}

require_sha() {
  [[ $1 =~ ^[0-9a-f]{40}$ ]] || fail "'$1' is not a full commit SHA"
}

assemble() {
  [[ $# -eq 5 ]] || fail "usage: preview.sh assemble <dist-dir> <sha> <version> <run-url> <out-dir>"
  local dist="$1" sha="$2" version="$3" run_url="$4" out="$5" archive
  require_sha "${sha}"
  [[ ${version} =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || fail "'${version}' is not a release number (X.Y.Z)"
  [[ ${run_url} =~ ^https://[^[:space:]]+$ ]] || fail "'${run_url}' is not an https URL"
  mkdir -p "${out}"
  for archive in "${ARCHIVES[@]}"; do
    [[ -f ${dist}/${archive} ]] || fail "${dist}/${archive} is missing: the preview ships exactly ${ARCHIVES[*]}"
    cp "${dist}/${archive}" "${out}/${archive}"
  done
  cp scripts/release/install.sh "${out}/install.sh"
  {
    printf 'commit=%s\n' "${sha}"
    printf 'version=%s\n' "${version}"
    printf 'built=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'run=%s\n' "${run_url}"
  } >"${out}/preview.txt"
  (
    cd "${out}"
    sha256sum "${ARCHIVES[@]}" preview.txt >checksums.txt
  )
  echo "✅ assembled the preview for ${sha} (${version}) in ${out}"
}

# One line per fact a reader of the release page needs.
notes() {
  local sha="$1" version="$2" run_url="$3"
  cat <<EOF
**Rolling test build of Ferretry 5.0 — not a release.** Commit \`${sha}\` (\`${version}\`), built by ${run_url}.

This page is replaced on every green build of \`rebuild/5.0-after\`; the tag \`${PREVIEW_TAG}\` moves with it. It is a GitHub pre-release and is never "latest", so no Ferretry 4 machine, installer, package manager or updater is offered it.

**Unsigned.** It carries SHA-256 checksums only, no release signature, so it does not update itself. Install or update it with:

\`\`\`bash
curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/${PREVIEW_TAG}/install.sh | CHANNEL=preview sh
\`\`\`
EOF
}

publish() {
  [[ $# -eq 2 ]] || fail "usage: preview.sh publish <out-dir> <sha>"
  local out="$1" sha="$2" repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}" current version run_url file name
  require_sha "${sha}"
  [[ ${PREVIEW_TAG} == v5-preview ]] || fail "this script moves only the tag v5-preview"
  grep -qx "commit=${sha}" "${out}/preview.txt" || fail "${out}/preview.txt does not name ${sha}"
  version="$(awk -F= '$1 == "version" { print $2 }' "${out}/preview.txt")"
  run_url="$(awk -F= '$1 == "run" { sub(/^run=/, ""); print }' "${out}/preview.txt")"

  # NEVER BACKWARDS. Two runs can end out of order; only a commit that descends from what the tag holds may move it.
  if current="$(gh api "repos/${repo}/git/ref/tags/${PREVIEW_TAG}" --jq .object.sha 2>/dev/null)" && [[ -n ${current} ]]; then
    if [[ ${current} != "${sha}" ]] && git cat-file -e "${current}^{commit}" 2>/dev/null &&
      ! git merge-base --is-ancestor "${current}" "${sha}"; then
      echo "::notice::${PREVIEW_TAG} already holds ${current}, which ${sha} does not descend from; a newer build is published, so this one is skipped"
      return 0
    fi
  fi

  local notes_file
  notes_file="$(mktemp)"
  notes "${sha}" "${version}" "${run_url}" >"${notes_file}"
  if ! gh release view "${PREVIEW_TAG}" --repo "${repo}" >/dev/null 2>&1; then
    gh release create "${PREVIEW_TAG}" --repo "${repo}" --target "${sha}" --prerelease --latest=false \
      --title "5.0 preview (rolling)" --notes-file "${notes_file}"
  fi

  # Every file but checksums.txt first, checksums.txt LAST: a reader that races the replacement sees an archive that does
  # not match its checksum and stops (the installer refuses), never a checksum that vouches for the wrong bytes.
  for file in "${out}"/*; do
    name="$(basename "${file}")"
    [[ ${name} == checksums.txt ]] && continue
    gh release upload "${PREVIEW_TAG}" "${file}" --repo "${repo}" --clobber
  done
  gh release upload "${PREVIEW_TAG}" "${out}/checksums.txt" --repo "${repo}" --clobber

  # Old assets are replaced, never piled up: delete whatever the new set does not name.
  while IFS= read -r name; do
    [[ -z ${name} || -e ${out}/${name} ]] && continue
    gh release delete-asset "${PREVIEW_TAG}" "${name}" --repo "${repo}" --yes
  done < <(gh release view "${PREVIEW_TAG}" --repo "${repo}" --json assets --jq '.assets[].name')

  # Move the one non-semver tag (force on THIS tag only), then make the page say what it holds.
  if [[ -n ${current:-} ]]; then
    gh api -X PATCH "repos/${repo}/git/refs/tags/${PREVIEW_TAG}" -f "sha=${sha}" -F force=true >/dev/null
  else
    gh api -X POST "repos/${repo}/git/refs" -f "ref=refs/tags/${PREVIEW_TAG}" -f "sha=${sha}" >/dev/null
  fi
  gh release edit "${PREVIEW_TAG}" --repo "${repo}" --prerelease --latest=false --notes-file "${notes_file}" \
    --title "5.0 preview (rolling)"
  rm -f "${notes_file}"

  # PROVE IT: a pre-release, on this commit, and GitHub's "latest" (what every v4 updater reads) is not it.
  [[ "$(gh release view "${PREVIEW_TAG}" --repo "${repo}" --json isPrerelease --jq .isPrerelease)" == true ]] ||
    fail "${PREVIEW_TAG} is not marked as a pre-release; run: gh release edit ${PREVIEW_TAG} --prerelease"
  [[ "$(gh api "repos/${repo}/git/ref/tags/${PREVIEW_TAG}" --jq .object.sha)" == "${sha}" ]] ||
    fail "${PREVIEW_TAG} does not point at ${sha}"
  latest="$(gh api "repos/${repo}/releases/latest" --jq .tag_name 2>/dev/null || true)"
  [[ ${latest} != "${PREVIEW_TAG}" ]] || fail "GitHub names ${PREVIEW_TAG} as the latest release; v4 machines would be offered it"
  echo "✅ ${PREVIEW_TAG} now holds ${sha} (${version}); GitHub's latest release is still '${latest}'"
}

case "${1:-}" in
assemble)
  shift
  assemble "$@"
  ;;
publish)
  shift
  publish "$@"
  ;;
*) fail "usage: preview.sh assemble|publish ..." ;;
esac

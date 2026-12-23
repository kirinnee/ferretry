#!/usr/bin/env bash
set -euo pipefail

# The ROLLING 5.0 PREVIEW: one GitHub pre-release with the fixed, non-semver tag `v5-preview`. Every green run of
# `rebuild/5.0-after` BUILDS its files (rolling-preview.yaml); they become public only when the APP OF THE SAME CODE is live
# (pwa-pages-v5.yaml, `publish-build`), so a new machine never meets an app that does not fit it. The installer reads the same tag: `CHANNEL=preview` in scripts/release/install.sh.
#
#   preview.sh assemble <dist-dir> <sha> <version> <run-url> <out-dir>
#       Turns GoReleaser's snapshot (the three `fy_<os>_<arch>.tar.gz` archives) into the release's file set in <out-dir>:
#       the archives, `install.sh`, `preview.txt` (the commit, the version, the run) and `checksums.txt` over the archives AND
#       `preview.txt`, so the installer can prove the commit it prints. It builds nothing and talks to nobody.
#
#   preview.sh find <app-commit>
#       Which build goes with an app: prints `sha=`, `run=` and `artifact=` (for GITHUB_OUTPUT) of the build made from the code of
#       <app-commit>, or fails. The app's commit is the kit's own merge, so the build's commit is that commit or its first parent:
#       the one with the SAME TREE that is on rebuild/5.0-after. The artifact counts only from int-after.yaml's own run, on that
#       branch, of that commit, of THIS repository, whose build job was green (it starts only after int, verdict and guard): an
#       artifact of the same name from a pull request, a fork or another workflow is never taken. A run still going is waited for
#       (PREVIEW_WAIT_SECONDS). It writes nothing. Needs `actions: read`.
#
#   preview.sh publish <out-dir> <sha>
#       Replaces the release's files with <out-dir>'s. Needs `gh` and GH_TOKEN with `contents: write` (GITHUB_REPOSITORY
#       names the repository). The TAG IS NEVER MOVED: it is created once, with the release, at a commit already on the default
#       branch (a tag at a commit that changes workflow files would need the `workflows` permission, which a job token lacks);
#       the commit a build was made from lives in `preview.txt` and the release body. Never touches a `v*.*.*` tag, never
#       marks the release latest, never touches Casks/, Gemfury or apt. NEVER BACKWARDS: from GitHub's own answers it requires
#       <sha> to be on rebuild/5.0-after now and to descend from the ACCEPTED commit, the `accepted-commit: <sha>` line in the
#       release BODY (set at creation, advanced after the final check and BEFORE any asset is replaced; preview.txt is a
#       clobbered asset, so freshness never reads it). ANY failed read, or a release without that line, stops BEFORE any
#       write; a confirmed 404 on the first publish is the only "nothing accepted"; an older commit is skipped, not published.
#
# The tag is written once, here; install.sh spells it too and scripts/release/tests/preview.test.ts holds the two together.

PREVIEW_TAG='v5-preview'
BASE_BRANCH='rebuild/5.0-after'
ACCEPTED_FIELD='accepted-commit'
BUILD_WORKFLOW='int-after.yaml'
BUILD_JOB='Rolling preview / Build the preview'
BUILD_ARTIFACT='rolling-preview'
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
  cat <<EOT
**Rolling test build of Ferretry 5.0 — not a release.** Commit \`${sha}\` (\`${version}\`), built by ${run_url}.

This page's files are replaced when the app of a newer green build of \`rebuild/5.0-after\` goes live; \`preview.txt\` names the commit they were built from. The tag \`${PREVIEW_TAG}\` is created once and never moved, so it does NOT name that commit. It is a GitHub pre-release and is never "latest", so no Ferretry 4 machine, installer, package manager or updater is offered it.

**Unsigned.** It carries SHA-256 checksums only, no release signature, so it does not update itself. Install or update it with:

\`\`\`bash
curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/${PREVIEW_TAG}/install.sh | CHANNEL=preview sh
\`\`\`

${ACCEPTED_FIELD}: ${sha}
EOT
}

# Reads that must tell "GitHub says it is not there" (a 404) from "I could not find out": the first is an answer, the second stops
# the publish before any write. Prints the body on success; on a 404 prints nothing and returns 3; any other failure is fatal.
read_or_404() {
  local err out
  err="$(mktemp)"
  if out="$("$@" 2>"${err}")"; then
    rm -f "${err}"
    printf '%s' "${out}"
    return 0
  fi
  if grep -q 'HTTP 404' "${err}"; then
    rm -f "${err}"
    return 3
  fi
  echo "❌ could not read from GitHub ($*): $(cat "${err}")" >&2
  rm -f "${err}"
  exit 1
}

# Whether <sha> is on rebuild/5.0-after as it stands now, from GitHub's answer. A failed read is fatal, never "no".
on_base_branch() {
  local status
  status="$(gh api "repos/$1/compare/$2...${BASE_BRANCH}" --jq .status)" ||
    fail "could not compare $2 with ${BASE_BRANCH}"
  [[ ${status} == ahead || ${status} == identical ]]
}

# The commit of rebuild/5.0-after whose code <app> is: itself, or the first parent of the kit's merge when the merge changed nothing.
base_commit_of() {
  local repo="$1" app="$2" tree candidate
  tree="$(git rev-parse --verify --quiet "${app}^{tree}")" || fail "${app} is not in this checkout"
  for candidate in "${app}" "$(git rev-parse --verify --quiet "${app}^1" || true)"; do
    [[ -n ${candidate} && "$(git rev-parse "${candidate}^{tree}")" == "${tree}" ]] || continue
    if on_base_branch "${repo}" "${candidate}"; then
      echo "${candidate}"
      return 0
    fi
  done
  fail "neither ${app} nor its first parent is a commit of ${BASE_BRANCH} with the same code; there is no build that goes with this app"
}

find_build() {
  [[ $# -eq 1 ]] || fail "usage: preview.sh find <app-commit>"
  local app="$1" repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}" sha runs id status built artifact going
  local wait="${PREVIEW_WAIT_SECONDS:-1800}" poll="${PREVIEW_POLL_SECONDS:-20}"
  require_sha "${app}"
  sha="$(base_commit_of "${repo}" "${app}")"
  SECONDS=0
  while :; do
    going=''
    # The runs of ONE workflow file, then every fact again per run: nothing here is taken from an artifact's name alone.
    runs="$(gh api "repos/${repo}/actions/workflows/${BUILD_WORKFLOW}/runs?branch=${BASE_BRANCH}&head_sha=${sha}&per_page=100" --jq \
      ".workflow_runs[] | select(.head_sha == \"${sha}\" and .head_branch == \"${BASE_BRANCH}\" and (.event == \"push\" or .event == \"workflow_dispatch\") and .head_repository.id == .repository.id) | \"\(.id) \(.status)\"")" ||
      fail "could not read the runs of ${sha}"
    while read -r id status; do
      [[ -n ${id} ]] || continue
      [[ ${status} == completed ]] || going="${id}"
      built="$(gh api --paginate "repos/${repo}/actions/runs/${id}/jobs?per_page=100" --jq ".jobs[] | select(.name == \"${BUILD_JOB}\") | .conclusion")" ||
        fail "could not read the jobs of run ${id}"
      [[ ${built} == success ]] || continue
      artifact="$(gh api "repos/${repo}/actions/runs/${id}/artifacts?name=${BUILD_ARTIFACT}" --jq '[.artifacts[] | select(.expired | not) | .id] | max // empty')" ||
        fail "could not read the artifacts of run ${id}"
      [[ ${artifact} =~ ^[0-9]+$ ]] || continue
      echo "✅ the build of ${sha} is artifact ${artifact} of run ${id}" >&2
      printf 'sha=%s\nrun=%s\nartifact=%s\n' "${sha}" "${id}" "${artifact}"
      return 0
    done <<<"${runs}"
    [[ -n ${going} ]] || fail "no green ${BUILD_WORKFLOW} run of ${sha} holds a build (and none is running); run it again: gh workflow run ${BUILD_WORKFLOW} --ref ${BASE_BRANCH}"
    ((SECONDS < wait)) || fail "the build of ${sha} is not ready after ${wait} s (run ${going} is still going)"
    echo "waiting for the build of ${sha} (run ${going})" >&2
    sleep "${poll}"
  done
}

# Decides, from GitHub's own answers and nothing cached, whether <sha> may replace what the release holds. Prints `proceed` or
# `skip`; every doubt (any failed read that is not a confirmed 404 on the first publish) is a fatal error BEFORE any write.
#   - <sha> must be on rebuild/5.0-after as it stands NOW (the branch contains it);
#   - the ACCEPTED commit (one `accepted-commit: <40-hex>` line in the release BODY, the one field a file replacement cannot
#     erase) must be an ancestor of <sha> (or <sha> itself). A release whose body lacks that field is fatal, not "empty".
# "Ahead", "identical", "behind" and "diverged" are GitHub's compare statuses; only the first two move forward.
freshness() {
  local repo="$1" sha="$2" status body accepted rc=0
  status="$(gh api "repos/${repo}/compare/${sha}...${BASE_BRANCH}" --jq .status)" ||
    fail "could not compare ${sha} with ${BASE_BRANCH}; publishing nothing"
  [[ ${status} == ahead || ${status} == identical ]] ||
    fail "${sha} is not on ${BASE_BRANCH} (compare says '${status}'); the preview is only cut from there"
  body="$(read_or_404 gh api "repos/${repo}/releases/tags/${PREVIEW_TAG}" --jq .body)" || rc=$?
  [[ ${rc} -eq 0 || ${rc} -eq 3 ]] || fail "could not read the published release; publishing nothing"
  if [[ ${rc} -eq 3 ]]; then
    # Confirmed: there is no release at all, so nothing has been accepted.
    echo proceed
    return 0
  fi
  accepted="$(tr -d '\r' <<<"${body}" | grep -E "^${ACCEPTED_FIELD}: [0-9a-f]{40}$" || true)"
  [[ $(grep -c . <<<"${accepted}") -eq 1 ]] ||
    fail "the release ${PREVIEW_TAG} has no single '${ACCEPTED_FIELD}: <sha>' line in its body; refusing to publish blind"
  accepted="${accepted#"${ACCEPTED_FIELD}": }"
  [[ ${accepted} == "${sha}" ]] && {
    echo proceed
    return 0
  }
  status="$(gh api "repos/${repo}/compare/${accepted}...${sha}" --jq .status)" ||
    fail "could not compare the accepted ${accepted} with ${sha}; publishing nothing"
  case "${status}" in
  ahead | identical) echo proceed ;;
  behind | diverged) echo skip ;;
  *) fail "GitHub answered '${status}' comparing the accepted ${accepted} with ${sha}; publishing nothing" ;;
  esac
}

publish() {
  [[ $# -eq 2 ]] || fail "usage: preview.sh publish <out-dir> <sha>"
  local out="$1" sha="$2" repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}" version run_url file name verdict latest
  require_sha "${sha}"
  [[ ${PREVIEW_TAG} == v5-preview ]] || fail "this script moves only the tag v5-preview"
  grep -qx "commit=${sha}" "${out}/preview.txt" || fail "${out}/preview.txt does not name ${sha}"
  version="$(awk -F= '$1 == "version" { print $2 }' "${out}/preview.txt")"
  run_url="$(awk -F= '$1 == "run" { sub(/^run=/, ""); print }' "${out}/preview.txt")"

  # NEVER BACKWARDS, and nothing is written until this passes. A run that finishes after a newer one is skipped, not published.
  verdict="$(freshness "${repo}" "${sha}")"
  if [[ ${verdict} == skip ]]; then
    echo "::notice::a newer build than ${sha} is already published; this one is skipped"
    return 0
  fi

  local notes_file
  notes_file="$(mktemp)"
  notes "${sha}" "${version}" "${run_url}" >"${notes_file}"

  # THE TAG IS NEVER MOVED. It is created once, by the release's creation, at a commit already on the default branch: a tag at a
  # commit that changes workflow files would need the `workflows` permission, which the job's token does not have. The commit a
  # build was made from is in preview.txt and the release body, not in the tag.
  local rc=0
  read_or_404 gh api "repos/${repo}/releases/tags/${PREVIEW_TAG}" --jq .id >/dev/null || rc=$?
  if [[ ${rc} -eq 3 ]]; then
    local tag_rc=0
    read_or_404 gh api "repos/${repo}/git/ref/tags/${PREVIEW_TAG}" --jq .ref >/dev/null || tag_rc=$?
    if [[ ${tag_rc} -eq 3 ]]; then
      gh release create "${PREVIEW_TAG}" --repo "${repo}" --target "$(gh api "repos/${repo}" --jq .default_branch)" \
        --prerelease --latest=false --title "5.0 preview (rolling)" --notes-file "${notes_file}"
    else
      gh release create "${PREVIEW_TAG}" --repo "${repo}" --verify-tag \
        --prerelease --latest=false --title "5.0 preview (rolling)" --notes-file "${notes_file}"
    fi
  fi

  # Last look before the first replacement: the checks above are minutes old by now if this run queued.
  verdict="$(freshness "${repo}" "${sha}")"
  if [[ ${verdict} == skip ]]; then
    echo "::notice::a newer build than ${sha} was published meanwhile; this one is skipped"
    return 0
  fi

  # ADVANCE THE ACCEPTED COMMIT before any asset is replaced. It lives in the release BODY, which `--clobber` never touches: an
  # upload that deletes preview.txt and then fails leaves this field intact, so an older run still finds its answer and writes
  # nothing, and a retry at this commit repairs the files.
  gh release edit "${PREVIEW_TAG}" --repo "${repo}" --prerelease --latest=false --notes-file "${notes_file}" \
    --title "5.0 preview (rolling)"
  rm -f "${notes_file}"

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

  # PROVE IT: a pre-release, holding this commit's metadata, and GitHub's "latest" (what every v4 updater reads) is not it.
  [[ "$(gh release view "${PREVIEW_TAG}" --repo "${repo}" --json isPrerelease --jq .isPrerelease)" == true ]] ||
    fail "${PREVIEW_TAG} is not marked as a pre-release; run: gh release edit ${PREVIEW_TAG} --prerelease"
  gh release download "${PREVIEW_TAG}" --repo "${repo}" --pattern preview.txt --output - | grep -qx "commit=${sha}" ||
    fail "the published preview.txt does not name ${sha}"
  latest="$(gh api "repos/${repo}/releases/latest" --jq .tag_name 2>/dev/null || true)"
  [[ ${latest} != "${PREVIEW_TAG}" ]] || fail "GitHub names ${PREVIEW_TAG} as the latest release; v4 machines would be offered it"
  echo "✅ ${PREVIEW_TAG} now holds the build of ${sha} (${version}); GitHub's latest release is still '${latest}'"
}

case "${1:-}" in
find)
  shift
  find_build "$@"
  ;;
assemble)
  shift
  assemble "$@"
  ;;
publish)
  shift
  publish "$@"
  ;;
*) fail "usage: preview.sh assemble|find|publish ..." ;;
esac

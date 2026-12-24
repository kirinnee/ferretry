#!/usr/bin/env bash
set -euo pipefail

# Release orchestration:
#   publish.sh            → real release: GoReleaser publishes the GitHub release + in-repo cask
#   publish.sh --snapshot → dry-run: build everything into dist/ with NO publish
#
# The Gemfury push is NOT here: it is the `fury` job of cd.yaml (scripts/release/fury.sh), which runs after
# this one on the packages the GitHub release now holds, so a slow or failed push blocks neither the
# release nor its signature.
SNAPSHOT=0
[ "${1:-}" = "--snapshot" ] && SNAPSHOT=1

# A pre-release (tag vX.Y.Z-rc.N, cut from rebuild/5.0-after; cd.yaml's main-only job admits nothing else with a '-'):
# its binaries carry the tag's own version, its notes are the one short hand-written page, and GoReleaser publishes it
# as a GitHub pre-release (.goreleaser.yaml `prerelease: auto`) with no cask commit.
PRERELEASE=0
[ "${SNAPSHOT}" -eq 0 ] && [[ ${GITHUB_REF_NAME:-} == *-* ]] && PRERELEASE=1
if [ "${PRERELEASE}" -eq 1 ]; then
  # bump.sh restores packages/cli, packages/core/kernel and VERSION from HEAD first, then stamps the tag's version.
  ./scripts/release/bump.sh "${GITHUB_REF_NAME}"
fi

# Is this release HELD (its major is not the one in scripts/release/everyone-major)? scripts/release/is-held.sh is the one place the
# rule lives and it fails closed (an unreadable fact or tag stops the release here, under set -e). GoReleaser reads the answer from
# FY_RELEASE_HELD (.goreleaser.yaml: make_latest and the plain cask's skip_upload); cd.yaml's `fury` job reads it from this job's
# `held` output. A snapshot publishes nothing, so it is always treated as held.
if [ "${SNAPSHOT}" -eq 1 ]; then
  FY_RELEASE_HELD=true
else
  FY_RELEASE_HELD="$(./scripts/release/is-held.sh "${GITHUB_REF_NAME:-}")"
fi
# FY_RELEASE_SUPERSEDED: a newer stable release of the same major is on main already (decided late, just before GoReleaser, below).
FY_RELEASE_SUPERSEDED=false
export FY_RELEASE_HELD FY_RELEASE_SUPERSEDED
echo "🔒 held back from everybody: ${FY_RELEASE_HELD}"

# A STABLE tag must be what its binaries say they are: the tag, VERSION and both stamped manifests are one version. Else a
# mistaken tag (say v4.298.0 on a tree that is 5.x) would package 5.x binaries as a 4.x release for everybody. Stopped before the compile.
# A pre-release is stamped from its tag by bump.sh above, so there is nothing to compare.
if [ "${SNAPSHOT}" -eq 0 ] && [ "${PRERELEASE}" -eq 0 ]; then
  stamped_version="$(tr -d '[:space:]' <VERSION)"
  stamped_cli="$(jq -r '.version' packages/cli/package.json)"
  stamped_kernel="$(jq -r '.version' packages/core/kernel/package.json)"
  if [ "${GITHUB_REF_NAME#v}" != "${stamped_version}" ] || [ "${stamped_version}" != "${stamped_cli}" ] || [ "${stamped_version}" != "${stamped_kernel}" ]; then
    echo "❌ the tag ${GITHUB_REF_NAME} and the tree disagree: VERSION says ${stamped_version}, packages/cli says ${stamped_cli}, packages/core/kernel says ${stamped_kernel}. Refusing to publish binaries under a version that is not their own." >&2
    exit 1
  fi
fi

# Prebuilt binaries go into prebuilt/ (survives GoReleaser's --clean, unlike dist/).
echo "🔨 Compiling prebuilt Bun binaries into prebuilt/ ..."
COMPILE_OUTDIR="prebuilt" ./scripts/release/compile.sh

if [ "${SNAPSHOT}" -eq 1 ]; then
  echo "📦 GoReleaser snapshot (no publish) ..."
  goreleaser release --snapshot --clean --skip=publish
  # The Linux package channel must stay buildable offline: assert the deb/rpm artifacts exist.
  for format in deb rpm; do
    ls dist/*."${format}" >/dev/null 2>&1 || {
      echo "❌ snapshot produced no .${format} package in dist/" >&2
      exit 1
    }
  done
  echo "✅ Snapshot complete — artifacts in dist/ (tar.gz + deb/rpm), nothing was published."
  exit 0
fi

[ -z "${GITHUB_TOKEN:-}" ] && echo "❌ 'GITHUB_TOKEN' env var not set" >&2 && exit 1

# Release notes = this version's changelog section (diff of Changelog.md vs Changelog.old.md).
echo "⚙️ Generating changelog diff ..."
if [ "${PRERELEASE}" -eq 1 ]; then
  cp docs/release-notes/prerelease.md IncrementalChangelog.md
elif [ ! -f Changelog.md ] || [ ! -f Changelog.old.md ]; then
  touch IncrementalChangelog.md
else
  set +e
  diff --new-line-format='' --unchanged-line-format='' --old-line-format='%L' Changelog.md Changelog.old.md >IncrementalChangelog.md
  ec="$?"
  set -e
  [ "${ec}" -gt 1 ] && echo "❌ changelog diff failed" >&2 && exit 1
fi

# A hand-written page for this exact version (docs/release-notes/<version>.md) stands before the changelog section.
version_page="docs/release-notes/${GITHUB_REF_NAME#v}.md"
if [ "${PRERELEASE}" -eq 0 ] && [ -f "${version_page}" ]; then
  {
    cat "${version_page}"
    printf '\n'
    cat IncrementalChangelog.md
  } >IncrementalChangelog.md.new
  mv IncrementalChangelog.md.new IncrementalChangelog.md
fi

# SUPERSEDED: look ONCE, as late as possible (after the compile and the notes, right before GoReleaser), at main and the tags as they are now.
# Overlapping releases are normal (two 4.x releases were under 15 minutes apart 34 times in 199, and one CD run takes 7-14 minutes), so an
# older release is never refused: it publishes its GitHub page and files and moves nothing shared (not latest, no plain cask, no
# ferretry@4 / ferretry@5 cask, no apt/dnf push). "Newer" means a higher stable tag of the SAME major that is reachable from origin/main:
# a stray tag on another branch does not count (cd.yaml's own "on main" rule). A git command that fails stops the release; only "no
# tag found" may be empty. Left open: the short time between this look and GoReleaser's cask commit, and the apt/dnf push after it.
if [ "${SNAPSHOT}" -eq 0 ] && [ "${PRERELEASE}" -eq 0 ]; then
  git fetch -q origin '+refs/heads/main:refs/remotes/origin/main' '+refs/tags/*:refs/tags/*'
  git rev-parse --verify -q refs/remotes/origin/main >/dev/null || {
    echo "❌ origin/main is missing: cannot tell whether a newer release exists" >&2
    exit 1
  }
  major_of_tag="${GITHUB_REF_NAME#v}"
  major_of_tag="${major_of_tag%%.*}"
  merged_tags="$(git tag --merged refs/remotes/origin/main --list "v${major_of_tag}.*")"
  stable_tags="$(printf '%s\n' "${merged_tags}" | grep -E '^v[0-9]+[.][0-9]+[.][0-9]+$' || [ $? -eq 1 ])"
  newest_on_main="$(printf '%s\n' "${stable_tags}" | sort -V | tail -1)"
  if [ -n "${newest_on_main}" ] && [ "${newest_on_main}" != "${GITHUB_REF_NAME}" ] &&
    [ "$(printf '%s\n%s\n' "${GITHUB_REF_NAME}" "${newest_on_main}" | sort -V | tail -1)" = "${newest_on_main}" ]; then
    echo "ℹ️ ${GITHUB_REF_NAME} is overtaken by ${newest_on_main} on main: it publishes its page and files and moves no shared channel (not latest, no cask, no apt/dnf)."
    FY_RELEASE_HELD=true
    FY_RELEASE_SUPERSEDED=true
  fi
  export FY_RELEASE_HELD FY_RELEASE_SUPERSEDED
fi
[ -n "${GITHUB_OUTPUT:-}" ] && echo "held=${FY_RELEASE_HELD}" >>"${GITHUB_OUTPUT}"
# The tag is named, so the fetch above cannot change which tag GoReleaser releases.
[ -z "${GITHUB_REF_NAME:-}" ] || export GORELEASER_CURRENT_TAG="${GITHUB_REF_NAME}"

echo "📦 GoReleaser release (creates the GitHub release, commits the in-repo cask) ..."
if [ "${PRERELEASE}" -eq 1 ]; then
  # bump.sh left three stamped files uncommitted, which GoReleaser's own validation would refuse. CI checked the tag
  # out, so HEAD is the tag and nothing else in that validation can differ.
  goreleaser release --clean --skip=validate --release-notes ./IncrementalChangelog.md
else
  goreleaser release --clean --release-notes ./IncrementalChangelog.md
fi

echo "✅ Release complete."

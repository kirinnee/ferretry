#!/usr/bin/env bash
set -euo pipefail

# THE WAY IN, for the hosted app at its one address (pwa-pages-v5.yaml's `gate` job runs this before anything else).
#
# The app has exactly TWO ways in, and this script decides which one a run is and whether it may go on:
#   preview  a push to `rebuild/preview`. It deploys the owner's preview UNTIL a stable TAG of the app's major (or higher) exists (git ls-remote) or a stable release of it is public on
#            GitHub; from then on it deploys nothing, says why, and the run stays GREEN. GitHub that cannot be read = the run is RED
#            (never a guess, never a deploy).
#   release  a push of a stable tag `vX.Y.Z` of the app's major: the commit must be on origin/main (what cd.yaml's `main-only` proves
#            for a release). A tag of another major (a 4.x repair, a later 6.0.0) skips quietly, with the reason, and the run stays green;
#            a stable tag of the right major that is NOT on main is an anomaly and fails (red).
#
# THE APP'S MAJOR LIVES IN ONE PLACE: `env.FY_APP_MAJOR` of the workflow. This script reads it from the environment, never spells it.
#
# Output (GITHUB_OUTPUT): `mode` = preview | release | none, `go` = true | false. The never-backwards rule (live commit is an ancestor)
# stays in the workflow and runs only when `go` is true.
#
# Environment: GITHUB_REF, GITHUB_REF_NAME, GITHUB_SHA, REPOSITORY, FY_APP_MAJOR, DELETED (optional), GH_TOKEN (for `gh`),
# GITHUB_OUTPUT (default: stdout).

major="${FY_APP_MAJOR:?FY_APP_MAJOR must name the major of the app (the env of the workflow)}"
[[ ${major} =~ ^[0-9]+$ ]] || {
  echo "❌ FY_APP_MAJOR='${major}' is not a whole number" >&2
  exit 1
}
out="${GITHUB_OUTPUT:-/dev/stdout}"
emit() { printf '%s=%s\n' "$1" "$2" >>"${out}"; }
ref="${GITHUB_REF:?GITHUB_REF is required}"

if [[ ${DELETED:-false} == true ]]; then
  echo "the ref ${ref} was deleted: there is nothing to deploy"
  emit mode none
  emit go false
  exit 0
fi

case "${ref}" in
refs/heads/rebuild/preview)
  emit mode preview
  # THE PREVIEW ENDS WITH THE TAG, NOT WITH THE PUBLIC RELEASE: a stable tag vX.Y.Z of the app's major (or higher) already names the release the
  # app will follow, and its release run needs 30 to 50 minutes before it is public. A preview push that passed in that time could put an older
  # app over the one that run is about to deploy. Read from the remote with git ls-remote (read only); a read that fails is red.
  remote="${FY_REMOTE_URL:-https://github.com/${REPOSITORY:?REPOSITORY is required}}"
  if ! listing="$(git ls-remote --tags "${remote}")"; then
    echo "❌ could not read the tags of ${remote}; refusing to deploy the preview on a guess" >&2
    exit 1
  fi
  while read -r _ name; do
    if [[ ${name} =~ ^refs/tags/(v([0-9]+)\.[0-9]+\.[0-9]+)$ ]] && ((10#${BASH_REMATCH[2]} >= major)); then
      echo "the tag ${BASH_REMATCH[1]} (major ${BASH_REMATCH[2]}, the app's major is ${major}) exists: the app at this address follows its release, so a push to rebuild/preview deploys nothing"
      emit go false
      exit 0
    fi
  done <<<"${listing}"
  # Every published stable release, newest first. A read that fails is the end of the run (red): no deploy on a guess.
  if ! tags="$(gh api "repos/${REPOSITORY:?REPOSITORY is required}/releases" --paginate \
    --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name')"; then
    echo "❌ could not read the releases of ${REPOSITORY}; refusing to deploy the preview on a guess" >&2
    exit 1
  fi
  while IFS= read -r tag; do
    if [[ ${tag} =~ ^v([0-9]+)\.[0-9]+\.[0-9]+$ ]] && ((10#${BASH_REMATCH[1]} >= major)); then
      echo "release ${tag} (major ${BASH_REMATCH[1]}, the app's major is ${major}) is public: the app at this address follows releases now, so a push to rebuild/preview deploys nothing"
      emit go false
      exit 0
    fi
  done <<<"${tags}"
  echo "no stable release of major ${major} or higher exists yet: the preview deploys as before"
  emit go true
  ;;
refs/tags/v*)
  emit mode release
  tag="${GITHUB_REF_NAME:?GITHUB_REF_NAME is required}"
  if [[ ! ${tag} =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    echo "${tag} is not a stable vX.Y.Z tag: nothing to deploy"
    emit go false
    exit 0
  fi
  if ((10#${BASH_REMATCH[1]} != major)); then
    echo "${tag} is a release of major ${BASH_REMATCH[1]}; this address is Ferretry ${major}'s: nothing to deploy"
    emit go false
    exit 0
  fi
  if ! git rev-parse --verify --quiet origin/main >/dev/null; then
    echo "❌ origin/main is not in this checkout (the gate must check out every branch); refusing to guess whether ${tag} is on main" >&2
    exit 1
  fi
  if ! git merge-base --is-ancestor "${GITHUB_SHA:?GITHUB_SHA is required}" origin/main; then
    echo "❌ ${tag} (${GITHUB_SHA}) is not on origin/main: a release is cut from main alone, so this app is not deployed" >&2
    exit 1
  fi
  echo "${tag} is on main: the app follows it once its release is public"
  emit go true
  ;;
*)
  echo "❌ ${ref} is not a way in for the app (only rebuild/preview and a stable release tag are)" >&2
  exit 1
  ;;
esac

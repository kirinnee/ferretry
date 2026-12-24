#!/usr/bin/env bash
set -euo pipefail

hook=${1:?hook id required}
# Every configured non-format hook is read-only in the checkout. The worktree-hook proof writes
# only to its own mktemp repository, and all hooks use language: system (no shared env installs).
PRE_COMMIT_HOME="$(mktemp -d)"
export PRE_COMMIT_HOME
trap 'rm -rf "${PRE_COMMIT_HOME}"' EXIT
# READY_VERBOSE=1 (the READY check asks for it) also prints what a PASSING hook said, so that the typecheck lock's "waiting for another
# typecheck" and "slot taken after N s" lines reach the log. Without it nothing changes: a passing hook stays silent.
verbose=()
if [ "${READY_VERBOSE:-}" = 1 ]; then verbose=(--verbose); fi
pre-commit run "${hook}" --all-files --show-diff-on-failure ${verbose[@]+"${verbose[@]}"}

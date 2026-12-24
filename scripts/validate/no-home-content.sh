#!/usr/bin/env bash
set -euo pipefail

# Refuses an ADDED line that equals a line of one of the person's own files (agent instructions, settings, hooks, shell start
# files). The repo is public; a commit made by plumbing or with hooks off must not carry a copy either, so the same check runs in
# pre-commit (--staged), pre-push (--pre-push-env, or --push for every ref) and before server-commit.sh sends anything.
#
# It reads the home files once, in memory, compares trimmed lines of 25 letters or more, and names the repo file, the line number
# and the home FILE: never the line, never a hash, never a temp file. A computer without those files (CI, a server) passes silently.
# GAP: a changed or shortened sentence passes: it catches copies, not paraphrases. pre-commit hands a pre-push hook the FIRST
# ref only, so the generated pre-push launcher (nix/git-hooks.nix) runs `--push <remote>` (stdin: git's ref lines) over ALL refs when
# a push has more than one (two branches, or --follow-tags).
# Full contract: docs/standards/linting/index.md ("Home content").
#
# Exit codes follow the repo convention: 0 clean, 1 a copy found, 2 a broken gate (cannot judge).

# It judges the repository it is run in (a hook runs it at the root), so it does not move: the checker is found beside this file.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
walker="${here}/no-home-content.ts"
[ ! -f "${walker}" ] && echo "❌ missing home-content checker: ${walker}" >&2 && exit 2
! command -v bun >/dev/null 2>&1 && echo "❌ bun is required to run ${walker}" >&2 && exit 2

exec bun "${walker}" "$@"

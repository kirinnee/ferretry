#!/usr/bin/env bash
set -euo pipefail

# Fails when a comment or a document line gives who said it and when.
#
# A comment, a doc paragraph or a test title says WHY a rule exists. It does not say who asked for it or on which day:
# that is chat history, and it goes stale the moment the reason is written down. Give the reason, not who said it and
# when. `no-owner-dates.ts` reads every tracked text file and holds each comment/doc line to that one rule.
#
# `scripts/validate/no-owner-dates-allowlist.txt` names the files that still have to be rewritten. It only gets shorter:
# a file that is clean but still listed fails too, so the line has to go.
#
# Exit codes follow the repo convention: 0 clean, 1 a violation, 2 a broken gate.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

checker="scripts/validate/no-owner-dates.ts"
[ ! -f "${checker}" ] && echo "❌ missing no-owner-dates checker: ${checker}" >&2 && exit 2
! command -v bun >/dev/null 2>&1 && echo "❌ bun is required to run ${checker}" >&2 && exit 2

exec bun "${checker}" "${root_dir}"

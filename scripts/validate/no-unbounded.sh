#!/usr/bin/env bash
set -euo pipefail

# Fails when daemon code gains a read that grows with history that the ledger does not list.
#
# WHY. The daemon's one main thread answers every client. A whole-store walk, a whole-file read, a json document with
# no `maxBytes` and a sqlite query with no LIMIT each cost more with every day of history: free on a test home, an
# outage at the owner's size (10k ferrets, 8,400 tasks, 66k transcripts; scripts/test/scale-home builds that home).
#
# HOW. `no-unbounded.ts` parses every tracked TypeScript file of a daemon half and of the kernel host and counts the
# four kinds (its header says exactly what counts and what is refused). The ledger
# (one `unbounded-ledger.txt` in each package's folder; a line lives only in its own package's file) holds the exact count per file and rule, EXACT BOTH WAYS: more fails (a
# new unbounded read) and fewer fails too (lower the line), so it is always the true inventory and only ever shrinks.
#
# Exit codes follow the repo convention: 0 clean, 1 a violation, 2 a broken gate.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

walker="scripts/validate/no-unbounded.ts"
[ ! -f "${walker}" ] && echo "❌ missing unbounded-read counter: ${walker}" >&2 && exit 2
! command -v bun >/dev/null 2>&1 && echo "❌ bun is required to run ${walker}" >&2 && exit 2

exec bun "${walker}" "${root_dir}"

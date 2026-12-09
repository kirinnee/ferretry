#!/usr/bin/env bash
set -euo pipefail

# THE COUNTER GATES (CORE-2): the daemon's main-thread budget, stated as COUNTS a runner's load cannot change, so unlike
# a timing they can block a pull request (lead ruling 2026-11-16: perf timings stay report-only,
# `scripts/ci/perf-tier.sh`; a count is not a timing).
#
#   sync writes   the ledger of blocking file calls is exact both ways (`scripts/validate/no-sync-io.sh`)
#   long slices   the slice log counts every main-thread slice over 100 ms and names its job or route, and the Pacer
#                 holds a background job to its share: both are proved on a driven clock, so a count, never a wait
#                 (`packages/core/kernel/tests/unit/host/pacer.test.ts`)
#
# WALKS, FILE OPENS AND BYTES READ join this list in the PR that makes them countable (CORE-6, the index walk): each
# adds its own counter test to `counter_tests` below, so the gate grows with the code that can be measured.
# Usage: counter-gates.sh   (from anywhere in the repository)
root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

counter_tests=(
  packages/core/kernel/tests/unit/host/pacer.test.ts
)

# The one sentence: this step fails only when a COUNT is wrong (a blocking file call outside the ledger, or a counter test in
# `counter_tests` failing on its driven clock); it reads no wall-clock time, so a slow runner never fails it.
echo "🔢 This gate fails only on a wrong COUNT (a blocking file call outside the ledger, or a failing counter test on a driven clock), never on how long anything took."
echo "🔢 sync writes: the blocking-call ledger"
./scripts/validate/no-sync-io.sh

echo "🔢 long slices: ${#counter_tests[@]} counter test file(s)"
bun test --timeout 60000 "${counter_tests[@]}"

echo "✅ every counter is within its budget"

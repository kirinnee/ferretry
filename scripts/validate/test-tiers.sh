#!/usr/bin/env bash
set -euo pipefail

# THE TEST TIERS HOLD THEIR LINE (docs/standards/testing/index.md, "The tiers").
#
# A test's tier is decided by where it lives, and each tier makes a promise the pull-request gate
# relies on. The promise this script can hold from the outside is the integration tier's: its outcome
# is deterministic, so it never asserts that something was fast enough, small enough or rare enough on
# THIS machine, and it never hands a server a port it guessed. Such a timing claim is real and worth
# keeping, but it belongs in the realworld tier, which is non-blocking and files an issue instead of
# failing a merge. Four checks:
#
#   1. every `*.test.ts(x)` lives under tests/{unit,integration,realworld,sit,perf}/ of a workspace package
#      (`packages/<pkg>`, `packages/core/<id>`, `packages/plugins/<id>`), so Bun's tiers (bunfig.*.toml) and
#      the CI groups see every test exactly once;
#   2. nothing under tests/integration/ asserts an UPPER bound on elapsed time or on memory;
#   3. config/test-groups.json names only tiers `scripts/ci/test.sh` runs, and every group and every
#      prefix of it still matches a test file of its tier; every int file has exactly one owner (a prefix, or the
#      stable hash of its plugin/core folder: scripts/ci/test-group-owners.ts), so a new plugin needs no edit there;
#   4. no test or local bench defines or calls a probe-then-close port helper (`freeLoopbackPort`,
#      a `freePort` definition): a daemon is given `port: 0` and its recorded port is read back (`recordedPort`).
#
# It also counts the unit tier's `unitClock.useRealTime(` escapes and refuses one with no reason, so a
# reviewer sees the number grow.
#
# An upper bound is the claim that depends on the machine; a LOWER bound (a timer really waited at least
# its interval) cannot fail because a machine was slow, so it stays. A `Math.abs(...)` difference is a
# clock-skew sanity check between two clocks, not a speed claim, and is not flagged either.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

# The tier's workflow and exact-head merge status are part of the test contract too.
bun scripts/test/ci-sets.ts
bun scripts/test/proof-reuse.ts
bun scripts/test/int-after-reuse.ts

# THE TIME GATES (Static): no test file over 30 s that config/slow-files.txt does not cap, no group over 780 s, and no CI segment
# predicted over its minutes in config/ci-budget.json, and no more browser tests than config/browser-tests.tsv allows. All read the measured seconds in config/test-seconds.tsv.
bun scripts/ci/slow-files.ts check
bun scripts/ci/test-seconds.ts budget unit >/dev/null
bun scripts/ci/test-seconds.ts budget int >/dev/null
bun scripts/ci/test-seconds.ts budget scripts >/dev/null
bun scripts/ci/segment-budget.ts
bun scripts/ci/browser-tests.ts check
bun scripts/ci/full-tests.ts check

failures=0
refuse() {
  echo "❌ $*" >&2
  failures=$((failures + 1))
}

all_tests() {
  git ls-files --cached --others --exclude-standard -- 'packages/*.test.ts' 'packages/*.test.tsx' | sort -u |
    while IFS= read -r file; do [[ -f ${file} ]] && echo "${file}"; done
}

mapfile -t tests < <(all_tests)
# Ferretry 5.0 starts from a small spine, so there is no floor on the count: the extraction is proved
# instead by finding the kernel's own contract suite, which the spine always carries.
# `grep -q` would exit at the first match and SIGPIPE the writer, which `pipefail` reports as a failure at random; read it all.
printf '%s\n' "${tests[@]}" | grep -x 'packages/core/kernel/tests/unit/contract.test.ts' >/dev/null || {
  echo "❌ the test extraction did not find packages/core/kernel/tests/unit/contract.test.ts; it is stale" >&2
  exit 1
}

# ─── 1. every test lives in a tier ──────────────────────────────────────────────────────────────

tier_dirs='unit|integration|realworld|sit|perf'
for file in "${tests[@]}"; do
  [[ ${file} =~ ^packages/((core|plugins)/)?[^/]+/tests/(${tier_dirs})/ ]] ||
    refuse "${file}: a test file must live under <package>/tests/{${tier_dirs//|/,}}/; unit and integration are the blocking tiers, realworld holds what depends on the machine"
done

# ─── 2. no wall-clock or memory upper bound in the integration tier ────────────────────────────

upper='\.(below|belowOrEqual|lessThan|lessThanOrEqual)\(|toBeLessThan(OrEqual)?\('
claims=(
  # a clock difference fed to an upper bound
  "(performance\\.now\\(\\)|Date\\.now\\(\\)).*(${upper})"
  # a named duration fed to an upper bound
  "(should|expect)\\(\\s*\\w*(elapsed|took|duration|latency)\\w*[^)]*\\)\\.(be\\.|not\\.)?(${upper#\\.})"
  # a resident-memory budget
  "(rss|heapUsed|memoryUsage|addedMb|residentMb)[^;]*(${upper})"
)
mapfile -t integration < <(printf '%s\n' "${tests[@]}" | rg '^packages/((core|plugins)/)?[^/]+/tests/integration/' || true)
for pattern in "${claims[@]}"; do
  for file in "${integration[@]}"; do
    hits="$(rg -n -i -e "${pattern}" "${file}" | rg -v 'Math\.abs\(' || true)"
    [[ -n ${hits} ]] || continue
    while IFS= read -r hit; do
      refuse "${file}:${hit%%:*}: asserts a wall-clock or memory upper bound (${hit#*:}); move the claim to ${file/\/integration\//\/realworld\/} (the realworld tier) and keep the deterministic part here"
    done <<<"${hits}"
  done
done

# ─── 2b. no speed or size budget in the unit tier ──────────────────────────────────────────────

# Its own validator and hook: scripts/validate/unit-budgets.sh (a-unit-budgets), with a planted-violation test.

# ─── 3. config/test-groups.json agrees with the tiers ───────────────────────────────────────────

groups="config/test-groups.json"
# The tiers `scripts/ci/test.sh` accepts a group for, and the directories each leaves out (see its `find`).
declare -A excluded=(
  [unit]='/tests/(integration|sit|realworld|perf)/'
  [int]='/tests/(unit|sit|realworld|perf)/'
)
# `scripts` is not a tier: it names the PARTS the repository tooling's own tests are dealt over (scripts/ci/test-seconds.ts partition),
# checked below beside the unit groups' jobs.
# A group name is the group's identity (its results, its ledger, its job): two entries with one name would let one hide the other's files.
for section in unit int scripts; do
  [[ "$(jq -r --arg s "${section}" '(.[$s] // []) | map(.name) | (length == (unique | length))' "${groups}")" == true ]] ||
    refuse "${groups}: two '${section}' groups share one name; every group needs its own"
done
for tier in $(jq -r 'keys[] | select(. != "schemaVersion" and . != "scripts")' "${groups}"); do
  [[ -n ${excluded[${tier}]:-} ]] || {
    refuse "${groups}: '${tier}' is not a tier with test groups (unit and int are); realworld has none, SIT runs whole"
    continue
  }
  tier_files="$(printf '%s\n' "${tests[@]}" | rg -v -- "${excluded[${tier}]}" || true)"
  # A tier may hold no groups only while it holds no test file: CI runs a tier's files through its groups.
  if [[ "$(jq -r --arg tier "${tier}" '.[$tier] | length' "${groups}")" == 0 ]]; then
    [[ -z ${tier_files} ]] ||
      refuse "${groups}: ${tier} has test files ($(head -n 1 <<<"${tier_files}") …) but no group to run them; add one"
    continue
  fi
  # A prefix no file starts with is dead text that hides a move.
  while IFS= read -r problem; do
    [[ -n ${problem} ]] && refuse "${groups}: ${tier} ${problem}; delete or fix it (a prefix that moved with its tests?)"
  done < <(jq -n -r --rawfile files <(printf '%s' "${tier_files}") --slurpfile config "${groups}" --arg tier "${tier}" '
    ($files | split("\n") | map(select(. != ""))) as $files
    | $config[0][$tier][] as $group
    | $group.prefixes[] | select(. as $prefix | $files | any(startswith($prefix)) | not)
    | "group \"\($group.name)\" has the prefix \"\(.)\", which no \($tier)-tier test file starts with"')
  # WHO OWNS A FILE is scripts/ci/test-group-owners.ts's answer, the same one group-files.sh runs: a pin (a prefix), else,
  # for an int file under packages/core|plugins/<id>/, a stable hash of that folder, so a new plugin needs no edit here.
  # test.sh gives a file to the FIRST owner, so a group that wins no file would hold none and fail its run.
  owned="$(printf '%s' "${tier_files}" | bun scripts/ci/test-group-owners.ts "${tier}")"
  while IFS= read -r name; do
    awk -F'\t' -v name="${name}" '{ split($2, owners, ","); if (owners[1] == name) found = 1 } END { exit !found }' <<<"${owned}" ||
      refuse "${groups}: ${tier} group \"${name}\" owns no ${tier}-tier test file; delete or fix it (a prefix that moved with its tests?)"
  done < <(jq -r --arg tier "${tier}" '.[$tier][].name' "${groups}")
  # THE INTEGRATION GROUPS PARTITION THE TIER: every integration test file has EXACTLY ONE owner. Unit groups nest on purpose
  # (first match wins), but an integration group is a share of one 8x16 job's parallel run, so a file that two shares claim
  # would run twice and one that none claims would never run (its ledger share silently gone). A file outside the plugin and
  # core folders (packages/app, packages/std, ...) that no pin claims is in no group, and fails here.
  if [[ ${tier} == int ]]; then
    while IFS=$'\t' read -r file owners; do
      [[ -n ${file} ]] || continue
      if [[ -z ${owners} ]]; then
        refuse "${groups}: int file ${file} is in no group; the int groups must partition the tier (every file in exactly one group): pin it with a prefix, or put it under packages/core|plugins/<id>/ where its folder picks a group"
      elif [[ ${owners} == *,* ]]; then
        refuse "${groups}: int file ${file} is in $(($(tr -cd , <<<"${owners}" | wc -c) + 1)) groups (${owners//,/, }); the int groups must partition the tier (every file in exactly one group)"
      fi
    done <<<"${owned}"
  fi
done

# A group's "processes" (scripts/ci/test.sh runs its files in that many isolated bun processes inside its
# one runner) is the owner's last resort, so it is bounded: an integer from 2 to 4, and only for int.
while IFS= read -r problem; do
  [[ -n ${problem} ]] && refuse "${groups}: ${problem}"
done < <(jq -r 'to_entries[] | select(.key != "schemaVersion") | .key as $tier | .value[] | select(has("processes")) |
  if ($tier != "int") then "\($tier) group \"\(.name)\" sets processes; only int groups may run several processes"
  elif ((.processes | type) != "number" or .processes != (.processes | floor) or .processes < 2 or .processes > 4)
  then "int group \"\(.name)\" has processes \(.processes); it must be an integer from 2 to 4"
  else empty end' "${groups}")

# Every int group names the CI JOB that runs it (`"job": "a"`): the integration set is a matrix of jobs, each on its own 8x16 runner, each
# running its groups AT ONCE (scripts/ci/integration.sh shards <job>: a pool of FY_INT_MAX_STREAMS, 6). A seventh stream on one runner
# OOM-killed a shard (run 48268618789, 233 MB free), and a pool smaller than the group count queues a group and doubles the wall time. So no
# job holds more than six groups; a seventh group goes to another job, which is a new matrix entry in ci.yaml and int-after.yaml.
max_streams="${FY_INT_MAX_STREAMS:-6}"
while IFS= read -r problem; do
  [[ -n ${problem} ]] && refuse "${groups}: ${problem}"
done < <(jq -r --argjson max "${max_streams}" '.int as $groups
  | ($groups[] | select((.job // "") | test("^[a-z]$") | not) | "int group \"\(.name)\" has no \"job\" (one lower-case letter naming the CI job that runs it)"),
    ($groups | group_by(.job) | .[] | select(length > $max) | "\(length) int groups name job \"\(.[0].job)\" but at most \($max) run at once on one runner (FY_INT_MAX_STREAMS; more streams ran out of memory, run 48268618789): give the extra group another job")' "${groups}")

# A group's "folderDefault" says it takes the plugin and core folders no pin places (scripts/ci/test-group-owners.ts); int only, a boolean.
while IFS= read -r problem; do
  [[ -n ${problem} ]] && refuse "${groups}: ${problem}"
done < <(jq -r 'to_entries[] | select(.key != "schemaVersion") | .key as $tier | .value[] | select(has("folderDefault")) |
  if ($tier != "int") then "\($tier) group \"\(.name)\" sets folderDefault; only int groups take unpinned folders"
  elif (.folderDefault | type) != "boolean" then "group \"\(.name)\" has a folderDefault that is not true or false"
  else empty end' "${groups}")

# THE QUICK SET IS TWO JOBS (ci.yaml `quick-shards`, matrix a, b): every unit group and every scripts part names its job, and the scripts
# parts are scripts-1 .. scripts-N in order (quick-part.sh deals the files by that number), so a group with no job would never run.
while IFS= read -r problem; do
  [[ -n ${problem} ]] && refuse "${groups}: ${problem}"
done < <(
  jq -r '(.unit[], (.scripts // [])[]) | select((.job // "") | test("^[a-z]$") | not) | "quick group \"\(.name)\" has no \"job\" (one lower-case letter naming the Quick job that runs it)"' "${groups}"
  jq -r '(.scripts // []) | to_entries[] | select(.value.name != "scripts-\(.key + 1)") | "scripts part #\(.key + 1) is named \"\(.value.name)\"; the parts are scripts-1 .. scripts-N in order"' "${groups}"
  jq -r 'if ((.scripts // []) | length) == 0 then "config names no scripts part: the repository tooling tests would run nowhere" else empty end' "${groups}"
)

# A group's "leakGuard" is RESERVED (no failing mode exists: the DOM leak guard only cleans up, see docs/standards/testing/index.md); when written it must be a boolean.
while IFS= read -r problem; do
  [[ -n ${problem} ]] && refuse "${groups}: ${problem}"
done < <(jq -r 'to_entries[] | select(.key != "schemaVersion") | .value[] | select(has("leakGuard") and (.leakGuard | type) != "boolean") | "group \"\(.name)\" has a leakGuard that is not true or false"' "${groups}")

# ─── 4. no guessed ports ────────────────────────────────────────────────────────────────────────

# Binding port 0, reading the number and closing the socket leaves a window in which another process
# can take the port before the daemon binds it. The daemon asks the OS itself (`"port": 0` in
# config/daemon.json) and records what it got; a server the test starts binds port 0 and reads .port.
# This covers only the test trees and the local benches: a PRODUCT adapter that must hand a number to
# Chrome's remote-debugging flag (a browsers adapter) is not a test fixture.
# A DEFINITION of `freePort` is the probe helper; a stub or a call of the product's own `freePort` adapter
# member is not.
guessed='\bfreeLoopbackPort\b|\b(function|const|let)[[:space:]]+freePort\b'
while IFS=: read -r file line _; do
  [[ -n ${file} ]] || continue
  refuse "${file}:${line}: a probe-then-close port helper races the daemon's bind; write \"port\": 0 and read the port the daemon recorded, or bind Bun.serve port 0"
done < <(rg -n --no-heading -e "${guessed}" --glob '**/tests/**' --glob 'scripts/local/**' packages scripts/local || true)

# ─── the unit tier's real-time escapes ──────────────────────────────────────────────────────────

# Each call names why it needs the real clock; the reviewer reads the list, and the count only grows on purpose.
real_time=0
while IFS=: read -r file line _; do
  [[ -n ${file} ]] || continue
  # The call's arguments, which may continue over a few lines.
  joined="$(sed -n "${line},$((line + 4))p" "${file}" | tr '\n' ' ')"
  args="${joined#*unitClock.useRealTime(}"
  args="${args%%)*}"
  reason="$(sed -E "s/^[[:space:]]*(['\"\`])(.*)\1[[:space:]]*,?[[:space:]]*\$/\2/" <<<"${args}")"
  real_time=$((real_time + 1))
  if [[ -z ${reason//[[:space:]]/} ]]; then
    refuse "${file}:${line}: unitClock.useRealTime() needs a reason: say why this unit test cannot use the fake clock"
  else
    echo "  real time: ${file}:${line}: ${reason}"
  fi
done < <(rg -n --no-heading 'unitClock\.useRealTime\(' --glob '**/tests/unit/**' packages || true)
echo "unitClock.useRealTime( calls in the unit tier: ${real_time}"

if [[ ${failures} -gt 0 ]]; then
  echo "❌ ${failures} test-tier violation(s)" >&2
  exit 1
fi
echo "✅ test tiers hold: ${#tests[@]} test files in a tier, no integration timing or memory bound, groups match their files, no guessed ports"

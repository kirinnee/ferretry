#!/usr/bin/env bash
set -euo pipefail

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"
# THE INTEGRATION SET IS A MATRIX OF JOBS (config/test-groups.json: every int group names its `job`). Each job runs
#   integration.sh shards <job>    its groups, at once, on its own 8x16 runner (uploads coverage/int and coverage/ci/int)
# and one last job, "Integration Tests", merges what they uploaded and judges the whole set:
#   integration.sh ledger          the 100% ledger, the guarantee proof and the parity ticks over EVERY group
# With no argument it does both over every group, as one local run (FY_INT_MAX_STREAMS then bounds the pool).
#   integration.sh shards all      EVERY group in one job: the shape of a SCOPED set (below) that fits one 8x16, FY_INT_MAX_STREAMS at a time
#
# THE INTEGRATION SCOPE (scripts/ci/scope.ts, docs/standards/ci-cd "Integration scope"): FY_INT_SCOPE_FILE names the `int-scope`
# job's decision (CI only). SCOPED, the groups run the selected plugins' integration files, every platform integration file and
# the source-tree readers; a group left with no file ends in seconds with an empty ledger. The judge then says SCOPED and judges
# the existence of the skipped plugins' rows, never their pass. FULL, or no file named (a local run), changes nothing.
mode="${1:-all}"
job="${2:-}"
case "${mode}" in
all | ledger) [[ -z ${job} ]] || { echo "usage: $0 [shards <job> | ledger]" >&2 && exit 2; } ;;
shards) [[ ${job} =~ ^([a-z]|all)$ ]] || { echo "usage: $0 shards <job letter | all>" >&2 && exit 2; } ;;
*) echo "usage: $0 [shards <job> | ledger]" >&2 && exit 2 ;;
esac
./scripts/ci/setup.sh
export FY_CI_SETUP_DONE=1
status=0
# THE DECISION, FIRST: printed at the top of the log and in the step summary. FY_CI_SCOPE_FILE is what group-files.sh,
# test.sh and coverage-ledger.sh read, and it is exported only for a SCOPED decision. A file that was NAMED but cannot be read
# is a failure, never a quiet FULL: a shard that ran a different set than the judge would judge is a wrong proof.
unset FY_CI_SCOPE_FILE
scope_mode=full
if [[ -z ${FY_INT_SCOPE_FILE:-} ]]; then
  echo "Integration scope: FULL - no scope decision was given (a local run). Every integration test runs." |
    tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
else
  scope_mode="$(jq -r '.mode // empty' "${FY_INT_SCOPE_FILE}" 2>/dev/null || true)"
  [[ ${scope_mode} == scoped || ${scope_mode} == full ]] ||
    { echo "❌ FY_INT_SCOPE_FILE (${FY_INT_SCOPE_FILE}) is not a readable scope decision" >&2 && exit 1; }
  { bun scripts/ci/scope.ts describe "${FY_INT_SCOPE_FILE}" int || echo "Integration scope: FULL - the decision could not be described"; } |
    tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  [[ ${scope_mode} == scoped ]] && export FY_CI_SCOPE_FILE="${FY_INT_SCOPE_FILE}"
fi
# THE JUDGEMENT over every group's reports (coverage/int): the 100% ledger, then the guarantee proof (redesign §10.5), integration
# half: the rows with a test in tests/integration/ passed in the JUnit reports the shards just wrote (the unit rows are proven by
# quick.sh from the unit reports). Only the `guarantees` check runs here: `guarantee-owner` reads source alone and quick.sh already
# judges it. STRICT MODE is required here too (see quick.sh): the rows of still-pending packages count.
# SCOPED, the reports hold only the tests that ran: a skipped plugin's row is proved by test EXISTENCE only (as Quick does for unit),
# its parity ticks by title, and every sentence says SCOPED - never the complete-ledger one.
judge() {
  ./scripts/ci/coverage-ledger.sh int --groups coverage/int/groups || status=1
  if [[ ${scope_mode} == scoped ]]; then
    echo "📝 guarantees: SCOPED integration run - rows are proved by test EXISTENCE only (--existence-only); the integration tests of skipped plugins did not run, so their PASS is not proved here; the complete proof is int-after on the base" |
      tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
    bun scripts/validate/guarantees.ts --strict --tier int --existence-only || status=1
    bun scripts/validate/parity-ticks.ts --tier int || status=1
    return 0
  fi
  bun scripts/validate/guarantees.ts --strict --tier int --results coverage/int || status=1
  bun scripts/validate/parity-ticks.ts --tier int --results coverage/int || status=1
}
if [[ ${mode} == "ledger" ]]; then
  judge
  exit "${status}"
fi
if [[ ${mode} == "shards" && ${job} != all ]]; then
  mapfile -t groups < <(jq -r --arg job "${job}" '.int[] | select(.job == $job) | .name' config/test-groups.json)
  [[ ${#groups[@]} -gt 0 ]] || { echo "❌ config/test-groups.json names no int group for job ${job}" >&2 && exit 1; }
else
  mapfile -t groups < <(jq -r '.int[].name' config/test-groups.json)
fi
# A tier with no group holds no test file: scripts/validate/test-tiers.sh refuses an integration test that
# no group would run. So an empty list is the honest "nothing to run yet", never a skipped suite.
if [[ ${#groups[@]} -eq 0 ]]; then
  echo "✅ No integration test group is configured and no integration test exists yet: nothing to run" |
    tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
fi
./scripts/ci/warm-chrome.sh
export FY_CI_CHROME_WARM=1
rm -rf coverage/int/groups
# THE EXPECTED FILES. nightly-int-verdict.sh judges the night on a stock runner with no Bun, so it cannot ask group-files.sh
# which files a shard owns (every shard read "could not list the files", run 48555533769 job 149252460341, and the
# never-started check went blind). The list the shard really runs is written here, next to its log, and uploaded with it.
mkdir -p coverage/ci/int
for group in "${groups[@]}"; do
  ./scripts/ci/group-files.sh int "${group}" | sed 's|^\./||' >"coverage/ci/int/${group}.expected"
done
# A SCOPED job runs every group through a pool of FY_INT_MAX_STREAMS, and parallel.sh starts parts in the order given, so the
# group with the most files left goes first (a pool smaller than the group count otherwise waits on its longest one last).
# A full set keeps the config's order, which is balanced by measured seconds.
if [[ ${scope_mode} == scoped ]]; then
  mapfile -t groups < <(for group in "${groups[@]}"; do printf '%s\t%s\n' "$(wc -l <"coverage/ci/int/${group}.expected")" "${group}"; done |
    sort -t "$(printf '\t')" -k1,1nr -k2,2 | cut -f2)
fi
# THE MEMORY LOG. Run 47508378700 had Chromium renderers crash ("Target crashed") and then the whole step SIGKILLed (exit
# 137) at 33 min, all six shards at once: nothing below could say why, because the shells that would have said it died too.
# Every 15 s: available memory, the job cgroup's OOM-kill count, and the six biggest commands by summed RSS, appended line by
# line to coverage/ci/int/memory-<job>.log (uploaded with the shard logs; nightly-int-verdict.sh reports its low point).
mkdir -p coverage/ci/int
sample_memory() {
  set +eo pipefail # a sample that cannot read something writes '?' or less; it never ends the loop
  local events cgroup
  cgroup="$(sed -n 's|^0::||p' /proc/self/cgroup 2>/dev/null || true)"
  events="/sys/fs/cgroup${cgroup}/memory.events"
  while :; do
    printf '%s\tavail_mb=%s\toom_kill=%s\ttop=%s' "$(date -u +%H:%M:%S)" \
      "$(awk '$1 == "MemAvailable:" { print int($2 / 1024) }' /proc/meminfo)" \
      "$(awk '$1 == "oom_kill" { print $2 }' "${events}" 2>/dev/null || echo '?')" \
      "$(ps -eo rss=,comm= | awk '{ s[$2] += $1 } END { for (k in s) print int(s[k] / 1024), k }' | sort -rn | head -6 |
        awk '{ printf "%s%s:%sMB", (NR > 1 ? "," : ""), $2, $1 }')"
    # Per group: `<group>:<tree MB>/<runner MB>` — everything under that group's `test.sh int <group>` (its bun test runner,
    # Chromium, scene servers, daemons), then the `bun test` runner alone, so a runner that grows from file to file shows.
    ps -eo pid=,ppid=,rss=,args= | awk '
      { pid = $1; parent[pid] = $2; rss[pid] = $3; $1 = $2 = $3 = ""; args[pid] = $0
        if (match(args[pid], /scripts\/ci\/test\.sh int [A-Za-z0-9_-]+/)) { split(substr(args[pid], RSTART, RLENGTH), w, " "); root[pid] = w[3] } }
      END {
        for (pid in rss) {
          for (p = pid; p in parent && !(p in root); p = parent[p]) {}
          if (!(p in root)) continue
          tree[root[p]] += rss[pid]
          if (args[pid] ~ /^ *bun test /) runner[root[p]] += rss[pid]
        }
        line = ""; for (g in tree) line = line (line == "" ? "" : ",") g ":" int(tree[g] / 1024) "/" int(runner[g] / 1024)
        printf "\tgroups=%s", line
      }'
    echo
    sleep 15
  done
}
sample_memory >>"coverage/ci/int/memory-${job:-all}.log" 2>/dev/null &
sampler=$!
# test.sh writes each group's own LCOV/config. Its swept.sh makes a unique /tmp/fyt.* root,
# sealed HOME, Chrome profiles and tmux sockets; ports are OS-assigned (test-tiers contract).
# THE LIVE PROGRESS. parallel.sh keeps each shard's output in coverage/ci/int/<shard>.log and prints those logs only once
# the LAST shard ends, so a job cancelled at its cap printed nothing at all (run 48233824032, 2026-12-09). int-progress.ts
# follows those logs and prints a line per test FILE as it ends (shard, seconds, pass/fail counts, path), every watchdog
# line as it appears, and every 5 minutes the file each shard is in and for how long. A stale exit file from an earlier
# local run would end its shard's follower at once, so the parts' files are cleared first.
for group in "${groups[@]}"; do
  rm -f "coverage/ci/int/${group}.log" "coverage/ci/int/${group}.tsv"
done
bun scripts/ci/int-progress.ts coverage/ci/int "${FY_INT_HEARTBEAT_SECONDS:-300}" "${groups[@]}" &
progress=$!
# EVERY group of this job at once, but never more than FY_INT_MAX_STREAMS (6) of them. One stream is a bun process plus its Chrome renderers
# (~2-4 GB), and the 8x16 holds six (a job names five, ~2.1 GB each at the 12.5 GB peak of six, run 48607820690): run 48268618789 ran SEVEN shards, fell to 233 MB of free memory ~50 minutes in, and the cgroup
# OOM-killed shard-5 (exit 137); at six, free memory stayed above ~7.7 GB with oom_kill 0 (runs 2927, 48253609164). A pool smaller than the
# group count would start the extra group when another ends and double the wall time, so scripts/validate/test-tiers.sh refuses a config with
# more groups in one job than FY_INT_MAX_STREAMS instead: raising it needs a bigger runner and a memory measurement, not a guess; a
# seventh group is another job.
streams="${FY_INT_MAX_STREAMS:-6}"
pool="${#groups[@]}"
if [[ ${pool} -gt ${streams} ]]; then pool="${streams}"; fi
./scripts/ci/parallel.sh coverage/ci/int "${pool}" ./scripts/ci/test.sh int -- "${groups[@]}" || status=1
# The follower ends on its own once every shard's exit file is read; it never holds the job past 30 s more.
for _ in $(seq 1 30); do
  kill -0 "${progress}" 2>/dev/null || break
  sleep 1
done
kill "${progress}" 2>/dev/null || true
wait "${progress}" 2>/dev/null || true
kill "${sampler}" 2>/dev/null || true
if [[ ${mode} == "shards" ]]; then exit "${status}"; fi
judge
exit "${status}"

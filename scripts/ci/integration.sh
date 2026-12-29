#!/usr/bin/env bash
set -euo pipefail

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"
# THE INTEGRATION SET IS A MATRIX OF JOBS (config/test-groups.json: every int group names its `job`). Each job runs
#   integration.sh shards <job>    its groups, at once, on its own 8x16 runner (uploads coverage/int and coverage/ci/int)
# and one last job, "Integration Tests", merges what they uploaded and judges the whole set:
#   integration.sh ledger          the 100% ledger and the guarantee proof over EVERY group
# With no argument it does both over every group, as one local run (FY_INT_MAX_STREAMS then bounds the pool).
mode="${1:-all}"
job="${2:-}"
case "${mode}" in
all | ledger) [[ -z ${job} ]] || { echo "usage: $0 [shards <job> | ledger]" >&2 && exit 2; } ;;
shards) [[ ${job} =~ ^[a-z]$ ]] || { echo "usage: $0 shards <job letter>" >&2 && exit 2; } ;;
*) echo "usage: $0 [shards <job> | ledger]" >&2 && exit 2 ;;
esac
./scripts/ci/setup.sh
export FY_CI_SETUP_DONE=1
status=0
# THE JUDGEMENT over every group's reports (coverage/int): the 100% ledger, then the guarantee proof (redesign §10.5), integration
# half: the rows with a test in tests/integration/ passed in the JUnit reports the shards just wrote (the unit rows are proven by
# quick.sh from the unit reports). Only the `guarantees` check runs here: `guarantee-owner` reads source alone and quick.sh already
# judges it. STRICT MODE is required here too (see quick.sh): the rows of still-pending packages count.
judge() {
  ./scripts/ci/coverage-ledger.sh int --groups coverage/int/groups || status=1
  bun scripts/validate/guarantees.ts --strict --tier int --results coverage/int || status=1
  # THE 30-SECOND FILE GATE over this run's own reports: an integration file the committed table never measured is caught on its first slow run.
  # The ledger job runs no test: it reads the second looks each shard recorded (coverage/int/slow-alone-<job>.tsv, merged with the reports).
  # A local `all` run ran the tests itself and looks again in the same command.
  local slow_args=() slow_looks=() look
  if [[ ${mode} == ledger ]]; then
    slow_args=(--recorded)
    mapfile -t slow_looks < <(find coverage/int -name 'slow-alone-*.tsv' 2>/dev/null | sort)
    for look in "${slow_looks[@]}"; do slow_args+=("--alone=${look}"); done
  fi
  mapfile -t slow_reports < <(find coverage/int -name junit.xml 2>/dev/null | sort)
  if [[ ${#slow_reports[@]} -gt 0 ]]; then bun scripts/ci/slow-files.ts junit "${slow_args[@]}" "${slow_reports[@]}" || status=1; fi
}
if [[ ${mode} == "ledger" ]]; then
  judge
  exit "${status}"
fi
if [[ ${mode} == "shards" ]]; then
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
# THE ONE CHROME (config/chrome-pin.json): the pinned build first on PATH for every test below, on a server as on GitHub.
if pinned_chrome="$(bun scripts/ci/pin-chrome.ts)" && [[ -n ${pinned_chrome} ]]; then export PATH="${pinned_chrome}:${PATH}"; fi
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
    # What the job's memory cgroup holds right now (anonymous memory and page cache): the number an 8x16's kill is decided by, where the
    # per-group RSS sums above double-count the pages their Chromes share (scripts/ci/int-memory.ts reads both).
    printf '\tcgroup_mb=%s' "$(awk '{ print int($1 / 1048576) }' "/sys/fs/cgroup${cgroup}/memory.current" 2>/dev/null || echo '?')"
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
if [[ ${mode} == "shards" ]]; then
  # The second look at a slow file happens HERE, on the machine and in the setup (pinned Chrome on PATH, warmed once) that ran it; the
  # ledger job only reads the record, which rides in coverage/int with the reports. It exits 0 unless it cannot write.
  mapfile -t slow_reports < <(find coverage/int -name junit.xml 2>/dev/null | sort)
  if [[ ${#slow_reports[@]} -gt 0 ]]; then
    bun scripts/ci/slow-files.ts record --out="coverage/int/slow-alone-${job}.tsv" "${slow_reports[@]}" || status=1
  fi
  exit "${status}"
fi
judge
exit "${status}"

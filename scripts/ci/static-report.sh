#!/usr/bin/env bash
set -euo pipefail

# What one Static Checks leg did, for the step summary and the log: the seconds and exit code of each part (the results.tsv files
# parallel.sh wrote) and the peak memory of the job's cgroup. Leg b (format, gates; the guards are in leg a) runs on a 4x8 (8 GB): its first
# CI run measured 4.7 GB of anonymous memory (7.3 GB with page cache) and this prints the same numbers on every run. Best effort: a runner without cgroup v2 prints "unknown", never fails.
# Run from the repository root, after `quick.sh --static --job <leg>`. FY_STATIC_LEG names the leg.
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
{
  echo "Static Checks (${FY_STATIC_LEG:-?}): seconds of each part"
  for tsv in coverage/ci/quick/static/results.tsv coverage/ci/quick/static/guards/results.tsv; do
    [[ -f ${tsv} ]] || continue
    tail -n +2 "${tsv}" | awk -F'\t' '{ printf "  %-10s exit %s  %s s\n", $1, $2, $3 }'
  done
  cgroup="$(sed -n 's|^0::||p' /proc/self/cgroup 2>/dev/null || true)"
  peak="" oom=""
  for dir in "/sys/fs/cgroup${cgroup}" /sys/fs/cgroup; do
    if [[ -z ${peak} && -r ${dir}/memory.peak ]]; then peak="$(awk '{ print int($1 / 1048576) }' "${dir}/memory.peak")"; fi
    if [[ -z ${oom} && -r ${dir}/memory.events ]]; then oom="$(awk '$1 == "oom_kill" { print $2 }' "${dir}/memory.events")"; fi
  done
  total="$(awk '$1 == "MemTotal:" { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || true)"
  echo "  peak memory of the job: ${peak:-unknown} MB of ${total:-unknown} MB; oom kills: ${oom:-unknown}"
  # That peak counts the cache of files, which is given back when a program needs the room. This is what the programs held themselves
  # (own-memory.sh, a look every 2 s while the parts ran).
  own="" at=""
  if [[ -r coverage/ci/quick/own-memory.tsv ]]; then IFS=$'\t' read -r own at <coverage/ci/quick/own-memory.tsv || true; fi
  echo "  the programs' own memory, at most: ${own:-unknown} MB${at:+, ${at} s after the start}"
} | tee -a "${summary}"

#!/usr/bin/env bash
set -uo pipefail

# The programs' own memory while a job runs: own-memory.sh <file> <pid>. The peak static-report.sh prints counts the cache of files too,
# which fills whatever is free and is given back, so it stands near the runner's size whether the programs are near it or not. This
# looks every 2 s at the anonymous memory of the job's cgroup, which cannot be given back, and keeps the largest it saw in <file> as
# `<MB>\t<seconds since the start>`. It ends when <pid> does. Best effort: where there is no cgroup v2 it writes nothing and ends 0.
file=${1:?usage: own-memory.sh <file> <pid>}
parent=${2:?usage: own-memory.sh <file> <pid>}
root=${FY_CGROUP_ROOT:-/sys/fs/cgroup}
stat=""
# The same cgroup static-report.sh reads: the job's own, else the root.
for dir in "${root}$(sed -n 's|^0::||p' /proc/self/cgroup 2>/dev/null)" "${root}"; do
  if [[ -r ${dir}/memory.peak && -r ${dir}/memory.stat ]]; then
    stat="${dir}/memory.stat"
    break
  fi
done
[[ -n ${stat} ]] || exit 0
mkdir -p "$(dirname "${file}")"
most=0
while kill -0 "${parent}" 2>/dev/null; do
  now="$(awk '$1 == "anon" { print int($2 / 1048576) }' "${stat}" 2>/dev/null)"
  if [[ ${now} =~ ^[0-9]+$ && ${now} -gt ${most} ]]; then
    most=${now}
    printf '%s\t%s\n' "${most}" "${SECONDS}" >"${file}"
  fi
  sleep "${FY_OWN_MEMORY_EVERY:-2}"
done
exit 0

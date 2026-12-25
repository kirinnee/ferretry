#!/usr/bin/env bash
set -euo pipefail

# THE GROUP RIG: N ferret starts on one tmux server, each counted as "in its own group" or "taken out of it".
#
#   scripts/test/own-tmux/group-rig.sh [--tmux <program>] [--starts 100] [--parallel 8] [--burn 0]
#                                      [--expect fault|clean|none]
#
# WHY. On Debian and Ubuntu the packaged tmux is built with systemd support: it moves every new pane into a
# `tmux-spawn-*.scope` of its own, and about once in 25 starts that lands AFTER the wrapper put the pane into the
# ferret's group (seen on a loaded Ubuntu 24.04, load about 40). That ferret then has no memory limit and cannot be
# ended. A tmux without that support (nix, our own `fyd-tmux`) never does it.
#
# WHAT IT PROVES. With `--tmux /usr/bin/tmux --expect fault` it is the CONTROL: it must find at least one stray, or the
# run says "TEST INVALID" and fails, because a rig that cannot show the fault proves nothing about its cure.
# With `--tmux <our program> --expect clean` every start must be in its own group, and the program must carry no
# libsystemd (`systemd_support=no`). The verdict line starts with `RIG `.
#
# WHAT TO ASK FOR. One control and one clean run must use the SAME settings, and the settings must be hard enough that the
# control shows the fault: measured on a busy Ubuntu 24.04 server, `--starts 400 --parallel 50 --burn 16` gave 4 strays in
# 400 with the packaged tmux 3.4, while `--starts 100 --parallel 10 --burn 8` gave none (the rig then says TEST INVALID).
# A clean run at 100 starts would be clean by luck about 1 time in 3.
#
# Needs Linux with a systemd user manager (`systemd-run --user`). It touches only units and a folder named
# `grouprig-*`, on a tmux socket of its own, and removes them on exit. `--burn N` adds N busy shells that end by
# themselves after two minutes (`timeout`), to load the machine the way a busy test server is.

tmux_program="tmux"
starts=100
parallel=8
burn=0
expect="none"
while [ "$#" -gt 0 ]; do
  case "$1" in
  --tmux)
    tmux_program="${2:?--tmux needs a program}"
    shift 2
    ;;
  --starts)
    starts="${2:?--starts needs a number}"
    shift 2
    ;;
  --parallel)
    parallel="${2:?--parallel needs a number}"
    shift 2
    ;;
  --burn)
    burn="${2:?--burn needs a number}"
    shift 2
    ;;
  --expect)
    expect="${2:?--expect needs fault, clean or none}"
    shift 2
    ;;
  *)
    echo "unknown argument: $1" >&2
    exit 2
    ;;
  esac
done
case "${expect}" in fault | clean | none) ;; *)
  echo "--expect is fault, clean or none" >&2
  exit 2
  ;;
esac
command -v "${tmux_program}" >/dev/null || {
  echo "RIG cannot run: ${tmux_program} is not a program" >&2
  exit 2
}
command -v systemd-run >/dev/null || {
  echo "RIG cannot run: no systemd-run (Linux with a user manager only)" >&2
  exit 2
}
here="$(cd "$(dirname "$0")" && pwd)"

tmux_path="$(command -v "${tmux_program}")"
release="$("${tmux_path}" -V)"
if ldd "${tmux_path}" 2>/dev/null | grep -q libsystemd; then systemd_support=yes; else systemd_support=no; fi

run="$(date +%s)_$$"
work="$(mktemp -d "${TMPDIR:-/tmp}/grouprig.XXXXXX")"
socket="${work}/t.sock"
server_unit="grouprig-server-${run}.scope"

# Every unit this run can have made is named here, so the clean-up ends exactly those and nothing else.
cleanup() {
  "${tmux_path}" -S "${socket}" kill-server >/dev/null 2>&1 || true
  names=("${server_unit}")
  for ((n = 1; n <= starts; n++)); do names+=("grouprig-agent-${run}-${n}.scope"); done
  systemctl --user stop "${names[@]}" >/dev/null 2>&1 || true
  rm -rf "${work}"
}
trap cleanup EXIT

echo "RIG start: ${release} (${tmux_path}) systemd_support=${systemd_support} starts=${starts} parallel=${parallel} burn=${burn} load=$(cut -d' ' -f1-3 /proc/loadavg)"

# The load. Each ends by itself.
for ((n = 1; n <= burn; n++)); do
  timeout 120 sh -c 'while :; do :; done' >/dev/null 2>&1 &
done

# The server, in a scope of its own the way the daemon places it, holding one pane so it stays.
systemd-run --user --scope --quiet --collect "--unit=${server_unit}" -- \
  "${tmux_path}" -S "${socket}" -f /dev/null new-session -d -s keep -- sleep 600

export RIG_TMUX="${tmux_path}" RIG_SOCKET="${socket}" RIG_RUN="${run}" RIG_DIR="${work}" RIG_HOLD=90 RIG_SETTLE=1.5
seq 1 "${starts}" | xargs -P "${parallel}" -I{} "${here}/group-rig-start.sh" {} || true

cat "${work}"/start.* | sort -n >"${work}/all.tsv"
total="$(wc -l <"${work}/all.tsv")"
own="$(awk -F'\t' '$3 == "own"' "${work}/all.tsv" | wc -l)"
stray="$(awk -F'\t' '$3 == "stray"' "${work}/all.tsv" | wc -l)"
failed="$(awk -F'\t' '$3 == "failed"' "${work}/all.tsv" | wc -l)"
later="$(awk -F'\t' '$3 == "stray" && $4 ~ /^grouprig-agent-/' "${work}/all.tsv" | wc -l)"

awk -F'\t' '$3 != "own" { printf "RIG not-own start=%s pid=%s verdict=%s first=%s final=%s\n", $1, $2, $3, $4, $5 }' "${work}/all.tsv"
echo "RIG result: program=${tmux_path} release='${release}' systemd_support=${systemd_support} starts=${total} own=${own} stray=${stray} failed=${failed} moved-after-ours=${later} load-end=$(cut -d' ' -f1-3 /proc/loadavg)"

# The verdict. A start that never ran (failed) is never "clean".
if [ "${total}" -ne "${starts}" ] || [ "${failed}" -ne 0 ]; then
  echo "RIG FAIL: ${failed} start(s) failed and $((starts - total)) left no record, so nothing is proven"
  exit 1
fi
case "${expect}" in
fault)
  if [ "${stray}" -eq 0 ]; then
    echo "RIG TEST INVALID: the control found no stray in ${starts} starts, so this run cannot show a cure (more --starts, more --burn, or a tmux with systemd support)"
    exit 1
  fi
  echo "RIG OK (control): the fault shows, ${stray} of ${starts} starts were taken out of their group"
  ;;
clean)
  if [ "${stray}" -ne 0 ]; then
    echo "RIG FAIL: ${stray} of ${starts} starts were outside their group"
    exit 1
  fi
  echo "RIG OK: ${own} of ${starts} starts in their own group"
  ;;
none) echo "RIG done: ${own} of ${starts} in their own group, ${stray} outside" ;;
esac

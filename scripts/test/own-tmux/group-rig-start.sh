#!/usr/bin/env bash
set -euo pipefail

# ONE ferret start of the group rig (scripts/test/own-tmux/group-rig.sh runs it N times, a few at once).
#
#   group-rig-start.sh <index>
#
# Environment (all set by the driver): RIG_TMUX (program), RIG_SOCKET, RIG_RUN, RIG_DIR, RIG_HOLD, RIG_SETTLE.
#
# It does what a ferret start does: ONE tmux server holds many panes, and each pane runs the wrapper that puts
# the process into the ferret's own slice (`systemd-run --user --scope --unit=… --slice=…`, the argv shape of
# `agentScopeCommand`). Then it reads which control group the pane's process is in right after the start, and once
# more after RIG_SETTLE seconds. Only the second reading is the verdict: tmux built with systemd support moves the
# pane into a `tmux-spawn-*.scope` of its own and can do so AFTER our wrapper did.

index="${1:?index}"
unit="grouprig-agent-${RIG_RUN}-${index}.scope"
slice="grouprig_${RIG_RUN}_${index}.slice"

pane_pid="$("${RIG_TMUX}" -S "${RIG_SOCKET}" new-session -d -P -F '#{pane_pid}' -s "f${index}" -- \
  systemd-run --user --scope --quiet --collect "--unit=${unit}" "--slice=${slice}" \
  --property=MemoryMax=256M --property=TasksMax=64 -- sleep "${RIG_HOLD}")"

first="$(cat "/proc/${pane_pid}/cgroup" 2>/dev/null || echo gone)"
sleep "${RIG_SETTLE}"
final="$(cat "/proc/${pane_pid}/cgroup" 2>/dev/null || echo gone)"

case "${final}" in
*"/${unit}") verdict=own ;;
gone) verdict=failed ;;
*) verdict=stray ;;
esac

printf '%s\t%s\t%s\t%s\t%s\n' "${index}" "${pane_pid}" "${verdict}" "${first##*/}" "${final##*/}" >"${RIG_DIR}/start.${index}"

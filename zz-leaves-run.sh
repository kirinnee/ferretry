#!/usr/bin/env bash
set -u
export XDG_RUNTIME_DIR=/run/user/$(id -u)
if [ "${1:-}" = in ]; then
  # Inside the run's own scope: everything goes to "rest", each voice process gets a group of its own (made by the walk).
  G=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)
  mkdir "$G/rest" && for p in $(cat "$G/cgroup.procs"); do echo "$p" >"$G/rest/cgroup.procs" 2>/dev/null; done
  echo +memory >"$G/cgroup.subtree_control" && echo "LEAVES|cgroup ready: $(cat "$G/cgroup.subtree_control")" || echo "LEAVES|WRONG no memory group"
  export RIG_GROUP=$G; shift
  if [ "${1:-}" = dry ]; then
    mkdir "$G/voice0"; bun -e 'const b = Buffer.alloc(200e6, 1); await Bun.sleep(3000); console.log(b.length)' & p=$!; echo $p >"$G/voice0/cgroup.procs"; sleep 2
    echo "LEAVES|dry current $(cat "$G/voice0/memory.current") peak $(cat "$G/voice0/memory.peak") $(grep -E '^(anon|file|file_mapped) ' "$G/voice0/memory.stat" | tr '\n' ' ')"; wait $p; exit 0
  fi
  exec bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-leaves.realworld.test.ts
fi
[ "${1:-}" = dry ] || COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
export RIG_IDLE_FILE=/tmp/fy-leaves-idle.$$ RIG_LABEL=leaves FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline
systemd-run --user --scope --quiet -p Delegate=yes -p RuntimeMaxSec=1200 bash "$0" in "${1:-}" 2>&1 | grep -aE "^LEAVES\||\(pass\)|\(fail\)|error:|ailed" | cut -c1-1800

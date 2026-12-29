#!/usr/bin/env bash
# Throwaway rig: 4 against 8 threads for the reply voice, first sound and highest memory, and the very first call with the lock in.
set -u
echo "M|start load $(cut -d' ' -f1-3 /proc/loadavg) cores $(nproc)"
R=packages/plugins/voice/tests/realworld/voice-first-sound/run.sh
for round in 1 2; do
  for th in 8 4; do
    echo "M|free threads=$th round=$round"; bash $R 0-31 32 t$th-r$round RIG_REPLY_THREADS=$th RIG_CELLS=w6 RIG_N=10 2>&1 | cut -c1-400
  done
done
for th in 8 4; do echo "M|pinned to 4 processors threads=$th"; bash $R 0-3 4 p$th RIG_REPLY_THREADS=$th RIG_CELLS=w6 RIG_N=8 2>&1 | cut -c1-400; done
C=packages/plugins/voice/daemon/lib/reply/catalog.ts
cp $C /tmp/ranee-catalog.$$
for th in 8 4; do
  cp /tmp/ranee-catalog.$$ $C
  sed -i "s/^  return Math.max(1, Math.min(8, available - 1, wanted));/  return Math.max(1, Math.min($th, available - 1, wanted));/" $C
  echo "M|first call, reply threads at most $th: $(grep -c "Math.min($th, available" $C) line"
  COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
  for n in 1 2; do env RIG_LABEL=t$th-$n RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-first2.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(pass\)|\(fail\)|rror: |Cannot|not found" | cut -c1-900 | fold -w 240; done
done
cp /tmp/ranee-catalog.$$ $C
# Cornelius' order: speech installed, the lock's download still open (held 30 s), the reply voice installed and proved, the call at once.
H=packages/plugins/voice/daemon/adapters/voice-host-client.ts
sed -i 's/^          return await this.putFile(file, chunks);/          const done = await this.putFile(file, chunks); if (file.bytes === 40_257_283) await new Promise(resolve => setTimeout(resolve, 30_000)); return done;/' $H
echo "M|worst order, the lock's download held open: $(grep -c 40_257_283 $H) line"
COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1
for n in 1 2; do env RIG_LABEL=open-$n RIG_BOTH=1 RIG_WAIT_REPLY=1 RIG_SHORT=1 RIG_ORDER=1 RIG_IDLE_FILE=/tmp/fy-first-idle.$$ FY_VOICE_E2E_FYD=$PWD/dist/bin/fyd-linux-x64-baseline bun test --config=bunfig.realworld.toml --timeout 6000000 packages/app/tests/realworld/zz-voice-first2.realworld.test.ts 2>&1 | grep -aE "^FIRST\||\(pass\)|\(fail\)|rror: |Cannot|not found" | cut -c1-900 | fold -w 240; done
echo "M|end load $(cut -d' ' -f1-3 /proc/loadavg)"

#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-4 website picture tests (six files) on a test server, three at a time.
# Usage (from anywhere): zz-site-r5-run.sh <out dir> [only: part of a piece name, or empty]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
A=packages/plugins/agenda/tests/integration/app
B=packages/plugins/board/tests/integration/app
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif)"
one() {
  f=$1; n=$(basename "$f" .visual.test.ts)
  bun test --config=bunfig.int.toml --timeout 240000 "$f" > "$out/log-$n.txt" 2>&1
  echo "=== $f exit $?"
  cut -c1-1700 "$out/log-$n.txt" | tail -36
}
for f in $A/zz-site-r5-inbox.visual.test.ts $A/zz-site-r5-open.visual.test.ts $A/zz-site-r5-topics.visual.test.ts; do one "$f" & done
wait
for f in $B/zz-site-r5-board.visual.test.ts $B/zz-site-r5-boardphone.visual.test.ts $B/zz-site-r5-plan.visual.test.ts; do one "$f" & done
wait
echo MEASURE
cut -c1-3400 "$out/measure.txt" 2>/dev/null
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

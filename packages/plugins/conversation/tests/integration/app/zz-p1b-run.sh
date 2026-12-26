#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-6 Paint picture test (part 1, scenes 2 to 4: helper p1b) on a test server.
# Usage (from anywhere): zz-p1b-run.sh <out dir> [only: diff,chart,voice ; empty = all]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif | cut -c1-80)"
f=packages/plugins/conversation/tests/integration/app/zz-p1b-paint.visual.test.ts
bun test --config=bunfig.int.toml --timeout 240000 "$f" > "$out/log-zz-p1b-paint.txt" 2>&1
echo "=== $f exit $?"
grep -v '^[[:space:]]*at ' "$out/log-zz-p1b-paint.txt" | cut -c1-900 | tail -60
echo MEASURE
cut -c1-3000 "$out/measure.txt" 2>/dev/null
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

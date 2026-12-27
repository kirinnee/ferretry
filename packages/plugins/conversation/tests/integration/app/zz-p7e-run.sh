#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-9 part 7 Paint picture test on a test server.
# Usage (from anywhere): zz-p7e-run.sh <out dir> [only: lap,ph ; empty = all]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif | cut -c1-80)"
f=packages/plugins/conversation/tests/integration/app/zz-p7e.visual.test.ts
bun test --config=bunfig.int.toml --timeout 580000 "$f" > "$out/log-zz-p7e.txt" 2>&1
echo "=== $f exit $?"
grep -v '^[[:space:]]*at ' "$out/log-zz-p7e.txt" | cut -c1-700 | tail -60
echo MEASURE
grep -E '^(PAGE|WORDS|SHEET|NAV|MACHINE|SIZE|BUILT|BUILD FAILED|SETTLE|WAIT|DIAG|CLOCK)' "$out/measure.txt" 2>/dev/null | cut -c1-1500
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

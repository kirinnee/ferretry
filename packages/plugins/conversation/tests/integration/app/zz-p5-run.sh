#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-9 part 5 "every minute, every token, every dollar" Paint picture test on a test server.
# Usage (from anywhere): zz-p5-run.sh <out dir> [only: plans,cost,runs,time ; empty = all]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif | cut -c1-80)"
f=packages/plugins/conversation/tests/integration/app/zz-p5.visual.test.ts
bun test --config=bunfig.int.toml --timeout 300000 "$f" > "$out/log-zz-p5.txt" 2>&1
echo "=== $f exit $?"
grep -v '^[[:space:]]*at ' "$out/log-zz-p5.txt" | cut -c1-900 | tail -70
echo MEASURE
grep -E '^(BUILT|SERVED|CLOCK|PREPARE|CLEAN|REOPEN|SPARE|SIZE|LIST|PAGE|JEV)' "$out/measure.txt" 2>/dev/null | cut -c1-1500
echo TITLES
grep -E '^TITLES' "$out/measure.txt" 2>/dev/null | cut -c1-900
echo WORDS
grep -E '^WORDS' "$out/measure.txt" 2>/dev/null | cut -c1-1800
echo FONTS
grep -E '^FONTS' "$out/measure.txt" 2>/dev/null | cut -c1-900
echo LOOKS
grep -A3 '^LOOK' "$out/measure.txt" 2>/dev/null | grep -E 'root style|body font' | cut -c1-200 | sort | uniq -c
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

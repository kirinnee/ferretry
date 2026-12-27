#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-9 part-8 ("plans, tasks and decisions") Paint picture test on a test server.
# Usage (from anywhere): zz-p9f-run.sh <out dir> [only: lap,ph,fit,side ; empty = all] [scenes: inbox,ask,tasks,plan ; empty = all]
out=$1; only=${2:-}; scenes=${3:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only" FY_SCENES="$scenes"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif | cut -c1-80)"
f=packages/plugins/conversation/tests/integration/app/zz-p9f.visual.test.ts
bun test --config=bunfig.int.toml --timeout 280000 "$f" > "$out/log-zz-p9f.txt" 2>&1
echo "=== $f exit $?"
grep -v '^[[:space:]]*at ' "$out/log-zz-p9f.txt" | cut -c1-700 | tail -30
echo MEASURE
grep -E '^(PAGE-STATE|LIST|HEADS|PAGE|SIZE|FIT|PHONE|PRESS|FIT|ERRORS|BUILD|SETTLE)' "$out/measure.txt" 2>/dev/null | cut -c1-520
echo ROWS
grep -E '^(ROWS|NEEDS-YOU)' "$out/measure.txt" 2>/dev/null | cut -c1-900
echo SCENE-ROWS
grep -E '^(INBOX|ASK|TASKS|PLAN|OVERLAYS)' "$out/measure.txt" 2>/dev/null | cut -c1-1100
echo SEEN
grep -E '^SEEN ' "$out/measure.txt" 2>/dev/null | cut -c1-900
echo SEEN-LIST
grep -E '^SEEN-LIST' "$out/measure.txt" 2>/dev/null | cut -c1-1500
echo LOOKS
grep -A3 '^LOOK' "$out/measure.txt" 2>/dev/null | grep -E 'root style|body font' | cut -c1-200 | sort | uniq -c
echo SMALLEST
grep -E '^SMALLEST' "$out/measure.txt" 2>/dev/null | cut -c1-600
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

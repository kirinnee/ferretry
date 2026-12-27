#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-9 "part 3" Paint picture test on a test server.
# Usage (from anywhere): zz-p3-run.sh <out dir> [only: a comma list of terminal,browser,connection,network,typing,lap,ph ; empty = all]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif | cut -c1-80)"
echo "GLYPH 23bf [$(fc-list ':charset=23bf' family | head -2 | tr '\n' ';')] 276f [$(fc-list ':charset=276f' family | head -2 | tr '\n' ';')] 2570 [$(fc-list ':charset=2570' family | head -2 | tr '\n' ';')]"
f=packages/plugins/conversation/tests/integration/app/zz-p3.visual.test.ts
bun test --config=bunfig.int.toml --timeout 300000 "$f" > "$out/log-zz-p3.txt" 2>&1
echo "=== $f exit $?"
grep -v '^[[:space:]]*at ' "$out/log-zz-p3.txt" | cut -c1-900 | tail -70
echo MEASURE
grep -v -E '^LOOK|^ROWS|^SMALLEST|^SIZE' "$out/measure.txt" 2>/dev/null | cut -c1-1700
echo ROWS
grep -E '^ROWS|^SMALLEST|^SIZE' "$out/measure.txt" 2>/dev/null | cut -c1-1200
echo LOOKS
grep -A3 '^LOOK' "$out/measure.txt" 2>/dev/null | grep -E 'root style|body font' | cut -c1-200 | sort | uniq -c
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

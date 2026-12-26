#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-4d website picture test (segment 6, the plugin approvals card) on a test server.
# Usage (from anywhere): zz-site-r6-run.sh <out dir> [only: part of a piece name, or empty]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif)"
f=packages/plugins/agenda/tests/integration/app/zz-site-r6-inbox.visual.test.ts
bun test --config=bunfig.int.toml --timeout 240000 "$f" > "$out/log-zz-site-r6-inbox.txt" 2>&1
echo "=== $f exit $?"
cut -c1-1500 "$out/log-zz-site-r6-inbox.txt" | tail -40
echo MEASURE
cut -c1-3800 "$out/measure.txt" 2>/dev/null
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

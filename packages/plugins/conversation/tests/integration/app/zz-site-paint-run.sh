#!/usr/bin/env bash
# THROWAWAY (never merged): runs the round-6 Paint picture test on a test server.
# Usage (from anywhere): zz-site-paint-run.sh <out dir> [only: s1,s1bare,voice,realapp ; empty = all]
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_BROWSER_LOOPBACK_ONLY=1 FY_SITE_ONLY="$only"
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
echo "FONT $(fc-match sans-serif | cut -c1-80)"
f=packages/plugins/conversation/tests/integration/app/zz-site-paint.visual.test.ts
bun test --config=bunfig.int.toml --timeout 240000 "$f" > "$out/log-zz-site-paint.txt" 2>&1
echo "=== $f exit $?"
grep -v '^[[:space:]]*at ' "$out/log-zz-site-paint.txt" | cut -c1-900 | tail -70
echo MEASURE
cut -c1-3600 "$out/measure.txt" 2>/dev/null
echo PICTURES
ls -la "$out" | awk '{print $5, $9}'

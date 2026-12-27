#!/usr/bin/env bash
out=$1; only=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
cd "$root" || exit 2
mkdir -p "$out"
export FY_TRIAL_DIR="$out" FY_SITE_ONLY="$only" FY_BROWSER_LOOPBACK_ONLY=1
export FONTCONFIG_FILE=/home/kirin/.config/fontconfig/inter-full.conf
f=packages/app/tests/integration/zz-landing-sheet.visual.test.ts
bun test --config=bunfig.int.toml --timeout 880000 "$f" > "$out/log.txt" 2>&1
echo "=== exit $?"
tail -30 "$out/log.txt" | cut -c1-300
cat "$out/sheet.txt" 2>/dev/null | head -150
ls "$out" | head -50

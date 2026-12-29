#!/usr/bin/env bash
# Throwaway rig: private memory of a plugin child at rest, the whole registry loaded or only the names.
set -u
F=packages/core/kernel/host/plugin-child.ts
build() { COMPILE_TARGETS=linux-x64-baseline COMPILE_OUTDIR=dist/bin scripts/release/compile.sh 2>&1 | tail -1; }
rest() { # <label> <program>
  local label="$1" prog="$2" n
  for n in 1 2 3; do
    mkfifo /tmp/ranee-fifo.$$; sleep 25 > /tmp/ranee-fifo.$$ & local hold=$!
    dist/bin/fyd-linux-x64-baseline --plugin-child "$prog" < /tmp/ranee-fifo.$$ > /dev/null 2> /tmp/ranee-child-err.$$ 3> /dev/null & local pid=$!
    sleep 6; echo "C|$label|$prog|$n|6s $(grep -E 'RssAnon' /proc/$pid/status 2>/dev/null | tr -s '\t ' ' ') peak $(grep VmHWM /proc/$pid/status 2>/dev/null | tr -s '\t ' ' ')"
    sleep 12; echo "C|$label|$prog|$n|18s $(grep -E 'RssAnon' /proc/$pid/status 2>/dev/null | tr -s '\t ' ' ') $(head -c 160 /tmp/ranee-child-err.$$)"
    wait $hold; wait $pid; echo "C|$label|$prog|$n|end $?"; rm -f /tmp/ranee-fifo.$$
  done
}
build; ls -l dist/bin/fyd-linux-x64-baseline | awk '{print "C|size "$5}'; rest whole voice-host; rest whole mcp-wrapper
bun -e '
const f = "packages/core/kernel/host/plugin-child.ts"; let t = await Bun.file(f).text();
const a = t.indexOf("  // A LITERAL path"), b = t.indexOf("  // Beside the entry, flat");
if (a < 0 || b < a) throw new Error("cut");
t = t.slice(0, a) + "  if (![\"voice-host\", \"mcp-wrapper\"].includes(stem)) return refuse(stem);\n" + t.slice(b);
await Bun.write(f, t);'
git diff --stat; build; rest names voice-host; rest names mcp-wrapper

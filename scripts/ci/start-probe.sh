#!/usr/bin/env bash
set -uo pipefail
# A throwaway look at one test file. It prints that file's own output and bare counts, nothing of the machine.
file=./packages/cli/tests/integration/helper-tools-real-daemon.test.ts
export FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off
bun install --frozen-lockfile >/dev/null 2>&1 || echo "install failed"
shape='const all = (process.env.PATH ?? "").split(":"); const whole = f => f.startsWith("/") && !f.replace(/\/+$/, "").split("/").slice(1).some(s => s === "" || s === "." || s === "..");
console.log("SHAPE entries", all.length, "unique", new Set(all).size, "empty", all.filter(f => f === "").length, "relative", all.filter(f => f !== "" && !f.startsWith("/")).length, "odd", all.filter(f => f.startsWith("/") && !whole(f)).length);'
./scripts/test/swept.sh bun -e "${shape}"
look() {
  echo "######## $1"
  timeout 400 ./scripts/test/swept.sh bun test --config=bunfig.int.toml --timeout 120000 "${file}" 2>&1
  echo "######## $1: exit $?"
}
look "cured, once"
look "cured, twice"
harness=packages/plugins/claude-code/daemon/lib/harness/launch.ts
sed -i "s/CLAUDE_HELPER_TOOLS: readonly string\[\] = .*/CLAUDE_HELPER_TOOLS: readonly string[] = [];/" "${harness}"
git diff --stat | tail -1
look "RED WANTED, no helper tool refused"
git checkout -q -- "${harness}"
sed -i "s/const light = withLightStart(.*/const light = { ...CLAUDE_KEPT_CHATS, ...own };/" "${harness}"
git diff --stat | tail -1
look "RED WANTED, no light list"
git checkout -q -- "${harness}"
git checkout -q -- packages && sed -i "s/^ *\.filter(folder => folder.startsWith.*$//; s/^ *\.map(normalize),$//" packages/cli/tests/integration/support/real-daemon.ts
git diff --stat | tail -1
look "RED WANTED, the path as it is"
exit 0

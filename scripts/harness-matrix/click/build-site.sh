#!/usr/bin/env bash
# build-site.sh [kind] — build the REAL app of THIS checkout (vite build + the real release signer, a throwaway key) and write the
# signed files under ${HM_SITES:-$HOME/hm/sites}/<HEAD sha>-<kind>/, for `steps/s1-click.ts` to serve. kind: normal (default) | test.
# Run it in a fresh checkout through remote.sh (it needs node_modules). `test` builds for the preview origin (FY_HOSTED_APP_ORIGIN).
set -euo pipefail
kind=${1:-normal}
sha=$(git rev-parse HEAD)
out=${HM_SITES:-$HOME/hm/sites}/$sha-$kind
if [ -f "$out/index.html" ] && [ "$(cat "$out/BUILT-FROM-SHA" 2>/dev/null || true)" = "$sha" ]; then
  echo "have site $kind of $sha"
  exit 0
fi
case "$kind" in
test) export FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev ;;
normal) ;;
*)
  echo "unknown kind $kind" >&2
  exit 2
  ;;
esac
rm -rf "$out.part"
mkdir -p "$out.part"
started=$(date +%s)
cat >./hm-build-site.ts <<'TS'
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, sep } from "node:path";
import { releaseKey, run, signedRelease } from "./packages/app/tests/support/browser/signed-release.ts";
const work = mkdtempSync(join(tmpdir(), "hm-site-"));
const dist = join(work, "dist");
run(["bun", "run", "build:fy-render-shell"], process.cwd() + "/packages/app");
const built = Bun.spawnSync(["bunx", "vite", "build", "--outDir", dist, "--emptyOutDir"], { cwd: process.cwd() + "/packages/app", env: { ...process.env, NODE_ENV: "production", FY_RELAY_DIRECTORY_ORIGIN: "off" }, stdout: "pipe", stderr: "pipe" });
if (built.exitCode !== 0) throw new Error("vite build failed:\n" + built.stdout.toString() + built.stderr.toString());
const source = new Map<string, Uint8Array>();
for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = relative(dist, join(entry.parentPath, entry.name)).split(sep).join("/");
  if (["release-manifest.json", "release-manifest.sig", "sw.verified.js"].includes(path)) continue;
  source.set(path, new Uint8Array(readFileSync(join(dist, path))));
}
const key = await releaseKey(work, "trusted");
const files = await signedRelease({ directory: work, name: "site", files: source, identity: { commit: "b4d0001", sequence: 1 }, key });
const site = { files, releaseBytes: [...files.values()].reduce((n, b) => n + b.length, 0) };
for (const [path, bytes] of site.files) {
  const target = join(process.env.HM_SITE_OUT ?? '', path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}
console.log('site files', site.files.size, 'bytes', site.releaseBytes);
TS
HM_SITE_OUT="$out.part" bun ./hm-build-site.ts
rm -f ./hm-build-site.ts
printf '%s\n' "$sha" >"$out.part/BUILT-FROM-SHA"
# the origin this checkout serves its hosted app from (the default of the build): the click answers for THAT name
grep -oE "DEFAULT_HOSTED_APP_ORIGIN = '[^']+'" packages/core/kernel/contract/hosted-app.ts | grep -oE "https://[a-z0-9.-]+" | head -1 >"$out.part/HOSTED-ORIGIN" || true
rm -rf "$out"
mv "$out.part" "$out"
echo "built site $kind of $sha in $(($(date +%s) - started)) s into $out"

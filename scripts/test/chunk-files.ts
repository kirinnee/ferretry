#!/usr/bin/env bun
/**
 * Splits one integration group's files into CHUNKS that `scripts/ci/test.sh` runs one after another, each in a fresh
 * `bun test` process (its own runner heap and its own shared Chromium).
 *
 * Usage: `chunk-files.ts <max-files> <file>...`. Prints one line per file: `<chunk> <file>`, chunks from 0.
 *
 * WHY. Run 47517863279 (PR 2841) put six long-lived runners on one 16 GB machine; the low point was 230 MB and the
 * kernel's OOM killer took the biggest one, which ended its whole shard (every later file of it never ran). A chunk ends
 * with its own process, so its heap and its Chromium are given back, and a kill or a FILE TIMEOUT costs one chunk.
 *
 * A PACKAGE STAYS WHOLE, for the reason `partition-files.ts` gives: coverage-ledger.sh passes a source only when ONE run
 * covers it to 100%, and a package's adapters are covered by that package's own tests. So a chunk may exceed
 * `<max-files>` when one package alone does. `packages/app` is the exception: it has no `adapters/` (the only sources
 * the integration ledger judges) and its files already span every group, so each of its files is a unit of its own.
 *
 * Units are taken in path order and packed into the current chunk while it stays within `<max-files>`, so the split is
 * the same on every run and a file's chunk changes only when files are added before it.
 */
const [maxArg, ...files] = process.argv.slice(2);
const max = Number(maxArg);
if (!Number.isInteger(max) || max < 1) {
  console.error('usage: chunk-files.ts <max-files> <file>...');
  process.exit(2);
}

/** The unit a chunk keeps whole: `packages/<core|plugins>/<name>`, `packages/<name>`, or the file itself for the app. */
const unitOf = (file: string): string => {
  const path = file.replace(/^\.\//u, '');
  if (path.startsWith('packages/app/')) return path;
  return /^(packages\/(?:core|plugins)\/[^/]+|packages\/[^/]+)\//u.exec(path)?.[1] ?? path;
};

const units = new Map<string, string[]>();
for (const file of [...files].sort()) {
  const unit = unitOf(file);
  units.set(unit, [...(units.get(unit) ?? []), file]);
}

let chunk = 0;
let size = 0;
for (const members of units.values()) {
  if (size > 0 && size + members.length > max) {
    chunk += 1;
    size = 0;
  }
  for (const file of members) console.log(`${String(chunk)} ${file}`);
  size += members.length;
}

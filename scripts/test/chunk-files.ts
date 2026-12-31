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
 * `<max-files>` when one package alone does. `packages/core/ferrets` and `packages/plugins/board` are split inside
 * (`ferretsUnitOf` and `boardUnitOf` say how and why), and `packages/app` is the exception: it has no `adapters/` (the only sources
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

const ferretsTests = 'packages/core/ferrets/tests/integration/';

/**
 * `daemon/ferrets/` files each boot a daemon and keep about 0.28 GB of heap in the process (measured: 16 files, 4.4 GB; the
 * 80 session files together, 2.4 GB), so each counts as this many files toward a chunk's size and a chunk holds a few.
 */
const ferretsHeavy = 'packages/core/ferrets/tests/integration/daemon/ferrets/';
const ferretsHeavyWeight = 5;

/**
 * `packages/core/ferrets` is the one package split INSIDE (measured on the test servers with `/usr/bin/time -v`, every
 * file loaded in ONE process peaked at 5.4 GB on CI: the heap is not given back between files, so it grows with the
 * file count, and a 16 GB runner that also runs other groups killed it, exit 137, in trains 14 and 15). Each unit
 * below is what the coverage ledger needs together (it judges an `adapters/` file only when ONE chunk covers it to
 * 100%); a file in no unit of its own covers no adapter by itself, so it may sit in any chunk:
 *  - `daemon/session/**` and the files straight under `daemon/` are one unit: `storage/session-storage.ts` and
 *    `storage/keyed-serial-executor.ts` reach 100% only with both (80 files, 2.4 GB measured);
 *  - the other `daemon/<dir>/` folders (moves, worktrees, git, causes, ...) are one unit with the exception below;
 *  - `daemon/ferrets/` and `app/` (the Chromium tests) cover no adapter that another unit does not: one file each;
 *  - cli, tail, contract and the files at the root are one unit (they cover the cli and tail adapters).
 */
const ferretsUnitOf = (path: string): string | undefined => {
  if (!path.startsWith(ferretsTests)) return undefined;
  const rest = path.slice(ferretsTests.length);
  if (rest.startsWith('app/') || rest.startsWith('daemon/ferrets/')) return path;
  if (!rest.startsWith('daemon/')) return 'packages/core/ferrets/tests/integration/rest';
  const inDaemon = rest.slice('daemon/'.length);
  if (inDaemon.startsWith('session/') || !inDaemon.includes('/'))
    return 'packages/core/ferrets/tests/integration/daemon/session';
  return 'packages/core/ferrets/tests/integration/daemon/adapters';
};

const boardTests = 'packages/plugins/board/tests/integration/';

/** The files under `board/` that cover lines of an adapter which only the files under `daemon/` cover to the end. */
const boardWithDaemon: ReadonlySet<string> = new Set(
  [
    'design-asks',
    'family-gone',
    'own-voice',
    'spec-adapters',
    'spec-real-asks',
    'task-join-store',
    'topic-tree-rows',
  ].map(name => `${boardTests}board/${name}.test.ts`),
);

/**
 * `packages/plugins/board` is split inside too: its 131 files in ONE process stood at 11 GB on a 16 GB runner, and the kernel
 * killed it (exit 137). Measured file by file with coverage, each adapter is covered to 100% inside one of these three units:
 *  - `daemon/` with the seven files of `board/` named above: eight adapters (the task store, the messages, the asks for a plan
 *    and a design, the merge records, ...) reach 100% only with both;
 *  - the other files of `board/`;
 *  - cli, projects, notices, app and the files at the root.
 * A new file that alone covers the last line of an adapter in another unit makes the ledger red, and names the adapter: put it
 * into that adapter's folder, or name it above.
 */
const boardUnitOf = (path: string): string | undefined => {
  if (!path.startsWith(boardTests)) return undefined;
  const folder = path.slice(boardTests.length).split('/')[0];
  if (folder === 'daemon' || boardWithDaemon.has(path)) return `${boardTests}daemon`;
  return folder === 'board' ? `${boardTests}board` : `${boardTests}rest`;
};

/** The unit a chunk keeps whole: `packages/<core|plugins>/<name>`, `packages/<name>`, or the file itself for the app. */
const unitOf = (file: string): string => {
  const path = file.replace(/^\.\//u, '');
  if (path.startsWith('packages/app/')) return path;
  const ferrets = ferretsUnitOf(path);
  if (ferrets !== undefined) return ferrets;
  const board = boardUnitOf(path);
  if (board !== undefined) return board;
  return /^(packages\/(?:core|plugins)\/[^/]+|packages\/[^/]+)\//u.exec(path)?.[1] ?? path;
};

const units = new Map<string, string[]>();
for (const file of [...files].sort()) {
  const unit = unitOf(file);
  units.set(unit, [...(units.get(unit) ?? []), file]);
}

let chunk = 0;
let size = 0;
let inFerrets = false;
for (const [unit, members] of units) {
  const cost = members.length * (unit.startsWith(ferretsHeavy) ? ferretsHeavyWeight : 1);
  // A ferrets chunk never shares a process with another package, and no other package's chunk is moved by it: every
  // switch between ferrets and the rest starts a fresh chunk, so the ferrets units pack exactly as if they were alone and
  // the rest pack exactly as they did when ferrets was one unit bigger than any chunk (an app visual process stays its own).
  const isFerrets = unit.startsWith(ferretsTests);
  if (size > 0 && (isFerrets !== inFerrets || size + cost > max)) {
    chunk += 1;
    size = 0;
  }
  for (const file of members) console.log(`${String(chunk)} ${file}`);
  size += cost;
  inFerrets = isFerrets;
}

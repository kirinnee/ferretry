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

/**
 * The files under `daemon/` that an adapter needs to reach 100%, in one process with `board/`. Picked by measure: each file run
 * alone with coverage and with its peak memory, the light ones first.
 */
const boardNeeds: ReadonlySet<string> = new Set(
  [
    'adapter-gaps',
    'asks-ferrets',
    'board-find',
    'board-retention',
    'board-sqlite-fix1',
    'board-store-ledger',
    'board-store-write-creates',
    'conversation-adapters',
    'design-past-the-end',
    'dropped-asks',
    'home-link',
    'lead-moves',
    'no-review',
    'not-shown',
    'older-topic',
    'owner-said',
    'silent-thread',
    'store-adapters',
    'task-join',
  ].map(name => `${boardTests}daemon/${name}.test.ts`),
);

/** A `daemon/` file of the board boots a whole daemon and leaves up to 1.5 GB behind (54 files: 25 GB in all), so 8 make a chunk. */
const boardHeavy = `${boardTests}daemon/`;
const boardHeavyWeight = 5;

/**
 * `packages/plugins/board` is split inside too: its 131 files in ONE process climbed evenly to 12.9 GB, and the kernel killed it
 * on a 16 GB runner (exit 137). A cut by folder does not help: `daemon/` alone still climbed to 12.4 GB. The units:
 *  - `board/` with the files of `daemon/` named above, which its adapters need;
 *  - every other file of `daemon/` for itself: it covers no adapter that is not whole without it;
 *  - cli, projects, notices, app and the files at the root.
 * When a new test alone covers the last line of an adapter, the ledger is red and names the adapter: add the test's name above.
 */
const boardUnitOf = (path: string): string | undefined => {
  if (!path.startsWith(boardTests)) return undefined;
  if (path.startsWith(boardHeavy) && !boardNeeds.has(path)) return path;
  return path.startsWith(`${boardTests}board/`) || boardNeeds.has(path) ? `${boardTests}board` : `${boardTests}rest`;
};

const weightOf = (unit: string): number => {
  if (unit.startsWith(ferretsHeavy)) return ferretsHeavyWeight;
  return unit.startsWith(boardHeavy) ? boardHeavyWeight : 1;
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
  const cost = members.length * weightOf(unit);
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

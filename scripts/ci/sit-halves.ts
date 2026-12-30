#!/usr/bin/env bun
/**
 * THE SIT TIER IN THREE PARTS (a, b, c; the file and its words keep the old name, "halves"). SIT (every `packages/**\/tests/sit/*.test.ts(x)`: the black-box tests of the SHIPPED binaries) is one bun process
 * that runs its files one after another, ~225-235 s on a 2x4 (GitHub's own numbers of three rounds). CI runs it as three jobs, `SIT (a)`, `SIT (b)`
 * and `SIT (c)`, each one third of the seconds, so the chain is a third long instead of the whole (two parts had reached the limit of 15 minutes: 14:50 with the pair of 64, and SIT (b) was cut at 15:06 on 62).
 *
 *   sit-halves.ts <a|b|c>     the files of that half, one `./path` per line (what `test.sh sit <half>` runs)
 *   sit-halves.ts <a|b|c>-tail   the files of that half that run EACH IN A PROCESS OF ITS OWN (ISOLATED), after the first process; `<a|b>` then prints the others
 *   sit-halves.ts list      every SIT file, one `./path` per line (what a whole-tier run, `test.sh sit`, runs)
 *   sit-halves.ts check     the halves together are exactly the list and share no file; exit 1 and say which, if not
 *
 * THE DEAL: longest file first, each to the lighter half so far (ties: half a), on the measured seconds in config/sit-seconds.tsv (the
 * per-file wall time in GitHub's logs, the mean of three green train rounds). The same input gives every job the same answer, so no
 * file list lives in a config file. A file with no row weighs the table's MEAN row (a new file is counted, never free).
 * A SIT file is one under a `/tests/sit/` folder that Bun takes as a test file: `.test`, `_test`, `.spec` or `_spec` before any of js, jsx,
 * ts, tsx, mjs, cjs, mts, cts. `sit-halves.test.ts` proves that Bun, with the SIT bunfig, would collect no other file, so no file can fall
 * out of both halves.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const HALVES = ['a', 'b', 'c'] as const;
type Half = (typeof HALVES)[number];
export const TABLE = 'config/sit-seconds.tsv';
export const HEAVY_TABLE = 'config/sit-heavy.tsv';

/** The files named in `config/sit-heavy.tsv` (first column of every non-comment line). */
export const parseHeavy = (text: string): string[] =>
  text
    .split('\n')
    .filter(line => line.trim() !== '' && !line.startsWith('#'))
    .map(line => line.split('\t')[0]!);

/**
 * THE FILES THAT RUN IN A PROCESS OF THEIR OWN. These two boot TWO compiled daemons at once and move several 1 MB chunks between them
 * (run 51437007957, train 24j: SIT (b) was `Killed`, exit 137, at the start of `import.sit` on a 4 GB runner, after the children and the RAM-backed
 * test homes of the 22 files before it). Each half still deals them (the seconds stay counted), but `test.sh sit <half>` runs each of them in a process of its own, after the first
 * bun process has ended and been swept, so nothing of the earlier files is alive or on the tmpfs when they start. No runner is added.
 */
export const ISOLATED: readonly string[] = [
  'packages/plugins/relocate/tests/sit/import.sit.test.ts',
  'packages/plugins/relocate/tests/sit/two-daemons.sit.test.ts',
  // the two biggest in-process starters (train E2, two whole halves measured over time: the daemons they boot stay in the test process, 0.9 GB each)
  'packages/core/ferrets/tests/sit/tools-hand-over.sit.test.ts',
  'packages/core/ferrets/tests/sit/wait-restart.sit.test.ts',
];
const isolated = (file: string): boolean => ISOLATED.includes(file);

/** `file -> seconds`; a bad row throws, naming its line. */
export const parseSeconds = (text: string): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [seconds, file] = line.split('\t');
    if (!file || !Number.isFinite(Number(seconds)))
      throw new Error(`${TABLE}:${index + 1}: expected "<seconds><TAB><file>", got "${line}"`);
    out.set(file, Number(seconds));
  }
  return out;
};

/** The endings Bun takes as a test file (`x.test.ts`, `x_test.ts`, `x.spec.mjs`, `x_spec.cts` ...). */
export const BUN_TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/u;

/** Every SIT test file under `root/packages`, relative to `root`, sorted: the files `bun test` would take under a `/tests/sit/` folder. */
export const sitFiles = (root: string): string[] => {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (BUN_TEST_FILE.test(entry.name) && path.includes('/tests/sit/')) found.push(path);
    }
  };
  walk('packages');
  return found.sort();
};

/** Deal the files into the halves, longest first to the lighter one. Pure and total: every file lands in exactly one half. */
export const deal = (
  files: readonly string[],
  seconds: ReadonlyMap<string, number>,
  heavy: readonly string[] = [],
): Record<Half, string[]> => {
  const known = files.map(file => seconds.get(file)).filter((value): value is number => value !== undefined);
  const mean = known.length === 0 ? 0 : known.reduce((a, b) => a + b, 0) / known.length;
  const weight = (file: string): number => seconds.get(file) ?? mean;
  const halves: Record<Half, string[]> = { a: [], b: [], c: [] };
  const load: Record<Half, number> = { a: 0, b: 0, c: 0 };
  const count: Record<Half, number> = { a: 0, b: 0, c: 0 };
  /** The part with the least `by`, the first of them (a, then b, then c) on a tie. */
  const lightest = (by: (half: Half) => number): Half =>
    HALVES.reduce((best, half) => (by(half) < by(best) ? half : best));
  const byWeight = (x: string, y: string): number => weight(y) - weight(x) || x.localeCompare(y);
  // THE HEAVY FILES FIRST, to the half holding fewer of them (ties: the lighter half), so no half holds more than half of them.
  for (const file of files.filter(name => heavy.includes(name)).sort(byWeight)) {
    const half = HALVES.reduce((best, each) =>
      count[each] < count[best] || (count[each] === count[best] && load[each] < load[best]) ? each : best,
    );
    halves[half].push(file);
    count[half] += 1;
    load[half] += weight(file);
  }
  for (const file of files.filter(name => !heavy.includes(name)).sort(byWeight)) {
    const half = lightest(each => load[each]);
    halves[half].push(file);
    load[half] += weight(file);
  }
  for (const half of HALVES) halves[half].sort();
  return halves;
};

/** Every SIT file needs a row in `config/sit-seconds.tsv`: a file without one weighed the table's mean (tools-hand-over, 25 s, weighed 6 s) and was dealt as a light one. */
export const missingRows = (whole: readonly string[], seconds: ReadonlyMap<string, number>): string[] =>
  whole
    .filter(file => !seconds.has(file))
    .map(
      file =>
        `${TABLE} has no row for ${file}. WHAT TO DO: add one line "<seconds><TAB>${file}" with the seconds the file really takes, ` +
        `from a GitHub round's SIT log (the time from this file's group line to the next one) or, until there is one, the sum of its cases from \`SIT_DRIVER=binary ./scripts/test/swept.sh bun test --config=bunfig.sit.toml ./${file}\` after \`COMPILE_TARGETS=linux-x64-baseline ./scripts/release/compile.sh\`. ` +
        `If the file starts real Codex/Claude/daemon children (a pile of processes alive until the run ends), also name it in ${HEAVY_TABLE}.`,
    );

/**
 * A SIT file that boots the daemon inside the test process (it names scripts/test/two-release) leaves that daemon alive until the process ends, so it
 * is either in ${HEAVY_TABLE} (dealt 3 and 3) or ISOLATED (its own process). A new one in neither is red here, so the list is complete by a test and not by a person.
 */
export const unlistedStarters = (
  whole: readonly string[],
  heavy: readonly string[],
  read: (file: string) => string,
): string[] =>
  whole
    .filter(file => !heavy.includes(file) && !isolated(file) && read(file).includes('two-release'))
    .map(
      file =>
        `${file} boots the daemon inside the test process (it uses scripts/test/two-release) and is in neither ${HEAVY_TABLE} nor ISOLATED. ` +
        `WHAT TO DO: add one line "<file><TAB><why>" to ${HEAVY_TABLE}, or add the file to ISOLATED in scripts/ci/sit-halves.ts if it is one of the biggest ` +
        '(measure: a whole half in its own cgroup, memory.current after each file).',
    );

/** The heavy table must exist and name files: an empty or missing one is a deal with the memory rule switched off, never a silent default. */
export const heavyTableProblems = (present: boolean, heavy: readonly string[]): string[] =>
  !present
    ? [
        `${HEAVY_TABLE} is missing. WHAT TO DO: restore it (git checkout ${HEAVY_TABLE}); without it no half is kept from holding the in-process daemon starters`,
      ]
    : heavy.length === 0
      ? [
          `${HEAVY_TABLE} names no file. WHAT TO DO: restore its lines (git checkout ${HEAVY_TABLE}); an empty table deals by seconds alone, the shape that killed SIT (b)`,
        ]
      : [];

/** What is wrong with a deal against the whole list (empty = right): a file in no half, in two, or a half that is empty. */
export const problems = (
  halves: Record<Half, readonly string[]>,
  whole: readonly string[],
  heavy: readonly string[] = [],
): string[] => {
  const out: string[] = [];
  const seen = new Map<string, Half>();
  for (const half of HALVES) {
    if (halves[half].length === 0) out.push(`half ${half} runs no file`);
    for (const file of halves[half]) {
      const other = seen.get(file);
      if (other !== undefined) out.push(`${file} is in half ${other} and half ${half}`);
      seen.set(file, half);
    }
  }
  for (const file of whole) if (!seen.has(file)) out.push(`${file} is in no half`);
  for (const file of seen.keys()) if (!whole.includes(file)) out.push(`${file} is dealt but is not a SIT file`);
  for (const file of heavy)
    if (!whole.includes(file))
      out.push(
        `${HEAVY_TABLE} names ${file}, which is not a SIT file. WHAT TO DO: the file was renamed or deleted: rename or delete its line in ${HEAVY_TABLE} (and in ${TABLE}) too`,
      );
  for (const half of HALVES) {
    const held = halves[half].filter(file => heavy.includes(file)).length;
    if (held > Math.ceil(heavy.length / HALVES.length))
      out.push(
        `half ${half} holds ${held} of the ${heavy.length} memory-heavy files (${HEAVY_TABLE}); no half may hold more than ${Math.ceil(heavy.length / HALVES.length)}. WHAT TO DO: the deal in sit-halves.ts gives them out alternately, so this means the deal or the table was changed by hand: restore the deal, or fix ${HEAVY_TABLE}. A 4 GB runner was killed with all of them in one process`,
      );
  }
  return out;
};

const isHalf = (name: string | undefined): name is Half => HALVES.some(half => half === name);

const main = (): number => {
  const [command] = process.argv.slice(2);
  const whole = sitFiles('.');
  const seconds = existsSync(TABLE) ? parseSeconds(readFileSync(TABLE, 'utf8')) : new Map<string, number>();
  const heavy = existsSync(HEAVY_TABLE) ? parseHeavy(readFileSync(HEAVY_TABLE, 'utf8')) : [];
  const halves = deal(whole, seconds, heavy);
  const wrongDeal = (): string[] => [
    ...problems(halves, whole, heavy),
    ...missingRows(whole, seconds),
    ...heavyTableProblems(existsSync(HEAVY_TABLE), heavy),
    ...unlistedStarters(whole, heavy, file => readFileSync(file, 'utf8')),
  ];
  if (command === 'list') {
    console.log(whole.map(file => `./${file}`).join('\n'));
    return 0;
  }
  if (command === 'check') {
    const wrong = wrongDeal();
    for (const line of wrong) console.error(`❌ SIT parts: ${line}`);
    if (wrong.length === 0)
      console.log(
        `✅ SIT parts: ${HALVES.map(half => `${half} ${halves[half].length} files`).join(', ')}, together the ${whole.length} SIT files`,
      );
    return wrong.length === 0 ? 0 : 1;
  }
  if (isHalf(command)) {
    const wrong = wrongDeal();
    if (wrong.length > 0) {
      for (const line of wrong) console.error(`❌ SIT parts: ${line}`);
      return 1;
    }
    console.log(
      halves[command]
        .filter(file => !isolated(file))
        .map(file => `./${file}`)
        .join('\n'),
    );
    return 0;
  }
  if (command?.endsWith('-tail') === true && isHalf(command.slice(0, -5))) {
    const wrong = wrongDeal();
    if (wrong.length > 0) {
      for (const line of wrong) console.error(`❌ SIT parts: ${line}`);
      return 1;
    }
    const tail = halves[command.slice(0, -5) as Half].filter(isolated);
    if (tail.length > 0) console.log(tail.map(file => `./${file}`).join('\n'));
    return 0;
  }
  console.error('usage: sit-halves.ts a | b | c | a-tail | b-tail | c-tail | list | check');
  return 2;
};

if (import.meta.main) process.exit(main());

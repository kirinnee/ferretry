#!/usr/bin/env bun
/**
 * MEASURED TEST SECONDS PER FILE (config/test-seconds.tsv) and the three answers CI takes from them:
 *
 *   check <unit|int|scripts> <group>            stdin: the group's files. Fails, naming the group, when their measured seconds
 *                                               add up to more than LIMIT_SECONDS (780). `group-files.sh` runs it, so a group
 *                                               that drifts past the budget is a red with a name, never a slow train.
 *   budget <unit|int|scripts>                   every group of the tier with its measured seconds, longest first; exits 1 when
 *                                               any is over the limit (the table the layout is judged by).
 *   partition scripts <parts> <part>            stdin: every scripts test. The files of part `<part>` (1-based), dealt
 *                                               longest-first to the lightest part. The same input gives every job the same
 *                                               answer, so no list of files lives in a config file.
 *   refresh <table> <tier> <junit.xml...>       (FY_REFRESH_MERGE=1 keeps the rows the reports do not cover) rewrite the tier's rows of the table from JUnit reports (per-file sum of the
 *                                               tests' own seconds, the number a CI log's `[123ms]` lines add up to).
 *
 * WHY A COMMITTED TABLE: a group's wall time is the sum of its files' test seconds (one bun process runs its files one after
 * another), and a runner's wall time is its slowest group. The groups are balanced on these numbers; refresh the table from a
 * real run's reports (the `integration-parts` artifact or a server run's JUnit) when a batch of slow files lands. A file with
 * no row weighs the tier's mean row, so a new file is counted rather than free.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ownersOf, type TestGroup } from './test-group-owners.ts';

/** The most seconds of measured test time one group may hold: 13 minutes, the bound a 20-minute run leaves it. */
export const LIMIT_SECONDS = 780;
export const TABLE_PATH = 'config/test-seconds.tsv';

export type Tier = 'unit' | 'int' | 'scripts';
const TIERS: readonly string[] = ['unit', 'int', 'scripts'];

export type Table = ReadonlyMap<string, ReadonlyMap<string, number>>;

const decode = (value: string): string =>
  value.replace(
    /&(?:quot|apos|lt|gt|amp);/g,
    e => ({ '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' })[e]!,
  );

/** `./a/b.ts` and `/abs/cwd/a/b.ts` -> `a/b.ts`. */
export const normalize = (file: string, cwd = process.cwd()): string => {
  let out = file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file;
  while (out.startsWith('./')) out = out.slice(2);
  return out;
};

/** Does this file run its tests at the same time (`test.concurrent`, `it.concurrent`, `describe.concurrent`)? Then its WALL time is not the sum. */
export const runsConcurrently = (file: string): boolean =>
  existsSync(file) && /\b(?:test|it|describe)\.concurrent\b/u.test(readFileSync(file, 'utf8'));

const attributesOf = (raw: string): Record<string, string> =>
  Object.fromEntries([...raw.matchAll(/([a-z]+)="([^"]*)"/g)].map(attr => [attr[1] ?? '', decode(attr[2] ?? '')]));

/**
 * Seconds per test file from one JUnit report: the sum of its `<testcase time>` values, keyed by the case's `file`.
 *
 * A file that runs its tests CONCURRENTLY (release-guards*.test.ts: 850 s of cases, ~75 s of wall) cannot be summed: its cases overlap.
 * It counts the time the FILE really took, which bun's own JUnit gives: the `<testsuite name=FILE file=FILE time=...>` of the file
 * (the elapsed time of the whole file, setup and teardown included), never more than the sum of its cases. Counting only its LONGEST
 * case, as this did until 2026-12-23, drops every serial case of a file that mixes the two: 10.2 s of the 446 browser seconds were
 * hidden that way in 6 of its 94 files (hypermedia-csp 24.3 counted against 27.5 elapsed; identities-parallel-chrome, 20.1 against 36.8, is not a browser-gate file). A report without a file-level time (a
 * hand-made one) falls back to the longest case and says so, once per file, through `warn` (stderr by default). A file that does not run concurrently is the plain sum.
 */
export const junitSeconds = (
  xml: string,
  cwd = process.cwd(),
  concurrent: (file: string) => boolean = runsConcurrently,
  warn: (line: string) => void = line => console.error(line),
): Map<string, number> => {
  const out = new Map<string, number>();
  const longest = new Map<string, number>();
  const elapsed = new Map<string, number>();
  for (const match of xml.matchAll(/<testsuite\b([^>]*?)\/?>/g)) {
    const attrs = attributesOf(match[1] ?? '');
    const seconds = Number(attrs.time);
    // the FILE's own suite: bun names it with the file's path; a `describe` suite carries its title in `name`
    if (attrs.file && attrs.name === attrs.file && attrs.time !== undefined && Number.isFinite(seconds))
      elapsed.set(normalize(attrs.file, cwd), seconds);
  }
  for (const match of xml.matchAll(/<testcase\b([^>]*?)\/?>/g)) {
    const attrs = attributesOf(match[1] ?? '');
    const seconds = Number(attrs.time);
    if (!attrs.file || !Number.isFinite(seconds)) continue;
    const file = normalize(attrs.file, cwd);
    out.set(file, (out.get(file) ?? 0) + seconds);
    longest.set(file, Math.max(longest.get(file) ?? 0, seconds));
  }
  for (const file of out.keys()) {
    if (!concurrent(file)) continue;
    if (!elapsed.has(file))
      warn(
        `test-seconds: ${file} runs cases concurrently but its report has no file time: counted as its longest case (the low count)`,
      );
    out.set(file, Math.min(out.get(file) ?? 0, Math.max(longest.get(file) ?? 0, elapsed.get(file) ?? 0)));
  }
  return out;
};

/** The table: tier -> file -> seconds. Blank lines and `#` lines are ignored; a bad row throws. */
export const parseTable = (text: string): Table => {
  const out = new Map<string, Map<string, number>>();
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [tier, seconds, file] = line.split('\t');
    if (!tier || !TIERS.includes(tier) || !file || !Number.isFinite(Number(seconds)) || Number(seconds) < 0)
      throw new Error(
        `${TABLE_PATH}:${index + 1}: expected "<unit|int|scripts><TAB><seconds><TAB><file>", got "${line}"`,
      );
    const rows = out.get(tier) ?? new Map<string, number>();
    rows.set(file, Number(seconds));
    out.set(tier, rows);
  }
  return out;
};

export const renderTable = (header: string, table: Table): string => {
  const rows: string[] = [];
  for (const tier of TIERS)
    for (const [file, seconds] of [...(table.get(tier) ?? [])].sort((a, b) => a[0].localeCompare(b[0])))
      rows.push(`${tier}\t${seconds.toFixed(1)}\t${file}`);
  return `${header.trimEnd()}\n${rows.join('\n')}\n`;
};

const mean = (rows: ReadonlyMap<string, number> | undefined): number =>
  rows === undefined || rows.size === 0 ? 0 : [...rows.values()].reduce((a, b) => a + b, 0) / rows.size;

/** Measured seconds of one file; a file with no row weighs the tier's MEAN row (a new file is counted at the average, never as free). */
export const weightOf = (table: Table, tier: string, file: string): number =>
  table.get(tier)?.get(normalize(file)) ?? mean(table.get(tier));

export const groupSeconds = (table: Table, tier: string, files: readonly string[]): number =>
  files.reduce((sum, file) => sum + weightOf(table, tier, file), 0);

/** Longest-first deal of `files` onto `parts` parts, each file to the lightest part (ties: the lowest part); path order inside a part. */
export const partition = (table: Table, tier: string, files: readonly string[], parts: number): string[][] => {
  const dealt: string[][] = Array.from({ length: parts }, () => []);
  const load = new Array<number>(parts).fill(0);
  const ordered = files
    .map(file => ({ file, weight: weightOf(table, tier, file) }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));
  for (const { file, weight } of ordered) {
    let lightest = 0;
    for (let i = 1; i < parts; i++) if ((load[i] ?? 0) < (load[lightest] ?? 0)) lightest = i;
    dealt[lightest]?.push(file);
    load[lightest] = (load[lightest] ?? 0) + weight;
  }
  return dealt.map(part => part.sort());
};

/** The sentence a group over the limit fails with; null when it fits. */
export const overBudget = (tier: string, group: string, seconds: number, limit = LIMIT_SECONDS): string | null =>
  seconds > limit
    ? `${tier} test group ${group} holds ${Math.round(seconds)} s of measured test time, over the ${limit} s a group may hold: split it (move files to another group in config/test-groups.json) or refresh ${TABLE_PATH} if the measurement is stale`
    : null;

/** The tier's own test files: the other tiers' folders are the same exclusions group-files.sh makes. */
const isTierFile = (tier: string, file: string): boolean =>
  !file.includes(tier === 'unit' ? '/tests/integration/' : '/tests/unit/') &&
  !/\/tests\/(sit|realworld|perf)\//.test(file);

/** Every scripts test except the whole-tree checkers Static runs (config/static-tests.txt). */
const scriptsFiles = (all: readonly string[]): string[] => {
  const staticTests = new Set(
    readFileSync('config/static-tests.txt', 'utf8')
      .split('\n')
      .filter(line => line.trim() !== '' && !line.startsWith('#')),
  );
  return all.filter(file => file.startsWith('scripts/') && !staticTests.has(file));
};

const readStdinFiles = async (): Promise<string[]> =>
  (await Bun.stdin.text())
    .split('\n')
    .filter(line => line !== '')
    .map(line => normalize(line));

export const loadTable = (): Table => parseTable(readFileSync(TABLE_PATH, 'utf8'));

const main = async (): Promise<number> => {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'check') {
    const [tier, group] = args;
    if (!tier || !group || !TIERS.includes(tier)) return usage();
    const table = loadTable();
    // A tier with no rows weighs every file at zero: that would pass any group, so it is the failure, never a pass.
    if ((table.get(tier)?.size ?? 0) === 0) {
      console.error(
        `❌ ${TABLE_PATH} has no ${tier} rows, so no group's seconds can be judged: refresh it (bun scripts/ci/test-seconds.ts refresh)`,
      );
      return 1;
    }
    const message = overBudget(tier, group, groupSeconds(table, tier, await readStdinFiles()));
    if (message === null) return 0;
    console.error(`❌ ${message}`);
    return 1;
  }
  if (command === 'partition') {
    const [tier, parts, part] = args;
    if (
      tier !== 'scripts' ||
      !/^[1-9]\d*$/.test(parts ?? '') ||
      !/^[1-9]\d*$/.test(part ?? '') ||
      Number(part) > Number(parts)
    )
      return usage();
    const files = await readStdinFiles();
    const mine = partition(loadTable(), tier, files, Number(parts))[Number(part) - 1] ?? [];
    if (mine.length > 0) process.stdout.write(`${mine.join('\n')}\n`);
    return 0;
  }
  if (command === 'refresh') {
    const [path, tier, ...reports] = args;
    if (!path || !tier || !TIERS.includes(tier) || reports.length === 0) return usage();
    const fresh = new Map<string, number>();
    for (const report of reports)
      for (const [file, seconds] of junitSeconds(readFileSync(report, 'utf8')))
        fresh.set(file, (fresh.get(file) ?? 0) + seconds);
    const text = readFileSync(path, 'utf8');
    const header = text
      .split('\n')
      .filter(line => line.startsWith('#'))
      .join('\n');
    const table = new Map(parseTable(text));
    // FY_REFRESH_MERGE=1: the reports cover only SOME files (a measuring run of one group): their rows replace the old ones, every other row stays.
    const next = process.env.FY_REFRESH_MERGE === '1' ? new Map([...(table.get(tier) ?? []), ...fresh]) : fresh;
    writeFileSync(path, renderTable(header, new Map([...table, [tier, next]])));
    console.log(
      `${path}: ${tier} now has ${fresh.size} rows, ${[...fresh.values()].reduce((a, b) => a + b, 0).toFixed(0)} s`,
    );
    return 0;
  }
  if (command === 'budget') {
    const [tier] = args;
    if (!tier || !TIERS.includes(tier)) return usage();
    return await budget(tier, loadTable());
  }
  return usage();
};

/** Every group (or scripts part) of a tier with its job and measured seconds. */
export const tierSums = (tier: string, table: Table): Map<string, { seconds: number; job: string }> => {
  const config = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as Record<
    string,
    (TestGroup & { job?: string })[] | undefined
  >;
  const listing = Bun.spawnSync([
    'bash',
    '-c',
    "find packages scripts -path '*/node_modules' -prune -o -type f \\( -name '*.test.ts' -o -name '*.test.tsx' \\) -print | sort",
  ]);
  const all = listing.stdout.toString().split('\n').filter(Boolean);
  const sums = new Map<string, { seconds: number; job: string }>();
  if (tier === 'scripts') {
    const parts = config.scripts ?? [];
    const dealt = partition(table, tier, scriptsFiles(all), parts.length);
    for (const [index, part] of parts.entries())
      sums.set(part.name, { seconds: groupSeconds(table, tier, dealt[index] ?? []), job: part.job ?? '-' });
  } else {
    const groups = config[tier] ?? [];
    for (const file of all) {
      if (file.startsWith('scripts/') || !isTierFile(tier, file)) continue;
      const owner = ownersOf(tier as 'unit' | 'int', file, groups)[0];
      if (owner === undefined) continue;
      const row = sums.get(owner) ?? { seconds: 0, job: groups.find(g => g.name === owner)?.job ?? '-' };
      sums.set(owner, { ...row, seconds: row.seconds + weightOf(table, tier, file) });
    }
  }
  return sums;
};

/** Every group of a tier with its measured seconds, longest first; 1 when one is over the limit. */
const budget = async (tier: string, table: Table): Promise<number> => {
  const sums = tierSums(tier, table);
  let status = 0;
  const perJob = new Map<string, number>();
  for (const [group, { seconds, job }] of [...sums].sort((a, b) => b[1].seconds - a[1].seconds)) {
    const over = overBudget(tier, group, seconds) !== null;
    if (over) status = 1;
    perJob.set(job, (perJob.get(job) ?? 0) + seconds);
    console.log(`${Math.round(seconds).toString().padStart(6)} s  ${over ? 'OVER' : 'ok  '}  job ${job}  ${group}`);
  }
  for (const [job, seconds] of [...perJob].sort())
    console.log(
      `job ${job}: ${Math.round(seconds)} s of work in ${[...sums.values()].filter(r => r.job === job).length} groups`,
    );
  return status;
};

const usage = (): number => {
  console.error(
    'usage: test-seconds.ts check <tier> <group> | partition scripts <parts> <part> | refresh <table> <tier> <junit...> | budget <tier>',
  );
  return 2;
};

if (import.meta.main) process.exit(await main());

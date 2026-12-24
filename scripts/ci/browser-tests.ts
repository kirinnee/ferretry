#!/usr/bin/env bun
/**
 * THE BROWSER-TEST BRAKE. A browser test (a real Chrome drawing a real page) is the slowest and flakiest thing this repository runs: owner
 * order 2026-12-22, "just remove 99% of it". About 90 tests remain, each a real user path a unit test cannot see (docs/standards/testing).
 * This gate keeps it that way: the COUNT of browser test files and of their tests may only go up with a written reason, and the whole set
 * must fit one part's three minutes (a ratchet toward BROWSER_SECONDS: the cap's seconds only go down).
 *
 *   check        Static. Fails when the files or the tests exceed the cap in config/browser-tests.tsv, naming both numbers.
 *                A drop is a warning ("lower the cap": `update` does it). Also fails when the browser files' measured seconds
 *                (config/test-seconds.tsv) add up to more than the cap's seconds; above BROWSER_SECONDS (180) that is a warning that
 *                names the gap to the target.
 *   list         the browser test files, one per line (for a measuring run of just the browser group).
 *   update <reason>   append a row with today's counts and the reason: the only way the cap moves, up or down. A pending scheduled end
 *                (`447/413@<instant>`) is carried over to the new row until its instant has come.
 *
 * A BROWSER TEST FILE is an integration test file that imports `playwright-core` or the browser test kit (`/support/browser`, or the app's `@ferretry/app/testing/browser`): the
 * import is what launches Chrome, so no name or folder convention can hide one. A TEST is a line that opens an `it(` or `test(` (also
 * `.each`, `.only`, `.skip`, `.concurrent`): a count of cases written, a ratchet, not a runtime total.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { loadTable, weightOf } from './test-seconds.ts';

export const CAP_PATH = 'config/browser-tests.tsv';
/** The whole browser set on one 8-core part: three minutes of measured test time. */
export const BROWSER_SECONDS = 180;

const BROWSER_IMPORT =
  /(?:from|import\s*\(|require\s*\()\s*['"](?:playwright-core|[^'"]*\/(?:support|testing)\/browser(?:\/[^'"]*)?)['"]/;
const TEST_OPEN = /^\s*(?:it|test)(?:\.(?:only|skip|concurrent|each|todo))*\s*[(`]/;

export const isBrowserFile = (source: string): boolean => BROWSER_IMPORT.test(source);
export const testsIn = (source: string): number => source.split('\n').filter(line => TEST_OPEN.test(line)).length;

export interface Cap {
  readonly files: number;
  readonly tests: number;
  readonly seconds: number;
  readonly reason: string;
  /** A cap that carries its own END: from `from` (epoch ms) the gate wants `seconds` instead. Written `438/413@2026-12-30T08:00:00Z` in the seconds column. */
  readonly then?: { readonly seconds: number; readonly from: number };
}

/** The seconds the gate holds at `nowMs`: the row's own, or its scheduled lower number once its day has come. */
export const capSeconds = (cap: Cap, nowMs: number): number =>
  cap.then !== undefined && nowMs >= cap.then.from ? cap.then.seconds : cap.seconds;

/**
 * The seconds column of the row `update` appends. While the last row's scheduled end is still ahead (`nowMs` before it), the new row
 * CARRIES it over: `<new seconds>/<its lower number>@<its instant>`. Only the last row counts, so a plain row would delete the end
 * (daven, PR 4563: after `update` the cap stayed 447 on Dec 31 too). Once the end has passed it is gone for good.
 */
export const secondsColumn = (seconds: number, previous: Cap | undefined, nowMs: number): string =>
  previous?.then !== undefined && nowMs < previous.then.from
    ? `${seconds}/${previous.then.seconds}@${new Date(previous.then.from).toISOString().replace(/\.\d+Z$/u, 'Z')}`
    : String(seconds);

/**
 * The cap is the LAST row: `date<TAB>files<TAB>tests<TAB>seconds<TAB>reason`; a row without a reason is refused. The seconds column is
 * `438`, or `438/413@2026-12-30T08:00:00Z`: 438 until that instant, 413 from it (an owner-ordered, once-only raise that ends by itself).
 */
export const parseCap = (text: string): Cap => {
  const rows = text.split('\n').filter(line => line.trim() !== '' && !line.startsWith('#'));
  const last = rows.at(-1);
  if (last === undefined) throw new Error(`${CAP_PATH}: no row`);
  const [, files, tests, column, ...reason] = last.split('\t');
  const scheduled = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)@(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/u.exec(column ?? '');
  const seconds = scheduled?.[1] ?? column;
  if (
    !Number.isInteger(Number(files)) ||
    !Number.isInteger(Number(tests)) ||
    !Number.isFinite(Number(seconds)) ||
    (scheduled !== null && !Number.isFinite(Date.parse(scheduled[3] ?? ''))) ||
    reason.join('').trim() === ''
  )
    throw new Error(
      `${CAP_PATH}: the last row must be "<date><TAB><files><TAB><tests><TAB><seconds><TAB><reason>" with a reason, got "${last}"`,
    );
  return {
    files: Number(files),
    tests: Number(tests),
    seconds: Number(seconds),
    reason: reason.join('\t').trim(),
    ...(scheduled === null ? {} : { then: { seconds: Number(scheduled[2]), from: Date.parse(scheduled[3] ?? '') } }),
  };
};

/**
 * THE HOLE THIS CLOSES: on 2026-12-23 four browser files (paint-paper, outer-room, loading-in-place, pack-messages: 41 s) had no row in
 * config/test-seconds.tsv, so each weighed the table's tiny mean and the cap's seconds were under-counted until a re-measurement showed it.
 * A browser test file WITHOUT a row is red: the sentence says how to get one.
 */
export const missingRows = (files: readonly string[], rows: ReadonlyMap<string, number> | undefined): string[] =>
  files.filter(file => rows?.get(file) === undefined);

export const missingRowsFailure = (missing: readonly string[]): string =>
  `${missing.length} browser test file(s) have no row in config/test-seconds.tsv, so their seconds are guessed as the table's mean and the cap cannot count them: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}. Give each its own proof run: run the file alone on a server (one bun process, \`bun test --config=bunfig.int.toml --timeout 120000 --reporter=junit --reporter-outfile=<junit.xml> <file>\`), then \`FY_REFRESH_MERGE=1 bun scripts/ci/test-seconds.ts refresh config/test-seconds.tsv int <junit.xml>\` (the other rows stay), and commit the row.`;

export const judge = (
  cap: Cap,
  actual: { files: number; tests: number; seconds: number; missing?: readonly string[] },
  nowMs: number = Date.now(),
): { failures: string[]; warnings: string[] } => {
  const allowed = capSeconds(cap, nowMs);
  const failures: string[] = [];
  const warnings: string[] = [];
  if (actual.missing !== undefined && actual.missing.length > 0) failures.push(missingRowsFailure(actual.missing));
  if (actual.files > cap.files || actual.tests > cap.tests)
    failures.push(
      `browser tests went UP: ${actual.files} files / ${actual.tests} tests against a cap of ${cap.files} / ${cap.tests} in ${CAP_PATH}. A real Chrome test is the slowest, flakiest thing here: cover it with a unit or component test, or run \`bun scripts/ci/browser-tests.ts update "<why a unit test cannot see this>"\` and say the same in the pull request`,
    );
  else if (actual.files < cap.files || actual.tests < cap.tests)
    warnings.push(
      `browser tests are down to ${actual.files} files / ${actual.tests} tests: lower the cap with \`bun scripts/ci/browser-tests.ts update "<what was removed>"\``,
    );
  if (actual.seconds > allowed)
    failures.push(
      `the browser test files hold ${Math.round(actual.seconds)} s of measured test time, over the ${allowed} s cap in ${CAP_PATH}: cut or fake what is slow`,
    );
  else if (allowed > BROWSER_SECONDS)
    warnings.push(
      `the browser test cap holds ${allowed} s, ${allowed - BROWSER_SECONDS} s over the ${BROWSER_SECONDS} s target for one part: delete or fake until \`update\` can lower it`,
    );
  if (cap.then !== undefined && nowMs < cap.then.from)
    warnings.push(
      `browser ${cap.seconds}, from ${new Date(cap.then.from).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' })} ${cap.then.seconds}: ${Math.max(0, Math.round(actual.seconds - cap.then.seconds))} s still to cut (speed/browser-cut.md)`,
    );
  return { failures, warnings };
};

const scan = (): { files: string[]; tests: number } => {
  const listing = Bun.spawnSync([
    'bash',
    '-c',
    "find packages -path '*/node_modules' -prune -o -type f \\( -name '*.test.ts' -o -name '*.test.tsx' \\) -path '*/tests/integration/*' -print | sort",
  ]);
  const files: string[] = [];
  let tests = 0;
  for (const file of listing.stdout.toString().split('\n').filter(Boolean)) {
    const source = readFileSync(file, 'utf8');
    if (!isBrowserFile(source)) continue;
    files.push(file);
    tests += testsIn(source);
  }
  return { files, tests };
};

const main = (): number => {
  const [command, ...rest] = process.argv.slice(2);
  const { files, tests } = scan();
  if (command === 'list') {
    console.log(files.join('\n'));
    return 0;
  }
  if (command === 'update') {
    const reason = rest.join(' ').trim();
    if (reason === '') {
      console.error('usage: browser-tests.ts update "<reason>"');
      return 2;
    }
    const table = loadTable();
    const seconds = Math.ceil(files.reduce((sum, file) => sum + weightOf(table, 'int', file), 0));
    const previous = existsSync(CAP_PATH) ? parseCap(readFileSync(CAP_PATH, 'utf8')) : undefined;
    const column = secondsColumn(seconds, previous, Date.now());
    appendFileSync(
      CAP_PATH,
      `${new Date().toISOString().slice(0, 10)}\t${files.length}\t${tests}\t${column}\t${reason}\n`,
    );
    console.log(`${CAP_PATH}: ${files.length} files / ${tests} tests / ${column} s`);
    return 0;
  }
  if (command !== 'check') {
    console.error('usage: browser-tests.ts check | list | update "<reason>"');
    return 2;
  }
  if (!existsSync(CAP_PATH)) {
    console.error(`❌ ${CAP_PATH} is missing`);
    return 1;
  }
  const table = loadTable();
  const seconds = files.reduce((sum, file) => sum + weightOf(table, 'int', file), 0);
  const { failures, warnings } = judge(parseCap(readFileSync(CAP_PATH, 'utf8')), {
    files: files.length,
    tests,
    seconds,
    missing: missingRows(files, table.get('int')),
  });
  console.log(`browser tests: ${files.length} files, ${tests} tests, ${Math.round(seconds)} s measured`);
  for (const w of warnings) console.warn(`⚠️  ${w}`);
  for (const f of failures) console.error(`❌ ${f}`);
  return failures.length === 0 ? 0 : 1;
};

if (import.meta.main) process.exit(main());

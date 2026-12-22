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
 *   update <reason>   append a row with today's counts and the reason: the only way the cap moves, up or down.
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
}

/** The cap is the LAST row: `date<TAB>files<TAB>tests<TAB>seconds<TAB>reason`; a row without a reason is refused. */
export const parseCap = (text: string): Cap => {
  const rows = text.split('\n').filter(line => line.trim() !== '' && !line.startsWith('#'));
  const last = rows.at(-1);
  if (last === undefined) throw new Error(`${CAP_PATH}: no row`);
  const [, files, tests, seconds, ...reason] = last.split('\t');
  if (
    !Number.isInteger(Number(files)) ||
    !Number.isInteger(Number(tests)) ||
    !Number.isFinite(Number(seconds)) ||
    reason.join('').trim() === ''
  )
    throw new Error(
      `${CAP_PATH}: the last row must be "<date><TAB><files><TAB><tests><TAB><seconds><TAB><reason>" with a reason, got "${last}"`,
    );
  return { files: Number(files), tests: Number(tests), seconds: Number(seconds), reason: reason.join('\t').trim() };
};

export const judge = (
  cap: Cap,
  actual: { files: number; tests: number; seconds: number },
): { failures: string[]; warnings: string[] } => {
  const failures: string[] = [];
  const warnings: string[] = [];
  if (actual.files > cap.files || actual.tests > cap.tests)
    failures.push(
      `browser tests went UP: ${actual.files} files / ${actual.tests} tests against a cap of ${cap.files} / ${cap.tests} in ${CAP_PATH}. A real Chrome test is the slowest, flakiest thing here: cover it with a unit or component test, or run \`bun scripts/ci/browser-tests.ts update "<why a unit test cannot see this>"\` and say the same in the pull request`,
    );
  else if (actual.files < cap.files || actual.tests < cap.tests)
    warnings.push(
      `browser tests are down to ${actual.files} files / ${actual.tests} tests: lower the cap with \`bun scripts/ci/browser-tests.ts update "<what was removed>"\``,
    );
  if (actual.seconds > cap.seconds)
    failures.push(
      `the browser test files hold ${Math.round(actual.seconds)} s of measured test time, over the ${cap.seconds} s cap in ${CAP_PATH}: cut or fake what is slow`,
    );
  else if (cap.seconds > BROWSER_SECONDS)
    warnings.push(
      `the browser test cap holds ${cap.seconds} s, ${cap.seconds - BROWSER_SECONDS} s over the ${BROWSER_SECONDS} s target for one part: delete or fake until \`update\` can lower it`,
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
    appendFileSync(
      CAP_PATH,
      `${new Date().toISOString().slice(0, 10)}\t${files.length}\t${tests}\t${seconds}\t${reason}\n`,
    );
    console.log(`${CAP_PATH}: ${files.length} files / ${tests} tests / ${seconds} s`);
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
  });
  console.log(`browser tests: ${files.length} files, ${tests} tests, ${Math.round(seconds)} s measured`);
  for (const w of warnings) console.warn(`⚠️  ${w}`);
  for (const f of failures) console.error(`❌ ${f}`);
  return failures.length === 0 ? 0 : 1;
};

if (import.meta.main) process.exit(main());

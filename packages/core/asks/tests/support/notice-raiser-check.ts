import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPOSITORY } from './notice-raisers.ts';
import { COVERED, DELEGATES, NOT_RAISERS, PENDING } from './notice-raisers.table.ts';

/** A test "runs its words through the checker" when it imports the stub that checks every daemon raise or the checker itself. */
const CHECKER = /StubAsksV2|checkNoticeWords|noticeWordFaults/u;

const HOW =
  'a test must raise it with its WORST input (the longest name, an unnamed ferret) through StubAsksV2 (raisedBy daemon) or call checkNoticeWords, then a row in packages/core/asks/tests/support/notice-raisers.table.ts must name that test file';

/** Why a row's tests do not vouch for the raiser, or `undefined` when they do. */
export function coverageProblem(
  raiser: string,
  row: { tests: readonly string[]; via?: string },
  root = REPOSITORY,
): string | undefined {
  if (row.tests.length === 0) return `${raiser}: its row names no test file; ${HOW}`;
  const tail = raiser.split('/').slice(-2).join('/');
  for (const test of row.tests) {
    const path = join(root, test);
    if (!existsSync(path)) return `${raiser}: its row names ${test}, which does not exist; ${HOW}`;
    const text = readFileSync(path, 'utf8');
    if (!CHECKER.test(text))
      return `${raiser}: ${test} does not run any words through the checker (it uses neither StubAsksV2 nor checkNoticeWords); ${HOW}`;
    const about = text.includes(tail) || (row.via !== undefined && text.includes(row.via));
    if (!about)
      return `${raiser}: ${test} does not say it is about this raiser (it imports neither ${tail} nor names ${row.via ?? 'a via name'}); ${HOW}`;
  }
  return undefined;
}

/** The parts that raise items ABOUT A TASK, by where their files stand: what they say is held to {@link itemProblems}. */
const TASK_ITEMS = /^packages\/(?:plugins\/(?:board|loops)|core\/asks)\//u;

/** A test holds every item it raises to the owner's words when it raises through the agenda stand-in or runs the item checker itself. */
const ITEM_CHECKER = /withAgendas|checkItemWords/u;

/**
 * Everything wrong with the items about tasks, one sentence each: a raiser of the Board, Loops or Asks whose tests do not run
 * `checkItemWords` on what it raises. A new raiser is found by what a raise looks like, so it cannot be left out by forgetting it.
 */
export function itemProblems(raisers: readonly string[], root = REPOSITORY): readonly string[] {
  return raisers
    .filter(raiser => TASK_ITEMS.test(raiser) && !(raiser in NOT_RAISERS) && !(raiser in DELEGATES))
    .filter(raiser => {
      const tests = COVERED[raiser]?.tests ?? [];
      return !tests.some(
        test => existsSync(join(root, test)) && ITEM_CHECKER.test(readFileSync(join(root, test), 'utf8')),
      );
    })
    .map(
      raiser =>
        `${raiser} raises an item about a task, but no test of its row in notice-raisers.table.ts holds its words to checkItemWords (no id, no command, no path): raise it through withAgendas, or call checkItemWords on it`,
    );
}

/** Everything wrong with the table against the files found, one sentence each. */
export function tableProblems(raisers: readonly string[], root = REPOSITORY): readonly string[] {
  const problems: string[] = [];
  const found = new Set(raisers);
  const known = (path: string): boolean =>
    path in COVERED || path in DELEGATES || path in NOT_RAISERS || path in PENDING;
  for (const raiser of raisers) {
    if (!known(raiser))
      problems.push(
        `${raiser} raises something for the owner, but no test runs its words through the checker. To fix it: ${HOW}.`,
      );
  }
  for (const [raiser, row] of Object.entries(COVERED)) {
    if (!found.has(raiser)) problems.push(`${raiser} is in COVERED but raises nothing any more: remove its row`);
    else {
      const problem = coverageProblem(raiser, row, root);
      if (problem !== undefined) problems.push(problem);
    }
  }
  for (const [raiser, row] of Object.entries(DELEGATES)) {
    if (!found.has(raiser)) problems.push(`${raiser} is in DELEGATES but raises nothing any more: remove its row`);
    else if (!(row.to in COVERED)) problems.push(`${raiser} hands its words to ${row.to}, which is not a COVERED row`);
  }
  for (const raiser of Object.keys(NOT_RAISERS))
    if (!found.has(raiser))
      problems.push(`${raiser} is in NOT_RAISERS but no longer looks like a raiser: remove its row`);
  for (const [raiser] of Object.entries(PENDING)) {
    if (!found.has(raiser)) problems.push(`${raiser} is in PENDING but raises nothing any more: remove its row`);
    else if (raiser in COVERED || raiser in DELEGATES || raiser in NOT_RAISERS)
      problems.push(`${raiser} is both PENDING and covered: remove it from PENDING`);
  }
  return problems;
}

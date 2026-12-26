import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { coverageProblem, itemProblems, tableProblems } from './notice-raisers/check.ts';
import { RAISE_SHAPES, REPOSITORY, findRaisers } from './notice-raisers/raisers.ts';
import { CUT_PENDING, NOT_RAISERS } from './notice-raisers/table.ts';

describe('every file that raises something for the owner has a test that runs its words through the checker', () => {
  test('the table is true: nothing is missing, nothing is stale, every test file really checks and names its raiser', () => {
    const problems = tableProblems(findRaisers());
    expect(problems).toEqual([]);
  });

  test('no item about a task names an id, a command or a path: every raiser of the Board, Loops and Asks is held to it', () => {
    const raisers = findRaisers();
    expect(itemProblems(raisers)).toEqual([]);
    // What it looks at is really there: the plan, the two items about unreviewed work, and Loops' own.
    for (const known of [
      'packages/plugins/board/daemon/adapters/spec-asks.ts',
      'packages/plugins/board/daemon/built-first-wiring.ts',
      'packages/plugins/board/daemon/unreviewed-wiring.ts',
      'packages/plugins/loops/daemon/lib/items/owner-items.ts',
    ])
      expect(raisers).toContain(known);
    expect(itemProblems(['packages/plugins/board/daemon/new-raiser.ts'])[0]).toContain('raises an item about a task');
  });

  test('the finder finds the raisers that are known today (a pattern that missed these would prove nothing)', () => {
    const found = new Set(findRaisers());
    for (const known of [
      'packages/plugins/conversation/daemon/prompts/adapters/prompt-asks.ts',
      'packages/plugins/conversation/daemon/questions/adapters/question-asks.ts',
      'packages/plugins/create/daemon/lib/spend.ts',
      'packages/plugins/mcp/daemon/lib/evening.ts',
      'packages/plugins/tools/daemon/adapters/asks-needs.ts',
      'packages/plugins/usage/daemon/index.ts',
      'packages/plugins/warden/daemon/asks.ts',
      'packages/plugins/accounts/daemon/lib/sign-in-approval/asks.ts',
      'packages/plugins/agenda/daemon/lib/buzz-service.ts',
      'packages/core/kernel/host/config/held-requests.ts',
    ])
      expect(found.has(known)).toBe(true);
  });

  describe('a made-up raiser of each shape is found, and refused until it has a test', () => {
    const shapes: readonly (readonly [string, string])[] = [
      ['a raise with raisedBy', "export const x = { title: 't', why: 'w', raisedBy: 'daemon' as const };"],
      ['an agent-worded raise', "export const x = { title: 't', raisedBy: 'agent' as const };"],
      ['a call of raise', 'export const x = async (asks: any) => await asks.raise({ title: "t" });'],
      ['a call of raiseRequest', 'export const x = async (asks: any) => await asks.raiseRequest(input);'],
      ['a call of raiseAgenda', 'export const x = async (asks: any) => await asks.raiseAgenda(input);'],
      ['a push', 'export const x = async (access: any) => await access.buzz(words);'],
      ['the push a part holds', 'export const x = (deps: any) => deps.buzz();'],
    ];

    test.each(shapes)('%s', (_name, source) => {
      const root = mkdtempSync(join(tmpdir(), 'notice-raisers-'));
      try {
        const file = 'packages/plugins/made-up/daemon/lib/raiser.ts';
        mkdirSync(join(root, dirname(file)), { recursive: true });
        writeFileSync(join(root, file), source);
        // Files that are not production daemon code are never found, so a test or an app file may say these words freely.
        for (const other of [
          'packages/plugins/made-up/tests/unit/raiser.test.ts',
          'packages/plugins/made-up/app/raiser.ts',
        ]) {
          mkdirSync(join(root, dirname(other)), { recursive: true });
          writeFileSync(join(root, other), source);
        }
        expect(findRaisers(root)).toEqual([file]);
        expect(tableProblems([file], root).join('\n')).toContain(
          `${file} raises something for the owner, but no test runs its words`,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test('a call with no argument is no raise (`wake.raise()`), and a comparison of raisedBy is none', () => {
      const root = mkdtempSync(join(tmpdir(), 'notice-raisers-'));
      try {
        mkdirSync(join(root, 'packages/plugins/made-up/daemon'), { recursive: true });
        writeFileSync(
          join(root, 'packages/plugins/made-up/daemon/wake.ts'),
          "export const x = (s: any) => { s.wake.raise(); return s.raisedBy === 'daemon'; };",
        );
        expect(findRaisers(root)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    test('every shape has a made-up raiser above', () => {
      expect(shapes.length).toBeGreaterThanOrEqual(RAISE_SHAPES.length);
    });
  });

  describe('a row is true only with a real test behind it', () => {
    const make = (text: string) => {
      const root = mkdtempSync(join(tmpdir(), 'notice-raisers-'));
      mkdirSync(join(root, 'packages/plugins/made-up/tests'), { recursive: true });
      writeFileSync(join(root, 'packages/plugins/made-up/tests/words.test.ts'), text);
      return root;
    };
    const raiser = 'packages/plugins/made-up/daemon/lib/raiser.ts';
    const test0 = 'packages/plugins/made-up/tests/words.test.ts';

    test('a test file that does not exist, one with no checker, and one that is about another raiser are each refused', () => {
      const root = make("import { raise } from '../daemon/lib/raiser.ts';\nexport {};");
      expect(coverageProblem(raiser, { tests: ['packages/plugins/made-up/tests/nope.test.ts'] }, root)).toContain(
        'does not exist',
      );
      expect(coverageProblem(raiser, { tests: [test0] }, root)).toContain('does not run any words through the checker');
      writeFileSync(join(root, test0), "import { checkNoticeWords } from 'x';\nimport '../daemon/lib/other.ts';");
      expect(coverageProblem(raiser, { tests: [test0] }, root)).toContain('does not say it is about this raiser');
      expect(coverageProblem(raiser, { tests: [] }, root)).toContain('names no test file');
      rmSync(root, { recursive: true, force: true });
    });

    test('a test that checks the words and imports the raiser (or names its via) vouches for it', () => {
      const root = make("import { checkNoticeWords } from 'x';\nimport '../daemon/lib/raiser.ts';");
      expect(coverageProblem(raiser, { tests: [test0] }, root)).toBeUndefined();
      writeFileSync(join(root, test0), "import { StubAsksV2 } from 'x';\nconst words = madeUpWords();");
      expect(coverageProblem(raiser, { tests: [test0] }, root)).toContain('does not say it is about');
      expect(coverageProblem(raiser, { tests: [test0], via: 'madeUpWords' }, root)).toBeUndefined();
      rmSync(root, { recursive: true, force: true });
    });
  });
});

/** The lines of a file that cut a text the owner reads with slice, substring or clipText (comments are not code). */
function cuts(path: string): readonly string[] {
  const owner =
    /\b(?:title|why|context|howToResolve|premise|subject|summary|body|note|prompt)\b[^;\n]*\.(?:slice|substring)\(\s*0\s*,/u;
  const found: string[] = [];
  for (const [index, line] of readFileSync(join(REPOSITORY, path), 'utf8').split('\n').entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;
    if (owner.test(line) || /\bclipText\(/u.test(line)) found.push(`${path}:${index + 1}: ${trimmed.slice(0, 100)}`);
  }
  return found;
}

test('no text for the owner is cut with slice, substring or clipText in a file that raises something for them: clipAtWord and clipLines keep words and lines whole', () => {
  const violations = findRaisers()
    .filter(path => !(path in NOT_RAISERS) && !(path in CUT_PENDING))
    .flatMap(path => cuts(path));
  expect(violations).toEqual([]);
});

test('a file that is listed as still cutting owner text does cut it: the list only shrinks', () => {
  const stale = Object.keys(CUT_PENDING).filter(path => !findRaisers().includes(path) || cuts(path).length === 0);
  expect(stale).toEqual([]);
});

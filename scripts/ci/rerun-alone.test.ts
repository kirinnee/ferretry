import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_RED_FILES, MAX_RED_GROUPS, judgeRerun, planRerun, readReports, rerunAlone } from './rerun-alone.ts';
import { mergeLcov, parseJunit, summaryOf } from './test-report.ts';

interface Case {
  readonly file: string;
  readonly name: string;
  readonly failed?: boolean;
  readonly skipped?: boolean;
}

/** A Bun JUnit report: one suite per file, one testcase per test, a failure or skipped child on the others. */
const junit = (cases: readonly Case[]): string => {
  const files = [...new Set(cases.map(c => c.file))];
  const suites = files.map(file => {
    const own = cases.filter(c => c.file === file);
    const body = own
      .map(c =>
        c.failed === true
          ? `<testcase name="${c.name}" classname="x" file="${file}" time="0.1"><failure type="AssertionError"/></testcase>`
          : c.skipped === true
            ? `<testcase name="${c.name}" classname="x" file="${file}" time="0"><skipped/></testcase>`
            : `<testcase name="${c.name}" classname="x" file="${file}" time="0.1"/>`,
      )
      .join('');
    return `<testsuite name="${file}" tests="${own.length}">${body}</testsuite>`;
  });
  return `<?xml version="1.0"?><testsuites>${suites.join('')}</testsuites>`;
};
const log = (fail: number, errors = 0): string =>
  `bun test v1\n 10 pass\n ${String(fail)} fail${errors > 0 ? `\n ${String(errors)} errors` : ''}\nRan 10 tests.\n`;
const report = (cases: readonly Case[], fail = cases.filter(c => c.failed === true).length) => ({
  junit: junit(cases),
  log: log(fail),
});

const red = (file = 'a/x.test.ts', name = 'slow one'): Case => ({ file, name, failed: true });
const green = (file = 'a/x.test.ts', name = 'other'): Case => ({ file, name });
const rerunPlan = (cases: readonly Case[]): Extract<ReturnType<typeof planRerun>, { kind: 'rerun' }> => {
  const plan = planRerun([report(cases)]);
  if (plan.kind !== 'rerun') throw new Error(`rig: ${plan.why}`);
  return plan;
};

describe('which red groups are run again at all', () => {
  test("one red test: its file is named, its case is named, and the group's ran-count is kept", () => {
    const plan = planRerun([
      report([red(), green(), green('b/y.test.ts', 'third'), { file: 'b/y.test.ts', name: 'later', skipped: true }]),
    ]);
    expect(plan).toEqual({ kind: 'rerun', files: ['a/x.test.ts'], cases: ['a/x.test.ts › slow one'], ran: 3 });
  });

  test('no report at all, a missing or empty one, or a missing log: red at once', () => {
    expect(planRerun([]).kind).toBe('red');
    expect(planRerun([{ junit: undefined, log: log(1) }]).kind).toBe('red');
    expect(planRerun([{ junit: '', log: log(1) }]).kind).toBe('red');
    expect(planRerun([{ junit: junit([red()]), log: undefined }]).kind).toBe('red');
  });

  test('a report with no failing test is a crash, not a flake: red at once', () => {
    expect(planRerun([report([green()], 0)]).kind).toBe('red');
  });

  test('errors outside any test, or a fail count the report does not match: red at once', () => {
    expect(planRerun([{ junit: junit([red()]), log: log(1, 2) }]).kind).toBe('red');
    expect(planRerun([{ junit: junit([red()]), log: log(2) }]).kind).toBe('red');
  });

  test(`more than ${String(MAX_RED_FILES)} red files in a group: red at once; exactly ${String(MAX_RED_FILES)} are run again`, () => {
    const many = (n: number): Case[] =>
      Array.from({ length: n }, (_, i) => red(`a/f${String(i)}.test.ts`, `t${String(i)}`));
    expect(planRerun([report(many(MAX_RED_FILES + 1))]).kind).toBe('red');
    expect(planRerun([report(many(MAX_RED_FILES))]).kind).toBe('rerun');
  });

  test('a chunked group is read through its chunks: the failures add up, and one chunk without a report is red at once', () => {
    const chunkA = report([red(), green()]);
    const chunkB = report([green('b/y.test.ts', 'fine')], 0);
    const plan = planRerun([chunkA, chunkB]);
    expect(plan).toEqual({ kind: 'rerun', files: ['a/x.test.ts'], cases: ['a/x.test.ts › slow one'], ran: 3 });
    const killed = planRerun([chunkA, { junit: undefined, log: undefined }]);
    expect(killed.kind).toBe('red');
    expect(killed.kind === 'red' && killed.why).toContain('missing');
  });
});

describe('what the whole group run alone must show', () => {
  const plan = rerunPlan([red(), green(), green('a/x.test.ts', 'third')]);
  const everything = (over: readonly Case[] = []): readonly Case[] => [
    green('a/x.test.ts', 'slow one'),
    green(),
    green('a/x.test.ts', 'third'),
    ...over,
  ];
  const alone = (cases: readonly Case[], exitCode = 0) => ({
    exitCode,
    reports: [{ junit: junit(cases), log: undefined }],
  });

  test('green alone: the whole group ran, all green, the red test passed: the words name the case and say beside others', () => {
    const v = judgeRerun(plan, alone(everything()));
    expect(v.kind).toBe('green-alone');
    expect(v.words).toContain('green alone, red beside others: a/x.test.ts › slow one');
  });

  test('red alone too: red, and the words carry both results', () => {
    const v = judgeRerun(plan, alone([red(), green(), green('a/x.test.ts', 'third')], 1));
    expect(v.kind).toBe('red');
    expect(v.words).toContain('red beside others: a/x.test.ts › slow one');
    expect(v.words).toContain('RED too');
  });

  test('exit non-zero with a clean report, or no report: red', () => {
    expect(judgeRerun(plan, alone(everything(), 1)).kind).toBe('red');
    expect(judgeRerun(plan, { exitCode: 0, reports: [{ junit: undefined, log: undefined }] }).kind).toBe('red');
    expect(judgeRerun(plan, { exitCode: 0, reports: [] }).kind).toBe('red');
  });

  test('FEWER tests ran alone than beside others: red at once', () => {
    const v = judgeRerun(plan, alone([green('a/x.test.ts', 'slow one'), green()]));
    expect(v.kind).toBe('red');
    expect(v.words).toContain('only 2 of 3 tests ran');
  });

  test('red the first time, SKIPPED the second: the test did not run, so it is not passed: red', () => {
    const v = judgeRerun(
      plan,
      alone([{ file: 'a/x.test.ts', name: 'slow one', skipped: true }, green(), green('a/x.test.ts', 'third')]),
    );
    expect(v.kind).toBe('red');
    expect(v.words).toContain('not reported as passed (skipped or absent)');
  });

  test('a skipped test does not count as run: the count of the first run (3) is not reached with one of them skipped', () => {
    const v = judgeRerun(
      plan,
      alone([green('a/x.test.ts', 'slow one'), green(), { file: 'a/x.test.ts', name: 'third', skipped: true }]),
    );
    expect(v.kind).toBe('red');
    expect(v.words).toContain('only 2 of 3 tests ran');
  });

  test('the red test is not reported at all (renamed, or its file did not load): red', () => {
    const v = judgeRerun(plan, alone([green('a/x.test.ts', 'renamed'), green(), green('a/x.test.ts', 'third')]));
    expect(v.kind).toBe('red');
  });
});

describe('the four planted groups of the review (all four were "green alone" with a plain rerun of the red files)', () => {
  // The first run: file b is red whenever file a ran before it in the same process. Run alone WHOLE, a runs before b again: red.
  test('1. files that spoil each other in one process: the whole group alone is red again, so it is red', () => {
    const plan = rerunPlan([
      green('g/a.test.ts', 'leaves something behind'),
      red('g/b.test.ts', 'red whenever its neighbour ran first'),
    ]);
    const v = judgeRerun(plan, {
      exitCode: 1,
      reports: [
        {
          junit: junit([
            green('g/a.test.ts', 'leaves something behind'),
            red('g/b.test.ts', 'red whenever its neighbour ran first'),
          ]),
          log: undefined,
        },
      ],
    });
    expect(v.kind).toBe('red');
  });

  // A leaked process makes test.sh itself end non-zero (its leak check): the exit code decides, whatever the report says.
  test('2. a file that leaves a process behind: test.sh ends non-zero with a clean report: red', () => {
    const plan = rerunPlan([
      red('g/flaky.test.ts', 'one flaky test'),
      green('g/leak.test.ts', 'leaves a process behind'),
    ]);
    const v = judgeRerun(plan, {
      exitCode: 1,
      reports: [
        {
          junit: junit([
            green('g/flaky.test.ts', 'one flaky test'),
            green('g/leak.test.ts', 'leaves a process behind'),
          ]),
          log: undefined,
        },
      ],
    });
    expect(v.kind).toBe('red');
  });

  test('3. red the first time, skipped the second: red', () => {
    const plan = rerunPlan([red('g/s.test.ts', 'red, then skipped')]);
    const v = judgeRerun(plan, {
      exitCode: 0,
      reports: [{ junit: junit([{ file: 'g/s.test.ts', name: 'red, then skipped', skipped: true }]), log: undefined }],
    });
    expect(v.kind).toBe('red');
  });

  test('4. what the rerun sees is what the first run saw: it IS ./scripts/ci/test.sh <tier> <group> (the same sealed home, launch guard, leak check, stall watch)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-'));
    const group = join(dir, 'coverage/unit/groups/g1');
    mkdirSync(group, { recursive: true });
    writeFileSync(join(group, 'junit.xml'), junit([red(), green()]));
    writeFileSync(join(group, 'console.log'), log(1));
    const asked: string[][] = [];
    inDir(dir, () => {
      rerunAlone({ tier: 'unit', group: 'g1', consoleLog: join(dir, 'g1.log'), env: {} }, 1, (tier, name, logFile) => {
        asked.push([tier, name, logFile]);
        return { exitCode: 0 };
      });
    });
    expect(asked).toEqual([['unit', 'g1', 'coverage/preflight/unit-g1.again.log']]);
  });

  test('the rerun gets the very environment the preflight hands every other spawn, not a bare default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-env-'));
    const group = join(dir, 'coverage/unit/groups/g1');
    mkdirSync(group, { recursive: true });
    writeFileSync(join(group, 'junit.xml'), junit([red(), green()]));
    writeFileSync(join(group, 'console.log'), log(1));
    const seen: Array<Readonly<Record<string, string | undefined>>> = [];
    inDir(dir, () => {
      rerunAlone(
        { tier: 'unit', group: 'g1', consoleLog: join(dir, 'g1.log'), env: { ZZ_PROBE: 'yes' } },
        1,
        (_tier, _name, _log, env) => {
          seen.push(env);
          return { exitCode: 0 };
        },
      );
    });
    expect(seen).toEqual([{ ZZ_PROBE: 'yes' }]);
  });
});

const inDir = <T>(dir: string, fn: () => T): T => {
  const here = process.cwd();
  process.chdir(dir);
  try {
    return fn();
  } finally {
    process.chdir(here);
  }
};

describe('the run itself, in a folder of its own', () => {
  const rig = (): { dir: string; group: string; consoleLog: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-'));
    const group = join(dir, 'coverage/unit/groups/g1');
    mkdirSync(group, { recursive: true });
    writeFileSync(join(group, 'junit.xml'), junit([red(), green()]));
    writeFileSync(join(group, 'console.log'), log(1));
    return { dir, group, consoleLog: join(dir, 'g1.log') };
  };

  test('green alone: the first reports are kept as junit.first.xml, and the new ones are read', () => {
    const { dir, group, consoleLog } = rig();
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'unit', group: 'g1', consoleLog, env: {} }, 1, () => {
        writeFileSync(join(group, 'junit.xml'), junit([green('a/x.test.ts', 'slow one'), green()]));
        return { exitCode: 0 };
      }),
    );
    expect(out.verdict.kind).toBe('green-alone');
    expect(readFileSync(join(group, 'junit.first.xml'), 'utf8')).toContain('<failure');
    expect(readFileSync(join(group, 'junit.xml'), 'utf8')).not.toContain('<failure');
  });

  test('a rerun that is red leaves the group red and both results in the words', () => {
    const { dir, group, consoleLog } = rig();
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'unit', group: 'g1', consoleLog, env: {} }, 1, () => {
        writeFileSync(join(group, 'junit.xml'), junit([red(), green()]));
        return { exitCode: 1 };
      }),
    );
    expect(out.verdict.kind).toBe('red');
    expect(out.verdict.words).toContain('red beside others');
    expect(out.verdict.words).toContain('RED too');
  });

  test(`more than ${String(MAX_RED_GROUPS)} red groups in the whole run: nothing is run again`, () => {
    const { dir, consoleLog } = rig();
    let ran = 0;
    const out = inDir(dir, () =>
      rerunAlone(
        { tier: 'unit', group: 'g1', consoleLog, env: {} },
        MAX_RED_GROUPS + 1,
        () => ((ran += 1), { exitCode: 0 }),
      ),
    );
    expect(out.verdict.kind).toBe('red');
    expect(ran).toBe(0);
    expect(
      inDir(dir, () =>
        rerunAlone({ tier: 'unit', group: 'g1', consoleLog, env: {} }, MAX_RED_GROUPS, () => ({ exitCode: 1 })),
      ).verdict.kind,
    ).toBe('red');
  });

  test('a group with no report is not run at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-none-'));
    const consoleLog = join(dir, 'g.log');
    writeFileSync(consoleLog, log(1));
    let ran = 0;
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'unit', group: 'gone', consoleLog, env: {} }, 1, () => ((ran += 1), { exitCode: 0 })),
    );
    expect(out.verdict.kind).toBe('red');
    expect(ran).toBe(0);
  });

  test("a chunked int group: its chunk folders are read, and each chunk's first report is kept", () => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-chunks-'));
    const root = join(dir, 'coverage/int/groups/g2');
    for (const [index, cases] of [
      [0, [red(), green()]],
      [1, [green('b/y.test.ts', 'fine')]],
    ] as const) {
      const chunk = join(root, `chunk-${String(index)}`);
      mkdirSync(chunk, { recursive: true });
      writeFileSync(join(chunk, 'junit.xml'), junit(cases));
      writeFileSync(join(chunk, 'console.log'), log(index === 0 ? 1 : 0));
    }
    expect(readReports(root)).toHaveLength(2);
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'int', group: 'g2', consoleLog: join(dir, 'g2.log'), env: {} }, 1, () => {
        writeFileSync(join(root, 'chunk-0', 'junit.xml'), junit([green('a/x.test.ts', 'slow one'), green()]));
        return { exitCode: 0 };
      }),
    );
    expect(out.verdict.kind).toBe('green-alone');
    expect(existsSync(join(root, 'chunk-0', 'junit.first.xml'))).toBe(true);
    expect(existsSync(join(root, 'chunk-1', 'junit.first.xml'))).toBe(true);
  });
});

describe('the shared readers (moved out of quarantine.ts unchanged, plus the skipped child)', () => {
  test('the report: a describe is part of the name, a failure child makes it red, a skipped child makes it skipped, entities are decoded', () => {
    const xml =
      '<testsuites><testsuite name="a.test.ts"><testsuite name="when &lt;x&gt;"><testcase name="does it" file="a.test.ts"><failure/></testcase><testcase name="fine" file="a.test.ts"/><testcase name="later" file="a.test.ts"><skipped/></testcase></testsuite></testsuite></testsuites>';
    expect(parseJunit(xml)).toEqual([
      { file: 'a.test.ts', name: 'when <x> > does it', failed: true, skipped: false },
      { file: 'a.test.ts', name: 'when <x> > fine', failed: false, skipped: false },
      { file: 'a.test.ts', name: 'when <x> > later', failed: false, skipped: true },
    ]);
  });

  test('the summary: the last fail and errors counts, zero when absent', () => {
    expect(summaryOf(' 5 pass\n 2 fail\n 1 error\n')).toEqual({ fail: 2, errors: 1 });
    expect(summaryOf('nothing')).toEqual({ fail: 0, errors: 0 });
  });

  test('the ledger merge (quarantine.ts uses it): the first run owns the line set, the rerun only turns lines to hit', () => {
    const first = 'TN:\nSF:a.ts\nFNF:1\nFNH:0\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n';
    const second = 'TN:\nSF:a.ts\nFNF:1\nFNH:1\nDA:2,3\nDA:9,0\nLF:2\nLH:1\nend_of_record\n';
    const merged = mergeLcov(first, second);
    expect(merged).toContain('DA:2,3');
    expect(merged).not.toContain('DA:9,0');
    expect(merged).toContain('FNH:1');
  });
});

import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_RED_FILES, judgeRerun, planRerun, rerunAlone } from './rerun-alone.ts';
import { mergeLcov, parseJunit, summaryOf } from './test-report.ts';

interface Case {
  readonly file: string;
  readonly name: string;
  readonly failed?: boolean;
}

/** A Bun JUnit report: one suite per file, one testcase per test, a failure child on a red one. */
const junit = (cases: readonly Case[]): string => {
  const files = [...new Set(cases.map(c => c.file))];
  const suites = files.map(file => {
    const own = cases.filter(c => c.file === file);
    const body = own
      .map(c =>
        c.failed === true
          ? `<testcase name="${c.name}" classname="x" file="${file}" time="0.1"><failure type="AssertionError"/></testcase>`
          : `<testcase name="${c.name}" classname="x" file="${file}" time="0.1"/>`,
      )
      .join('');
    return `<testsuite name="${file}" tests="${own.length}">${body}</testsuite>`;
  });
  return `<?xml version="1.0"?><testsuites>${suites.join('')}</testsuites>`;
};
const log = (fail: number, errors = 0): string =>
  `bun test v1\n 10 pass\n ${String(fail)} fail${errors > 0 ? `\n ${String(errors)} errors` : ''}\nRan 10 tests.\n`;

const red = (file = 'a/x.test.ts', name = 'slow one'): Case => ({ file, name, failed: true });
const green = (file = 'a/x.test.ts', name = 'other'): Case => ({ file, name });

describe('which red groups are run again at all', () => {
  test('one red test: its file is run again and its cases are named', () => {
    const plan = planRerun({ junit: junit([red(), green()]), log: log(1) });
    expect(plan).toEqual({ kind: 'rerun', files: ['a/x.test.ts'], cases: ['a/x.test.ts › slow one'], testsInFiles: 2 });
  });

  test('no report, or no log: red at once, nothing run', () => {
    expect(planRerun({ junit: undefined, log: log(1) }).kind).toBe('red');
    expect(planRerun({ junit: '', log: log(1) }).kind).toBe('red');
    expect(planRerun({ junit: junit([red()]), log: undefined }).kind).toBe('red');
  });

  test('a report with no failing test is a crash, not a flake: red at once', () => {
    expect(planRerun({ junit: junit([green()]), log: log(0) }).kind).toBe('red');
  });

  test('errors outside any test, or a fail count the report does not match: red at once', () => {
    expect(planRerun({ junit: junit([red()]), log: log(1, 2) }).kind).toBe('red');
    expect(planRerun({ junit: junit([red()]), log: log(2) }).kind).toBe('red');
  });

  test(`more than ${String(MAX_RED_FILES)} red files: red at once; exactly ${String(MAX_RED_FILES)} are run again`, () => {
    const many = (n: number): Case[] =>
      Array.from({ length: n }, (_, i) => red(`a/f${String(i)}.test.ts`, `t${String(i)}`));
    expect(planRerun({ junit: junit(many(MAX_RED_FILES + 1)), log: log(MAX_RED_FILES + 1) }).kind).toBe('red');
    const plan = planRerun({ junit: junit(many(MAX_RED_FILES)), log: log(MAX_RED_FILES) });
    expect(plan.kind).toBe('rerun');
  });
});

describe('what the run alone must show', () => {
  const plan = planRerun({ junit: junit([red(), green(), green('a/x.test.ts', 'third')]), log: log(1) });
  if (plan.kind !== 'rerun') throw new Error('rig');

  test('green alone: all tests ran, all green, the red one passed: the words name the case and say beside others', () => {
    const v = judgeRerun(plan, {
      exitCode: 0,
      junit: junit([green('a/x.test.ts', 'slow one'), green(), green('a/x.test.ts', 'third')]),
    });
    expect(v.kind).toBe('green-alone');
    expect(v.words).toContain('green alone, red beside others: a/x.test.ts › slow one');
  });

  test('red alone too: red, and the words carry both results', () => {
    const v = judgeRerun(plan, { exitCode: 1, junit: junit([red(), green(), green('a/x.test.ts', 'third')]) });
    expect(v.kind).toBe('red');
    expect(v.words).toContain('red beside others: a/x.test.ts › slow one');
    expect(v.words).toContain('RED too');
  });

  test('exit non-zero with a clean report, or no report: red', () => {
    const ok = junit([green('a/x.test.ts', 'slow one'), green(), green('a/x.test.ts', 'third')]);
    expect(judgeRerun(plan, { exitCode: 1, junit: ok }).kind).toBe('red');
    expect(judgeRerun(plan, { exitCode: 0, junit: undefined }).kind).toBe('red');
  });

  test('fewer tests ran alone than beside others: red at once', () => {
    const v = judgeRerun(plan, { exitCode: 0, junit: junit([green('a/x.test.ts', 'slow one')]) });
    expect(v.kind).toBe('red');
    expect(v.words).toContain('only 1 of 3 tests ran');
  });

  test('the test that was red is not reported as passed: red', () => {
    const v = judgeRerun(plan, {
      exitCode: 0,
      junit: junit([green('a/x.test.ts', 'renamed'), green(), green('a/x.test.ts', 'third')]),
    });
    expect(v.kind).toBe('red');
  });
});

describe('the run itself, in a folder of its own', () => {
  const lcov = (hit: number): string =>
    `TN:\nSF:lib/a.ts\nFNF:1\nFNH:1\nDA:1,1\nDA:2,${String(hit)}\nLF:2\nLH:${hit > 0 ? '2' : '1'}\nend_of_record\n`;
  const rig = (): { dir: string; group: string; consoleLog: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-'));
    const group = join(dir, 'coverage/unit/groups/g1');
    mkdirSync(group, { recursive: true });
    writeFileSync(join(group, 'junit.xml'), junit([red(), green()]));
    writeFileSync(join(group, 'bunfig.toml'), 'coverageDir = "x"\n');
    writeFileSync(join(group, 'lcov.info'), lcov(0));
    const consoleLog = join(dir, 'g1.log');
    writeFileSync(consoleLog, log(1));
    return { dir, group, consoleLog };
  };
  const inDir = <T>(dir: string, fn: () => T): T => {
    const here = process.cwd();
    process.chdir(dir);
    try {
      return fn();
    } finally {
      process.chdir(here);
    }
  };

  test("runs the red file with the group's own bunfig and merges the ledger: green alone", () => {
    const { dir, group, consoleLog } = rig();
    const seen: string[][] = [];
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'unit', group: 'g1', consoleLog }, args => {
        seen.push([...args]);
        writeFileSync(join(group, 'junit.rerun.xml'), junit([green('a/x.test.ts', 'slow one'), green()]));
        writeFileSync(join(group, 'lcov.info'), lcov(1));
        return { exitCode: 0 };
      }),
    );
    expect(out.verdict.kind).toBe('green-alone');
    expect(out.merged).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('./a/x.test.ts');
    expect(seen[0]?.some(a => a.startsWith('--config=') && a.endsWith('bunfig.toml'))).toBe(true);
    expect(seen[0]).not.toContain('--timeout');
    expect(readFileSync(join(group, 'lcov.info'), 'utf8')).toContain('DA:2,1');
  });

  test('the int tier gets the same 120 s limit scripts/ci/test.sh gives it', () => {
    const { dir, group, consoleLog } = rig();
    const intGroup = join(dir, 'coverage/int/groups/g1');
    mkdirSync(intGroup, { recursive: true });
    for (const name of ['junit.xml', 'bunfig.toml', 'lcov.info'])
      writeFileSync(join(intGroup, name), readFileSync(join(group, name)));
    const seen: string[][] = [];
    inDir(dir, () =>
      rerunAlone({ tier: 'int', group: 'g1', consoleLog }, args => (seen.push([...args]), { exitCode: 0 })),
    );
    expect(seen[0]?.join(' ')).toContain('--timeout 120000');
  });

  test('a rerun that is red leaves the group red and the ledger as the first run left it', () => {
    const { dir, group, consoleLog } = rig();
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'unit', group: 'g1', consoleLog }, () => {
        writeFileSync(join(group, 'junit.rerun.xml'), junit([red(), green()]));
        return { exitCode: 1 };
      }),
    );
    expect(out.verdict.kind).toBe('red');
    expect(existsSync(join(group, 'lcov.info'))).toBe(true);
    expect(readFileSync(join(group, 'lcov.info'), 'utf8')).toContain('DA:2,0');
  });

  test('a group with no report is not run at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rerun-alone-none-'));
    const consoleLog = join(dir, 'g.log');
    writeFileSync(consoleLog, log(1));
    let ran = 0;
    const out = inDir(dir, () =>
      rerunAlone({ tier: 'unit', group: 'gone', consoleLog }, () => ((ran += 1), { exitCode: 0 })),
    );
    expect(out.verdict.kind).toBe('red');
    expect(ran).toBe(0);
  });
});

describe('the shared readers (moved out of quarantine.ts unchanged)', () => {
  test('the report: a describe is part of the name, a failure child makes it red, entities are decoded', () => {
    const xml =
      '<testsuites><testsuite name="a.test.ts"><testsuite name="when &lt;x&gt;"><testcase name="does it" file="a.test.ts"><failure/></testcase><testcase name="fine" file="a.test.ts"/></testsuite></testsuite></testsuites>';
    expect(parseJunit(xml)).toEqual([
      { file: 'a.test.ts', name: 'when <x> > does it', failed: true },
      { file: 'a.test.ts', name: 'when <x> > fine', failed: false },
    ]);
  });

  test('the summary: the last fail and errors counts, zero when absent', () => {
    expect(summaryOf(' 5 pass\n 2 fail\n 1 error\n')).toEqual({ fail: 2, errors: 1 });
    expect(summaryOf('nothing')).toEqual({ fail: 0, errors: 0 });
  });

  test('the ledger merge: the first run owns the line set, the rerun only turns lines to hit', () => {
    const first = 'TN:\nSF:a.ts\nFNF:1\nFNH:0\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n';
    const second = 'TN:\nSF:a.ts\nFNF:1\nFNH:1\nDA:2,3\nDA:9,0\nLF:2\nLH:1\nend_of_record\n';
    const merged = mergeLcov(first, second);
    expect(merged).toContain('DA:2,3');
    expect(merged).not.toContain('DA:9,0');
    expect(merged).toContain('FNH:1');
  });
});

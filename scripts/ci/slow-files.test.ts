import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  type Alone,
  judge,
  judgeAlone,
  MAX_RERUNS,
  parseAllow,
  prune,
  rerunPlan,
  SLOW_FILE_SECONDS,
  tierOf,
} from './slow-files.ts';

const measured = (rows: Record<string, number>) => new Map(Object.entries(rows));

test('a file over 30 s that is not listed fails, naming the file and the way out', () => {
  const { failures } = judge(measured({ 'a/slow.test.ts': 41, 'a/fast.test.ts': 29.9 }), new Map());
  expect(failures).toHaveLength(1);
  expect(failures[0]).toContain('a/slow.test.ts takes 41 s');
  expect(failures[0]).toContain('fake clock');
});

test('exactly 30 s passes, and a listed file may take its cap but not more', () => {
  const allow = parseAllow('# c\n120\ta/old.test.ts\n');
  expect(judge(measured({ 'x.test.ts': SLOW_FILE_SECONDS }), allow).failures).toEqual([]);
  expect(judge(measured({ 'a/old.test.ts': 120 }), allow).failures).toEqual([]);
  const grown = judge(measured({ 'a/old.test.ts': 121 }), allow).failures;
  expect(grown[0]).toContain('grew to 121 s');
});

test('a listed file that got fast, or is gone, is a warning that names its line, never a failure', () => {
  const allow = parseAllow('120\ta/cut.test.ts\n90\ta/deleted.test.ts\n');
  const { failures, warnings } = judge(measured({ 'a/cut.test.ts': 12 }), allow, file => file !== 'a/deleted.test.ts');
  expect(failures).toEqual([]);
  expect(warnings).toHaveLength(2);
  expect(warnings.join('\n')).toContain('a/cut.test.ts is now 12 s');
  expect(warnings.join('\n')).toContain('a/deleted.test.ts is gone');
});

test('a row for a file no longer in the tree is ignored, and a bad allow row throws', () => {
  expect(judge(measured({ 'gone.test.ts': 500 }), new Map(), () => false).failures).toEqual([]);
  expect(() => parseAllow('ten\tfile.ts\n')).toThrow('slow-files.txt:1');
});

test('prune drops the lines of deleted or now-fast files and keeps comments and the rest', () => {
  const text = '# ratchet\n120\ta/cut.test.ts\n90\ta/gone.test.ts\n200\ta/still.test.ts\n';
  const result = prune(
    text,
    measured({ 'a/cut.test.ts': 9, 'a/still.test.ts': 190 }),
    file => file !== 'a/gone.test.ts',
  );
  expect(result.dropped.sort()).toEqual(['a/cut.test.ts', 'a/gone.test.ts']);
  expect(result.text).toBe('# ratchet\n200\ta/still.test.ts\n');
});

// THE SECOND LOOK ALONE: a file over its line in a shared run is run once more by itself, and only that number judges it.
const rerunWith = (answers: Record<string, Alone>) => {
  const asked: string[] = [];
  return {
    asked,
    rerun: async (file: string): Promise<Alone> => {
      asked.push(file);
      return answers[file] ?? { failed: 'no answer in this test' };
    },
  };
};

test('a file over 30 s beside others but under it alone is a warning with BOTH numbers and a summary line, not a failure', async () => {
  const r = rerunWith({ 'a/slow.test.ts': { seconds: 14 } });
  const verdict = await judgeAlone(measured({ 'a/slow.test.ts': 33 }), new Map(), r.rerun);
  expect(verdict.failures).toEqual([]);
  expect(r.asked).toEqual(['a/slow.test.ts']);
  expect(verdict.warnings.join('\n')).toContain('33 s beside others, 14 s alone');
  expect(verdict.summary).toHaveLength(1);
  expect(verdict.summary[0]).toContain('33 s beside others, 14 s alone');
});

test('over the line alone too is red, with both numbers', async () => {
  const r = rerunWith({ 'a/slow.test.ts': { seconds: 31 } });
  const verdict = await judgeAlone(measured({ 'a/slow.test.ts': 33 }), new Map(), r.rerun);
  expect(verdict.failures).toHaveLength(1);
  expect(verdict.failures[0]).toContain('33 s beside others and 31 s alone');
  expect(verdict.summary).toEqual([]);
});

test('a second run that failed, was killed or left no report is red, never a pass', async () => {
  for (const reason of [
    'the second run ended red (exit 1)',
    'the second run was killed (SIGTERM)',
    'the second run left no report',
  ]) {
    const r = rerunWith({ 'a/slow.test.ts': { failed: reason } });
    const verdict = await judgeAlone(measured({ 'a/slow.test.ts': 40 }), new Map(), r.rerun);
    expect(verdict.failures).toHaveLength(1);
    expect(verdict.failures[0]).toContain(reason);
    expect(verdict.failures[0]).toContain('40 s beside others');
  }
});

test('more than 3 files over their line in one run is red with NO second run (it is no accident)', async () => {
  const rows = Object.fromEntries(Array.from({ length: MAX_RERUNS + 1 }, (_, n) => [`a/slow${n}.test.ts`, 45]));
  const r = rerunWith({});
  const verdict = await judgeAlone(measured(rows), new Map(), r.rerun);
  expect(r.asked).toEqual([]);
  expect(verdict.failures.length).toBeGreaterThan(MAX_RERUNS);
  expect(verdict.failures.join('\n')).toContain('more than 3');
  // exactly 3 are still looked at again
  const three = rerunWith({
    'a/slow0.test.ts': { seconds: 10 },
    'a/slow1.test.ts': { seconds: 10 },
    'a/slow2.test.ts': { seconds: 10 },
  });
  const ok = await judgeAlone(
    measured(Object.fromEntries(Object.entries(rows).slice(0, MAX_RERUNS))),
    new Map(),
    three.rerun,
  );
  expect(three.asked).toHaveLength(MAX_RERUNS);
  expect(ok.failures).toEqual([]);
});

test('a file that is not over its line is never run again, and the run is judged exactly as before', async () => {
  const allow = parseAllow('120\ta/old.test.ts\n');
  const r = rerunWith({});
  const verdict = await judgeAlone(
    measured({ 'a/old.test.ts': 120, 'a/fast.test.ts': 12, 'x.test.ts': SLOW_FILE_SECONDS }),
    allow,
    r.rerun,
  );
  expect(r.asked).toEqual([]);
  expect(verdict.failures).toEqual([]);
});

test('a listed file past its cap is run again alone and judged against the same cap, with no headroom added', async () => {
  const allow = parseAllow('120\ta/old.test.ts\n');
  const r = rerunWith({ 'a/old.test.ts': { seconds: 121 } });
  const verdict = await judgeAlone(measured({ 'a/old.test.ts': 150 }), allow, r.rerun);
  expect(verdict.failures).toHaveLength(1);
  expect(verdict.failures[0]).toContain('150 s beside others and 121 s alone');
  const cleared = await judgeAlone(
    measured({ 'a/old.test.ts': 150 }),
    allow,
    rerunWith({ 'a/old.test.ts': { seconds: 119 } }).rerun,
  );
  expect(cleared.failures).toEqual([]);
});

test('judge keeps its exact old verdicts and now also names the files over their line', () => {
  const verdict = judge(measured({ 'a/slow.test.ts': 41, 'a/fast.test.ts': 29.9 }), new Map());
  expect(verdict.over).toEqual(['a/slow.test.ts']);
  expect(verdict.failures).toHaveLength(1);
});

test("the second run is the group's own command: its tier's config and timeout, no coverage, its report outside coverage/", () => {
  expect(tierOf('packages/x/tests/unit/a.test.ts')).toBe('unit');
  expect(tierOf('packages/x/tests/integration/a.test.ts')).toBe('int');
  expect(tierOf('scripts/ci/a.test.ts')).toBe('scripts');
  expect(tierOf('docs/a.test.ts')).toBeUndefined();
  const unit = rerunPlan('packages/x/tests/unit/a.test.ts', '/tmp/fy-slow-alone-1');
  expect(unit?.argv).toContain('--config=bunfig.unit.toml');
  const int = rerunPlan('packages/x/tests/integration/a.test.ts', '/tmp/fy-slow-alone-1');
  expect(int?.argv).toContain('--config=bunfig.int.toml');
  expect(int?.argv.join(' ')).toContain('--timeout 120000');
  for (const plan of [unit, int, rerunPlan('scripts/ci/a.test.ts', '/tmp/fy-slow-alone-1')]) {
    expect(plan?.argv).not.toContain('--coverage');
    expect(plan?.argv[0]).toBe('./scripts/test/swept.sh');
    expect(plan?.report.startsWith('/tmp/fy-slow-alone-1/')).toBe(true);
    expect(plan?.report).not.toContain('coverage/');
  }
});

test('every caller still runs the gate through "slow-files.ts junit", which now looks again by itself (quick.sh, integration.sh, preflight.ts)', () => {
  for (const caller of ['scripts/ci/quick.sh', 'scripts/ci/integration.sh', 'scripts/ci/preflight.ts'])
    expect(readFileSync(caller, 'utf8')).toContain('slow-files.ts');
  expect(readFileSync('scripts/ci/preflight.ts', 'utf8')).toMatch(/slow-files\.ts',\s*'junit'/u);
});

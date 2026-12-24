import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  type Alone,
  formatLooks,
  judge,
  judgeAlone,
  junitRan,
  MAX_RERUNS,
  parseAllow,
  parseLooks,
  prune,
  rerunPlan,
  SLOW_FILE_SECONDS,
  secondLooks,
  secondRunFailure,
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

// THE SECOND LOOK ALONE: a file over its line in a shared run is run once more by itself, at the end of its own test job, and only that
// number judges it. The judge reads what the job recorded.
const looksOf = (rows: Record<string, Alone>) => new Map(Object.entries(rows));
const ran = (rows: Record<string, number>) => new Map(Object.entries(rows));

test('over 30 s beside others but under it alone is a warning with BOTH numbers and a summary line, not a failure', () => {
  const v = judgeAlone(
    measured({ 'a/slow.test.ts': 33 }),
    new Map(),
    looksOf({ 'a/slow.test.ts': { seconds: 14, ran: 4 } }),
    ran({ 'a/slow.test.ts': 4 }),
  );
  expect(v.failures).toEqual([]);
  expect(v.warnings.join('\n')).toContain('33 s beside others, 14 s alone');
  expect(v.summary).toHaveLength(1);
  expect(v.summary[0]).toContain('33 s beside others, 14 s alone');
});

test('over the line alone too is red, with both numbers', () => {
  const v = judgeAlone(
    measured({ 'a/slow.test.ts': 33 }),
    new Map(),
    looksOf({ 'a/slow.test.ts': { seconds: 31, ran: 4 } }),
    ran({ 'a/slow.test.ts': 4 }),
  );
  expect(v.failures).toHaveLength(1);
  expect(v.failures[0]).toContain('33 s beside others and 31 s alone');
  expect(v.summary).toEqual([]);
});

test('a second run that SKIPS tests the first run ran measured nothing: red, however fast it looks (the Codex that only the test job installs)', () => {
  const v = judgeAlone(
    measured({ 'a/codex-real.test.ts': 40 }),
    new Map(),
    looksOf({ 'a/codex-real.test.ts': { seconds: 2, ran: 2 } }),
    ran({ 'a/codex-real.test.ts': 5 }),
  );
  expect(v.failures).toHaveLength(1);
  expect(v.failures[0]).toContain('the second run skipped 3 tests (2 of 5 ran)');
  expect(v.summary).toEqual([]);
  // a second run in which nothing ran at all is red too, and as many tests as before is fine
  expect(
    judgeAlone(
      measured({ 'a/x.test.ts': 40 }),
      new Map(),
      looksOf({ 'a/x.test.ts': { seconds: 0, ran: 0 } }),
      ran({ 'a/x.test.ts': 0 }),
    ).failures,
  ).toHaveLength(1);
  expect(
    judgeAlone(
      measured({ 'a/x.test.ts': 40 }),
      new Map(),
      looksOf({ 'a/x.test.ts': { seconds: 9, ran: 5 } }),
      ran({ 'a/x.test.ts': 5 }),
    ).failures,
  ).toEqual([]);
});

test('a second run that died says killed with its exit code and never quotes a log line; a red one drops the group markers', () => {
  expect(secondRunFailure(137, null, '::group::a/b.test.ts:\n')).toBe('the second run was killed (signal 9, exit 137)');
  expect(secondRunFailure(143, null, 'x')).toBe('the second run was killed (signal 15, exit 143)');
  expect(secondRunFailure(null, 'SIGTERM', 'x')).toBe('the second run was killed (SIGTERM, exit null)');
  expect(secondRunFailure(1, null, '::group::a/b.test.ts:\n 1 fail\n::endgroup::')).toBe(
    'the second run ended red (exit 1): 1 fail',
  );
  expect(secondRunFailure(1, null, '')).toBe('the second run ended red (exit 1)');
});

test('a second run that failed, was killed or left no report is red, never a pass', () => {
  for (const reason of [
    'the second run ended red (exit 1)',
    'the second run was killed (SIGTERM)',
    'the second run left no report',
  ]) {
    const v = judgeAlone(
      measured({ 'a/slow.test.ts': 40 }),
      new Map(),
      looksOf({ 'a/slow.test.ts': { failed: reason } }),
      ran({ 'a/slow.test.ts': 4 }),
    );
    expect(v.failures).toHaveLength(1);
    expect(v.failures[0]).toContain(reason);
    expect(v.failures[0]).toContain('40 s beside others');
  }
});

test('a file over its line with NO second run recorded (the job was cut or lost) is red', () => {
  const v = judgeAlone(measured({ 'a/slow.test.ts': 40 }), new Map(), new Map(), ran({ 'a/slow.test.ts': 4 }));
  expect(v.failures).toHaveLength(1);
  expect(v.failures[0]).toContain('no second run alone was recorded');
});

test('more than 3 files over their line in one job is red with NO second run (it is no accident); exactly 3 are still looked at', async () => {
  const names = Array.from({ length: MAX_RERUNS + 1 }, (_, n) => `a/slow${n}.test.ts`);
  const asked: string[] = [];
  const run = async (file: string): Promise<Alone> => {
    asked.push(file);
    return { seconds: 10, ran: 4 };
  };
  const many = await secondLooks(names, run);
  expect(asked).toEqual([]);
  const v = judgeAlone(measured(Object.fromEntries(names.map(n => [n, 45]))), new Map(), many, new Map());
  expect(v.failures).toHaveLength(MAX_RERUNS + 1);
  expect(v.failures.join('\n')).toContain('more than 3');
  const three = await secondLooks(names.slice(0, MAX_RERUNS), run);
  expect(asked).toHaveLength(MAX_RERUNS);
  expect(
    judgeAlone(
      measured(Object.fromEntries(names.slice(0, MAX_RERUNS).map(n => [n, 45]))),
      new Map(),
      three,
      ran(Object.fromEntries(names.map(n => [n, 4]))),
    ).failures,
  ).toEqual([]);
});

test('a file that is not over its line needs no second look, and a listed file past its cap is judged against the same cap with no headroom added', () => {
  const allow = parseAllow('120\ta/old.test.ts\n');
  expect(
    judgeAlone(
      measured({ 'a/old.test.ts': 120, 'a/fast.test.ts': 12, 'x.test.ts': SLOW_FILE_SECONDS }),
      allow,
      new Map(),
      new Map(),
    ).failures,
  ).toEqual([]);
  const past = looksOf({ 'a/old.test.ts': { seconds: 121, ran: 3 } });
  expect(
    judgeAlone(measured({ 'a/old.test.ts': 150 }), allow, past, ran({ 'a/old.test.ts': 3 })).failures[0],
  ).toContain('150 s beside others and 121 s alone');
  expect(
    judgeAlone(
      measured({ 'a/old.test.ts': 150 }),
      allow,
      looksOf({ 'a/old.test.ts': { seconds: 119, ran: 3 } }),
      ran({ 'a/old.test.ts': 3 }),
    ).failures,
  ).toEqual([]);
});

test('judge keeps its exact old verdicts and now also names the files over their line', () => {
  const verdict = judge(measured({ 'a/slow.test.ts': 41, 'a/fast.test.ts': 29.9 }), new Map());
  expect(verdict.over).toEqual(['a/slow.test.ts']);
  expect(verdict.failures).toHaveLength(1);
});

test('the records a job uploads read back exactly, and a damaged one throws (never "nothing over")', () => {
  const looks = looksOf({
    'a/ok.test.ts': { seconds: 14.5, ran: 4 },
    'a/bad.test.ts': { failed: 'the second run ended red (exit 1): a\tb\nc' },
    'a/many.test.ts': { tooMany: 5 },
  });
  const back = parseLooks(formatLooks(looks));
  expect(back.get('a/ok.test.ts')).toEqual({ seconds: 14.5, ran: 4 });
  expect(back.get('a/bad.test.ts')).toEqual({ failed: 'the second run ended red (exit 1): a b c' });
  expect(back.get('a/many.test.ts')).toEqual({ tooMany: 5 });
  expect(() => parseLooks('a/x.test.ts\tok\tnot-a-number\t3\t\n')).toThrow('slow-alone record');
  expect(() => parseLooks('only-one-column\n')).toThrow('slow-alone record');
});

test('a test with a skipped child did not run: junitRan counts what really ran, per file', () => {
  const xml = `<testsuites><testsuite name="x">
<testcase name="a" classname="x" time="1.2" file="a/real.test.ts"/>
<testcase name="b" classname="x" time="0" file="a/real.test.ts"><skipped/></testcase>
<testcase name="c" classname="x" time="3" file="a/real.test.ts"><failure message="no"/></testcase>
<testcase name="d" classname="x" time="0" file="a/other.test.ts"><skipped/></testcase>
</testsuite></testsuites>`;
  const counted = junitRan(xml);
  expect(counted.get('a/real.test.ts')).toBe(2);
  expect(counted.get('a/other.test.ts')).toBe(0);
});

test("the second run is the group's own command: through stall-watch, its tier's config and timeout, no coverage, its report outside coverage/", () => {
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
    expect(plan?.argv.slice(0, 3)).toEqual(['./scripts/test/swept.sh', 'bun', 'scripts/test/stall-watch.ts']);
    expect(plan?.report.startsWith('/tmp/fy-slow-alone-1/')).toBe(true);
    expect(plan?.report).not.toContain('coverage/');
  }
});

test('preflight and a local run keep calling "slow-files.ts junit" (the second run then happens inside it, after their tests)', () => {
  expect(readFileSync('scripts/ci/preflight.ts', 'utf8')).toMatch(/slow-files\.ts',\s*'junit'/u);
  expect(readFileSync('scripts/ci/preflight.ts', 'utf8')).not.toContain('--recorded');
});

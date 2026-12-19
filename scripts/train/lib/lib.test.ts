import { describe, expect, test } from 'bun:test';
import { dueAlarms } from './alarms.ts';
import { attribute, classify, type FailedJob, packageOf, reaches, tierOfFile } from './attribution.ts';
import * as bisect from './bisect.ts';
import { etaMinutes } from './board.ts';
import { IllegalMove, MOVES, canMove, isEnd, move } from './machine.ts';
import { formatManifest, landSubject, parseManifest, trainBranch, trainNumberOf, trainTitle } from './manifest.ts';
import { bodyDependencies, dependantsOf, order, stackParent, withDependsOn } from './order.ts';
import {
  type FileStatus,
  type ProbeResult,
  parseProbeResult,
  probeLabel,
  readProbe,
  runNameHasLabel,
} from './probe.ts';
import { buildReport, percentile } from './report.ts';
import { bool, num, obj, read, str } from './schema.ts';
import { classify as classifyPrs, decideCut, nextCutBy } from './select.ts';
import { addDays, clockText, inDay, instantAt, localOf, nextLocalTime, nightCutPassed, nightKey } from './time.ts';
import { type Phase, type PrInfo } from './types.ts';
import { loadConfig } from '../tests/world.ts';

const PT = 'America/Los_Angeles';
const window = { zone: PT, from: '08:00', to: '23:00' };
const pr = (number: number, over: Partial<PrInfo> = {}): PrInfo => ({
  number,
  title: `PR ${number}`,
  body: '',
  headRef: `feat/${number}`,
  headSha: `ab${number}c0de1`,
  baseRef: 'rebuild/5.0-after',
  labels: ['ready'],
  draft: false,
  createdAt: '2026-12-18T10:00:00Z',
  readyAt: `2026-12-18T1${number % 10}:00:00Z`,
  readyCi: { state: 'success', at: '2026-12-18T20:00:00Z' },
  url: `https://x/${number}`,
  ...over,
});

describe('schema', () => {
  const shape = obj({ a: num({ min: 1 }), nested: obj({ b: bool, c: str() }) });
  test('a good value parses; every problem names its path', () => {
    expect(read(shape, { a: 2, nested: { b: true, c: 'x' } }).ok).toBe(true);
    expect(read(shape, { a: 0, nested: { b: true, c: 'x' } })).toEqual({
      ok: false,
      errors: ['a: expected at least 1, got 0'],
    });
    expect(read(shape, { a: 2, nested: { b: 'yes', c: 'x' } })).toEqual({
      ok: false,
      errors: ['nested.b: expected true or false, got string'],
    });
    expect(read(shape, { a: 2, nested: { b: true } })).toEqual({ ok: false, errors: ['nested.c: missing'] });
    expect(read(shape, { a: 2, nested: { b: true, c: 'x' }, z: 1 })).toEqual({ ok: false, errors: ['z: unknown key'] });
  });
});

describe('time (America/Los_Angeles, DST included)', () => {
  test('local time and the offset follow the zone', () => {
    expect(localOf(new Date('2026-12-18T20:00:00Z'), PT)).toEqual({ date: '2026-12-18', minutes: 12 * 60 });
    expect(localOf(new Date('2026-07-18T19:00:00Z'), PT)).toEqual({ date: '2026-07-18', minutes: 12 * 60 }); // PDT
  });
  test('instantAt inverts it, in winter and in summer', () => {
    expect(instantAt('2026-12-18', 3 * 60, PT).toISOString()).toBe('2026-12-18T11:00:00.000Z');
    expect(instantAt('2026-07-18', 3 * 60, PT).toISOString()).toBe('2026-07-18T10:00:00.000Z');
    expect(instantAt('2026-11-01', 12 * 60, PT).toISOString()).toBe('2026-11-01T20:00:00.000Z'); // the day DST ends
  });
  test('clock text is "h:mm AM/PM", with no narrow no-break space', () => {
    expect(clockText(new Date('2026-12-18T23:10:00Z'), PT)).toBe('3:10 PM');
    expect(clockText(new Date('2026-12-18T08:05:00Z'), PT)).toBe('12:05 AM');
    expect(clockText(new Date('2026-12-18T20:00:00Z'), PT)).toBe('12:00 PM');
  });
  test('the day is 08:00–23:00 local', () => {
    const at = (hhmm: string): Date =>
      instantAt('2026-12-18', Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), PT);
    expect(inDay(at('07:59'), window)).toBe(false);
    expect(inDay(at('08:00'), window)).toBe(true);
    expect(inDay(at('22:59'), window)).toBe(true);
    expect(inDay(at('23:00'), window)).toBe(false);
  });
  test('a night is named by the date it started, and its cut time passes once', () => {
    const at = (date: string, hhmm: string): Date =>
      instantAt(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), PT);
    expect(nightKey(at('2026-12-18', '23:30'), window)).toBe('2026-12-18');
    expect(nightKey(at('2026-12-19', '02:00'), window)).toBe('2026-12-18');
    expect(nightKey(at('2026-12-19', '12:00'), window)).toBeUndefined();
    expect(nightCutPassed(at('2026-12-19', '02:59'), window, '03:00')).toBe(false);
    expect(nightCutPassed(at('2026-12-19', '03:00'), window, '03:00')).toBe(true);
    expect(nightCutPassed(at('2026-12-18', '23:30'), window, '03:00')).toBe(false);
    expect(nightCutPassed(at('2026-12-19', '12:00'), window, '03:00')).toBeUndefined();
  });
  test('the next local time and day arithmetic', () => {
    expect(nextLocalTime(new Date('2026-12-18T20:00:00Z'), PT, '03:00').toISOString()).toBe('2026-12-19T11:00:00.000Z');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('order', () => {
  test('dependency lines, in the three spellings', () => {
    expect(bodyDependencies('x\nAfter: #12\ny')).toEqual([12]);
    expect(bodyDependencies('Depends-On: #3, #4')).toEqual([3, 4]);
    expect(bodyDependencies('after #9')).toEqual([9]);
    expect(bodyDependencies('see #5 for after-effects')).toEqual([]);
  });
  test('Depends-On is added once', () => {
    const once = withDependsOn('body', 7);
    expect(once).toBe('body\n\nDepends-On: #7\n');
    expect(withDependsOn(once, 7)).toBe(once);
    expect(withDependsOn('', 7)).toBe('Depends-On: #7\n');
  });
  test('a stacked PR is the one whose base is another open PR branch', () => {
    const parent = pr(1);
    const child = pr(2, { baseRef: parent.headRef });
    expect(stackParent(child, 'rebuild/5.0-after', [parent, child])).toBe(1);
    expect(stackParent(parent, 'rebuild/5.0-after', [parent, child])).toBeUndefined();
  });
  test('topological, oldest ready first; a missing dependency waits; a cycle waits', () => {
    const a = pr(1, { readyAt: '2026-12-18T10:00:00Z' });
    const b = pr(2, { readyAt: '2026-12-18T09:00:00Z', body: 'After: #1' });
    const c = pr(3, { readyAt: '2026-12-18T08:00:00Z', body: 'After: #99' });
    const d = pr(4, { body: 'After: #5' });
    const e = pr(5, { body: 'After: #4' });
    const deps = (p: PrInfo): number[] => bodyDependencies(p.body);
    const result = order([a, b, c, d, e], new Set(), deps);
    expect(result.ordered.map(p => p.number)).toEqual([1, 2]);
    expect(result.waiting.map(w => [w.pr, w.reason])).toEqual([
      [3, 'dependency'],
      [4, 'cycle'],
      [5, 'cycle'],
    ]);
    expect(order([c], new Set([99]), deps).ordered.map(p => p.number)).toEqual([3]);
  });
  test('dependants are transitive', () => {
    const a = pr(1);
    const b = pr(2, { body: 'After: #1' });
    const c = pr(3, { body: 'After: #2' });
    expect(dependantsOf([1], [a, b, c, pr(4)], p => bodyDependencies(p.body)).sort()).toEqual([1, 2, 3]);
  });
});

describe('bisect by cumulative prefixes', () => {
  const files = { unit: ['x.test.ts'], int: [] };
  for (let n = 1; n <= 9; n++)
    test(`${n} members: every culprit position is found in ≤ ceil(log2 n) probes`, () => {
      const members = Array.from({ length: n }, (_, i) => 100 + i);
      for (let culprit = 1; culprit <= n; culprit++) {
        let state = bisect.start(members, files);
        let probes = 0;
        for (let guard = 0; guard < 20; guard++) {
          const step = bisect.next(state);
          if (step.kind === 'base') state = bisect.record(state, 0, false);
          else if (step.kind === 'probe') {
            probes++;
            state = bisect.record(state, step.k, step.k >= culprit);
          } else {
            expect(step).toEqual({ kind: 'done', culprit: members[culprit - 1] as number });
            break;
          }
        }
        expect(probes).toBeLessThanOrEqual(bisect.maxProbes(n));
      }
    });
  test('a red base blames nobody', () => {
    const state = bisect.record(bisect.start([1, 2, 3], files), 0, true);
    expect(bisect.baseRed(state)).toBe(true);
    expect(bisect.next(state)).toEqual({ kind: 'base-red' });
  });
  test('a probe is a PREFIX: the first probe of 5 is 2, never a lone half', () => {
    const state = bisect.record(bisect.start([1, 2, 3, 4, 5], files), 0, false);
    expect(bisect.next(state)).toEqual({ kind: 'probe', k: 2 });
  });
});

describe('the state machine', () => {
  const all = Object.keys(MOVES) as Phase[];
  test('every listed move is legal, every other is refused, staying put is free', () => {
    for (const from of all)
      for (const to of all) {
        if (from === to || MOVES[from].includes(to)) expect(move(from, to)).toBe(to);
        else expect(() => move(from, to)).toThrow(IllegalMove);
      }
  });
  test('the spec paths: testing → red → rerun-flake → testing; red → attributing → bisecting → ejecting → recut → testing', () => {
    const path: Phase[] = [
      'testing',
      'red',
      'rerun-flake',
      'testing',
      'red',
      'attributing',
      'bisecting',
      'ejecting',
      'recut',
      'testing',
      'green',
      'landed',
    ];
    for (let i = 1; i < path.length; i++) expect(canMove(path[i - 1] as Phase, path[i] as Phase)).toBe(true);
  });
  test('green cannot bisect; landed and aborted are the end; any live phase can abort', () => {
    expect(canMove('green', 'bisecting')).toBe(false);
    expect(isEnd('landed')).toBe(true);
    expect(isEnd('aborted')).toBe(true);
    for (const phase of all.filter(p => !isEnd(p) && p !== 'rerun-flake'))
      expect(canMove(phase, 'aborted') || phase === 'green').toBe(true);
  });
});

describe('manifest', () => {
  const m = {
    n: 12,
    baseSha: 'abcdef0123',
    members: [
      { pr: 3601, sha: 'deadbeef01' },
      { pr: 3602, sha: 'cafebabe02' },
    ],
  };
  test('format and parse round-trip; anything that is not exactly a manifest is refused', () => {
    expect(parseManifest(formatManifest(m))).toEqual(m);
    expect(parseManifest('chore: x')).toBeUndefined();
    expect(parseManifest(`${formatManifest(m)}Extra: 1\n`)).toBeUndefined();
    expect(parseManifest('chore(train): manifest\n\nTrain: 1\nBase: abcdef0123\n')).toBeUndefined();
  });
  test('names', () => {
    expect(trainBranch(12)).toBe('train/12');
    expect(trainNumberOf('train/12')).toBe(12);
    expect(trainNumberOf('train-probe/12-3')).toBeUndefined();
    expect(trainTitle(12, m.members)).toBe('chore(train): train 12 — #3601 #3602 (2 PRs)');
    expect(landSubject(12, m.members)).toBe('chore(train): land train 12 (#3601 #3602)');
  });
});

describe('attribution', () => {
  const job = (over: Partial<FailedJob>): FailedJob => ({
    name: 'Unit Tests',
    conclusion: 'failure',
    kind: 'unit',
    files: [],
    runnerLost: false,
    ...over,
  });
  const report = (jobs: FailedJob[]) => ({ runId: 1, url: 'u', jobs });
  test('infra needs a job cancelled, timed out or lost, with NO failing file', () => {
    expect(classify(report([job({ conclusion: 'cancelled' })])).kind).toBe('infra');
    expect(classify(report([job({ runnerLost: true })])).kind).toBe('infra');
    expect(
      classify(
        report([
          job({ conclusion: 'timed_out' }),
          job({ kind: 'int', files: ['packages/a/tests/integration/x.test.ts'] }),
        ]),
      ).kind,
    ).toBe('files');
    expect(classify(report([job({})])).kind).toBe('unknown');
  });
  test('files are split by tier and de-duplicated', () => {
    const result = classify(
      report([
        job({ files: ['packages/a/b.test.ts', 'packages/a/b.test.ts'] }),
        job({ kind: 'int', files: ['packages/a/tests/integration/c.test.ts'] }),
        job({ kind: 'gate', files: ['scripts/x.ts'] }),
      ]),
    );
    expect(result).toEqual({
      kind: 'files',
      tests: { unit: ['packages/a/b.test.ts'], int: ['packages/a/tests/integration/c.test.ts'] },
      gates: ['scripts/x.ts'],
    });
  });
  test('tiers by path', () => {
    expect(tierOfFile('packages/a/tests/integration/x.test.ts')).toBe('int');
    expect(tierOfFile('packages/a/tests/unit/x.test.ts')).toBe('unit');
    expect(tierOfFile('packages/a/tests/perf/x.test.ts')).toBeUndefined();
    expect(tierOfFile('scripts/x.test.ts')).toBeUndefined();
  });
  const packages = ['packages/plugins/a', 'packages/plugins/b', 'packages/core/kernel', 'packages/plugins/a/sub'];
  test('a file belongs to its longest package; a plugin is reached by who changed or depends on it; a platform package by everyone', () => {
    expect(packageOf('packages/plugins/a/sub/x.test.ts', packages)).toBe('packages/plugins/a/sub');
    const m = { pr: 1, full: false, plugins: new Set(['packages/plugins/a']), changed: ['packages/plugins/a/x.ts'] };
    expect(reaches(m, 'packages/plugins/a')).toBe(true);
    expect(reaches(m, 'packages/plugins/b')).toBe(false);
    expect(reaches(m, 'packages/core/kernel')).toBe(true);
    expect(reaches({ ...m, full: true }, 'packages/plugins/b')).toBe(true);
  });
  test('one owner per file names a suspect; two owners (or none) is unresolved', () => {
    const a = { pr: 1, full: false, plugins: new Set(['packages/plugins/a']), changed: [] };
    const b = { pr: 2, full: false, plugins: new Set(['packages/plugins/b']), changed: [] };
    const both = { pr: 3, full: false, plugins: new Set(['packages/plugins/a', 'packages/plugins/b']), changed: [] };
    expect(attribute(['packages/plugins/a/x.test.ts'], [], [a, b], packages)).toEqual({
      suspects: [{ pr: 1, files: ['packages/plugins/a/x.test.ts'] }],
      unresolvedTests: [],
      unresolvedGates: [],
    });
    expect(attribute(['packages/plugins/a/x.test.ts'], [], [a, both], packages).unresolvedTests).toEqual([
      'packages/plugins/a/x.test.ts',
    ]);
    expect(attribute([], ['docs/x.md'], [{ ...a, changed: ['docs/x.md'] }, b], packages).suspects).toEqual([
      { pr: 1, files: ['docs/x.md'] },
    ]);
    expect(attribute([], ['docs/x.md'], [a, b], packages).unresolvedGates).toEqual(['docs/x.md']);
  });
});

describe('alarms', () => {
  const breach = { key: 'k', since: '2026-12-18T10:00:00.000Z', thresholdMinutes: 60, message: 'm' };
  const at = (min: number): Date => new Date(new Date(breach.since).getTime() + min * 60_000);
  test('nothing before the threshold; one at it; none again until another threshold; one more then', () => {
    expect(dueAlarms([breach], {}, at(59)).send).toEqual([]);
    const first = dueAlarms([breach], {}, at(60));
    expect(first.send).toEqual([breach]);
    expect(dueAlarms([breach], first.sent, at(100)).send).toEqual([]);
    expect(dueAlarms([breach], first.sent, at(120)).send).toEqual([breach]);
  });
  test('an ended breach is forgotten, so the next episode alarms again', () => {
    const first = dueAlarms([breach], {}, at(60));
    expect(dueAlarms([], first.sent, at(61)).sent).toEqual({});
    const later = { ...breach, since: at(200).toISOString() };
    expect(dueAlarms([later], first.sent, at(270)).send).toEqual([later]);
  });
});

describe('selection', () => {
  const config = loadConfig();
  test('eligible = ready + Ready CI green on this head + the base; every other state says why in a line', () => {
    const prs = [
      pr(1),
      pr(2, { labels: [] }),
      pr(3, { readyCi: { state: 'pending' } }),
      pr(4, { readyCi: { state: 'failure' } }),
      pr(5, { draft: true }),
      pr(6, { baseRef: 'main' }),
    ];
    const result = classifyPrs(prs, config.base, { retargeted: {}, ejectedAt: {} }, new Set());
    expect(result.eligible.map(p => p.number)).toEqual([1]);
    expect(result.why.get(3)).toBe('Ready CI has not passed yet');
    expect(result.why.get(4)).toBe('Ready CI failed');
    expect(result.why.get(5)).toBe('it is a draft');
    expect(result.why.get(6)).toContain('its base is main');
    expect(result.why.has(2)).toBe(false);
  });
  test('a retargeted PR needs a Ready CI newer than the retarget; an ejected one needs a new head', () => {
    const p = pr(1);
    expect(
      classifyPrs([p], config.base, { retargeted: { '1': '2026-12-18T21:00:00Z' }, ejectedAt: {} }, new Set()).eligible,
    ).toEqual([]);
    expect(
      classifyPrs([p], config.base, { retargeted: { '1': '2026-12-18T19:00:00Z' }, ejectedAt: {} }, new Set()).eligible,
    ).toEqual([p]);
    expect(
      classifyPrs([p], config.base, { retargeted: {}, ejectedAt: { '1': p.headSha } }, new Set()).eligible,
    ).toEqual([]);
    expect(classifyPrs([p], config.base, { retargeted: {}, ejectedAt: { '1': 'other' } }, new Set()).eligible).toEqual([
      p,
    ]);
  });
  test('the next cut is the oldest PR plus two hours, else the night cut', () => {
    const now = new Date('2026-12-18T20:00:00Z');
    const old = pr(1, { readyAt: '2026-12-18T19:00:00Z' });
    expect(nextCutBy(config, now, [old], false).toISOString()).toBe('2026-12-18T21:00:00.000Z');
    expect(nextCutBy(config, now, [], false).toISOString()).toBe('2026-12-19T11:00:00.000Z');
  });
  test('a cut never exceeds maxSize', () => {
    const many = Array.from({ length: 30 }, (_, i) => pr(i + 1));
    const decision = decideCut({
      config,
      now: new Date('2026-12-18T20:00:00Z'),
      ordered: many,
      blocked: 0,
      reviewing: 0,
      holdFile: false,
      state: { followOn: false },
      express: [],
    });
    expect(decision.cut && decision.members.length).toBe(15);
  });
});

describe('board and report', () => {
  const config = loadConfig();
  const landed = (wall: number) => ({ n: 1, outcome: 'landed' as const, cutAt: '', endedAt: '', wallMinutes: wall });
  test('ETA: 40 minutes with fewer than 3 samples, else the median of the last 10', () => {
    expect(etaMinutes([landed(10), landed(10)], config)).toBe(40);
    expect(etaMinutes([landed(10), landed(50), landed(30)], config)).toBe(30);
    expect(etaMinutes([landed(10), landed(50), landed(30), landed(20)], config)).toBe(25);
  });
  test('percentile is nearest-rank; the report adds up what GitHub says', () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 95)).toBe(4);
    const report = buildReport({
      trains: [
        {
          n: 1,
          landed: true,
          firstMembers: [1, 2, 3],
          lastMembers: [1, 3],
          runs: [
            { id: 1, kind: 'full', attempt: 1, conclusion: 'failure', vcpuMinutes: 600 },
            { id: 2, kind: 'targeted', attempt: 1, conclusion: 'success', vcpuMinutes: 30 },
            { id: 3, kind: 'full', attempt: 2, conclusion: 'success', vcpuMinutes: 600 },
          ],
          baseRed: false,
        },
        { n: 2, landed: false, firstMembers: [4], lastMembers: [4], runs: [], baseRed: true },
      ],
      members: [
        { pr: 1, readyAt: '2026-12-18T10:00:00Z', mergedAt: '2026-12-18T12:00:00Z' },
        { pr: 3, readyAt: '2026-12-18T10:00:00Z', mergedAt: '2026-12-18T11:00:00Z' },
      ],
    });
    expect(report).toMatchObject({
      trains: 2,
      landedTrains: 1,
      landedPrs: 2,
      fullRuns: 2,
      targetedRuns: 1,
      reruns: 1,
      rerunsRecovered: 1,
      ejections: 1,
      baseReds: 1,
      vcpuMinutes: 1230,
      vcpuMinutesPerLandedPr: 615,
    });
    expect(report.readyToMergedMinutes).toEqual({ p50: 60, p95: 120 });
  });
});

describe('what a probe run says (result.json, not the conclusion)', () => {
  const done = (conclusion: string | null) => ({ status: 'completed', conclusion });
  const result = (files: [string, FileStatus][], over: Partial<ProbeResult> = {}): ProbeResult => ({
    schemaVersion: 1,
    tier: 'unit',
    outcome: files.some(([, status]) => status === 'fail') ? 'fail' : 'pass',
    sha: 'abc123',
    processStatus: 0,
    files: files.map(([path, status]) => ({ path, status })),
    ...over,
  });
  const ask = ['a.test.ts', 'b.test.ts'];

  test('a run that has not finished is running, whatever it says', () => {
    expect(readProbe({ status: 'in_progress', conclusion: null }, undefined, ask, 'abc123')).toBe('running');
  });
  test('a reproduced failure is red, even when another file passed', () => {
    const r = result(
      [
        ['a.test.ts', 'pass'],
        ['b.test.ts', 'fail'],
      ],
      { processStatus: 1 },
    );
    expect(readProbe(done('failure'), r, ask, 'abc123')).toBe('red');
  });
  test('files absent before a member introduces them are green, though the workflow failed (exit 3)', () => {
    const r = result([
      ['a.test.ts', 'absent'],
      ['b.test.ts', 'absent'],
    ]);
    expect(readProbe(done('failure'), r, ask, 'abc123')).toBe('green');
  });
  test('all-skipped, or a file the result never mentions, is unobserved: never a pass', () => {
    const skipped = result([
      ['a.test.ts', 'skipped'],
      ['b.test.ts', 'pass'],
    ]);
    expect(readProbe(done('success'), skipped, ask, 'abc123')).toBe('unobserved');
    expect(readProbe(done('success'), result([['a.test.ts', 'pass']]), ask, 'abc123')).toBe('unobserved');
  });
  test('a run that died, left no result, ran a process that failed with every file passing, or answers for another commit is infra', () => {
    const pass = result([
      ['a.test.ts', 'pass'],
      ['b.test.ts', 'pass'],
    ]);
    expect(readProbe(done('cancelled'), pass, ask, 'abc123')).toBe('infra');
    expect(readProbe(done('timed_out'), undefined, ask, 'abc123')).toBe('infra');
    expect(readProbe(done('success'), undefined, ask, 'abc123')).toBe('infra');
    expect(readProbe(done('failure'), { ...pass, processStatus: 1 }, ask, 'abc123')).toBe('infra');
    expect(readProbe(done('success'), { ...pass, sha: 'ffff' }, ask, 'abc123')).toBe('infra');
    expect(readProbe(done('success'), pass, ask, 'abc123')).toBe('green');
  });
  test('result.json is read tolerantly (extra fields), and refused when it is not that shape', () => {
    const text = JSON.stringify({
      schemaVersion: 1,
      tier: 'unit',
      sha: 'abc',
      outcome: 'pass',
      processStatus: 0,
      note: 'new',
      files: [{ path: 'a.test.ts', status: 'pass', tests: 3, failed: 0 }],
    });
    expect(parseProbeResult(text)?.files).toEqual([{ path: 'a.test.ts', status: 'pass' }]);
    expect(parseProbeResult('not json')).toBeUndefined();
    expect(parseProbeResult(JSON.stringify({ files: [{ path: 'a', status: 'weird' }] }))).toBeUndefined();
    expect(parseProbeResult(JSON.stringify({ sha: 'x' }))).toBeUndefined();
  });
  test('a label names one dispatch, and is found only between its delimiters', () => {
    const label = probeLabel(12, 'head', 'sha', ['f'], 1, 'unit', 1);
    expect(label).toMatch(/^train-12-[a-f0-9]+-p1-unit-a1$/);
    expect(probeLabel(12, 'head', 'sha', ['f'], 1, 'unit', 1)).toBe(label);
    expect(probeLabel(12, 'new-head', 'sha', ['f'], 1, 'unit', 1)).not.toBe(label);
    expect(probeLabel(12, 'head', 'new-sha', ['f'], 1, 'unit', 1)).not.toBe(label);
    expect(probeLabel(12, 'head', 'sha', ['g'], 1, 'unit', 1)).not.toBe(label);
    expect(probeLabel(12, 'head', 'sha', ['f'], 1, 'unit', 2)).not.toBe(label);
    expect(runNameHasLabel(`Train bisect unit ${label} @ deadbeef`, label)).toBe(true);
    expect(
      runNameHasLabel(`Train bisect unit ${probeLabel(12, 'head', 'sha', ['f'], 10, 'unit', 1)} @ deadbeef`, label),
    ).toBe(false);
  });
});

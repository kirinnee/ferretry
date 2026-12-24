import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { median, parseReal, REAL_PATH } from './real-times.ts';
import {
  type Budget,
  type BudgetFile,
  groupsOf,
  makespan,
  predict,
  predictJobs,
  verdict,
  withMeasured,
} from './segment-budget.ts';

const seg = { slots: 2, setupSeconds: 60, afterSeconds: 0, tailSeconds: 0 };
const budget: Budget = {
  targetMinutes: 10,
  judgeSeconds: 120,
  segments: {
    quick: { ...seg, slots: 3, setupSeconds: 100, minutes: 12 },
    int: { ...seg, minutes: 11 },
  },
};

test('makespan deals longest first onto the slots and returns the busiest slot', () => {
  expect(makespan([300, 200, 200, 100], 2)).toBe(400);
  expect(makespan([50], 6)).toBe(50);
  expect(makespan([], 3)).toBe(0);
});

test("a segment is its slowest job: setup plus that job's groups on the slots plus the measured after and tail", () => {
  const groups = [
    { job: 'a', seconds: 300 },
    { job: 'a', seconds: 300 },
    { job: 'b', seconds: 500 },
    { job: 'b', seconds: 100 },
  ];
  expect(predict('int', budget.segments.int!, groups)).toEqual({ segment: 'int', seconds: 560, job: 'b' });
  const spec = { ...budget.segments.int!, afterSeconds: 13, tailSeconds: 7 };
  expect(predict('int', spec, groups)).toEqual({ segment: 'int', seconds: 580, job: 'b' });
  expect([...predictJobs(spec, groups)]).toEqual([
    ['a', 380],
    ['b', 580],
  ]);
});

test('over its minutes fails and names the segment and job; over the warning line only warns', () => {
  const over = verdict(budget, [{ segment: 'int', seconds: 11 * 60 + 1, job: 'c' }]);
  expect(over.failures[0]).toContain('int job c is predicted at 11.0 min');
  const warn = verdict(
    { ...budget, segments: { ...budget.segments, quick: { ...budget.segments.quick!, minutes: 7, warnMinutes: 6.5 } } },
    [{ segment: 'quick', seconds: 6.8 * 60, job: 'a' }],
  );
  expect(warn.failures).toEqual([]);
  expect(warn.warnings[0]).toContain('over its 6.5 min warning line: the cap is 7 min');
  const target = verdict(budget, [{ segment: 'quick', seconds: 10.5 * 60, job: 'a' }]);
  expect(target.failures).toEqual([]);
  expect(target.warnings[0]).toContain('0.5 over the 10 min target');
  expect(target.totalSeconds).toBe(10.5 * 60 + 120);
});

test('a group gets its own extra only from at least 4 recorded rounds, and a group without one is named', () => {
  const sums = new Map([
    [
      'int',
      new Map([
        ['shard-1', { seconds: 100, job: 'a' }],
        ['shard-2', { seconds: 50, job: 'a' }],
      ]),
    ],
  ]);
  const extras = new Map([
    ['int:shard-1', { seconds: 11, rounds: 6 }],
    ['int:shard-2', { seconds: 40, rounds: 3 }],
  ]);
  const { groups, unmeasured } = groupsOf('int', sums, extras);
  // shard-2 has 3 rounds only: it is named, and takes the tier's median extra of the groups that are measured (11), not 0 and not its own 40
  expect(groups).toEqual([
    { job: 'a', seconds: 111 },
    { job: 'a', seconds: 61 },
  ]);
  expect(unmeasured).toEqual(['int:shard-2']);
  // a new group no round has seen takes the median of the measured ones (five of them: 4, 8, 11, 20, 68 -> 11)
  const many = new Map(
    [4, 8, 11, 20, 68].map((seconds, i) => [`int:shard-${i + 10}`, { seconds, rounds: 6 }] as const),
  );
  const fresh = groupsOf('int', new Map([['int', new Map([['shard-new', { seconds: 100, job: 'b' }]])]]), many);
  expect(fresh.groups).toEqual([{ job: 'b', seconds: 111 }]);
  expect(fresh.unmeasured).toEqual(['int:shard-new']);
});

// THE PREDICTION AGAINST THE RECORDED REAL TIMES (no network, no live table): the model, fed the newest recorded round's own files
// seconds and the extras measured over all recorded rounds, must land within half a minute of the MEDIAN real job of those rounds, and
// within a minute of each round (green rounds differ by up to +/- 26 s among themselves, so one round cannot be held to half a minute).
test('the prediction stands within 30 s of the median real job time of the recorded green rounds, in both directions', () => {
  const real = parseReal(readFileSync(REAL_PATH, 'utf8'));
  const file = JSON.parse(readFileSync('config/ci-budget.json', 'utf8')) as BudgetFile;
  const measured = withMeasured(file, real);
  const newest = real.runs[0]!.id;
  expect(real.runs.length).toBeGreaterThanOrEqual(4);
  const extras = new Map<string, { seconds: number; rounds: number }>();
  for (const key of new Set(real.groups.map(g => `${g.tier}:${g.name}`))) {
    const values = real.groups.filter(g => `${g.tier}:${g.name}` === key).map(g => g.wall - g.files);
    extras.set(key, { seconds: median(values), rounds: values.length });
  }
  for (const [segment, spec] of Object.entries(measured.segments)) {
    const sums = new Map<string, Map<string, { seconds: number; job: string }>>();
    for (const g of real.groups.filter(x => x.id === newest))
      sums.set(g.tier, (sums.get(g.tier) ?? new Map()).set(g.name, { seconds: g.files, job: g.job }));
    const { groups } = groupsOf(segment, sums, extras);
    const prefix = segment === 'int' ? 'Integration Shards' : 'Quick Shards';
    for (const [job, predicted] of predictJobs(spec, groups)) {
      const rounds = real.jobs.filter(j => j.name === `${prefix} (${job})`).map(j => j.total);
      expect(rounds.length).toBeGreaterThanOrEqual(4);
      expect(Math.abs(predicted - median(rounds))).toBeLessThanOrEqual(30);
      for (const total of rounds) expect(Math.abs(predicted - total)).toBeLessThanOrEqual(60);
    }
  }
});

import { expect, test } from 'bun:test';
import { fit, groupExtras, jobRows, measuredFor, median, parseReal, renderReal, staleNote } from './real-times.ts';

const TEXT = [
  '# header',
  'run\t1\t2026-12-23T13:35:36Z\taaa',
  'run\t2\t2026-12-23T13:09:33Z\tbbb',
  'job\t1\tIntegration Shards (a)\t310\t32\t271\t7',
  'job\t1\tIntegration Tests\t56\t23\t11\t22',
  'job\t2\tIntegration Shards (a)\t290\t30\t253\t7',
  'group\t1\tint\tshard-1\ta\t256\t245.0',
  'group\t1\tint\tshard-2\ta\t167\t112.0',
  'group\t2\tint\tshard-1\ta\t240\t230.0',
  'group\t2\tint\tshard-2\ta\t150\t100.0',
].join('\n');

test('the file reads back as written, and a bad row names its line', () => {
  const real = parseReal(TEXT);
  expect(real.runs).toHaveLength(2);
  expect(real.jobs).toHaveLength(3);
  expect(real.groups).toHaveLength(4);
  expect(parseReal(renderReal('# header', real))).toEqual(real);
  expect(() => parseReal('job\t1\tx\tnot-a-number\t1\t2\t3')).toThrow('config/ci-real-times.tsv:1');
  expect(() => parseReal('what\t1')).toThrow('config/ci-real-times.tsv:1');
});

test('median of an odd, an even and an empty list', () => {
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 2, 3])).toBe(2.5);
  expect(median([])).toBe(0);
});

test("a group's extra is the median of (real wall minus its files' seconds) over its rounds, and counts the rounds", () => {
  const extras = groupExtras(parseReal(TEXT));
  expect(extras.get('int:shard-1')).toEqual({ seconds: 10.5, rounds: 2 });
  expect(extras.get('int:shard-2')).toEqual({ seconds: 52.5, rounds: 2 });
});

test('the measured parts: setup and tail are medians, after is the main step minus the groups fitted on the slots, judge is its own job', () => {
  const m = measuredFor(parseReal(TEXT), 'int', 6)!;
  expect(m.setup).toBe(31);
  expect(m.tail).toBe(7);
  // round 1: main 271, groups 256 and 167 on 6 slots = 256 -> 15; round 2: main 253, groups 240 -> 13; median 14
  expect(m.after).toBe(14);
  expect(m.judge).toBe(56);
  expect(m.rounds).toBe(2);
  // on ONE slot the groups queue behind each other: 256 + 167 = 423 > 271, so "after" goes negative and says the model is wrong, loudly
  expect(measuredFor(parseReal(TEXT), 'int', 1)!.after).toBeLessThan(0);
  expect(measuredFor(parseReal(TEXT), 'nothing', 6)).toBeUndefined();
  expect(fit([300, 200, 200, 100], 2)).toBe(400);
});

test('a table whose newest round is over 7 days old is said, a fresh one is not, an empty one is said', () => {
  const real = parseReal(TEXT);
  const day = 86_400_000;
  expect(staleNote(real, Date.parse('2026-12-24T00:00:00Z'))).toBeNull();
  expect(staleNote(real, Date.parse('2026-12-23T13:35:36Z') + 8 * day)).toContain('8 days old');
  expect(staleNote({ runs: [], jobs: [], groups: [] }, 0)).toContain('records no run');
});

test("GitHub's job and step times become the setup, main and tail seconds; a job with no main step or no end is skipped", () => {
  const step = (name: string, s: string, e: string) => ({ name, started_at: s, completed_at: e });
  const rows = jobRows('9', [
    {
      name: 'Integration Shards (b)',
      started_at: '2026-12-23T13:00:00Z',
      completed_at: '2026-12-23T13:05:00Z',
      steps: [
        step('Set up job', '2026-12-23T13:00:00Z', '2026-12-23T13:00:02Z'),
        step("Run this part's integration groups", '2026-12-23T13:00:30Z', '2026-12-23T13:04:50Z'),
        step('Post', '2026-12-23T13:04:50Z', '2026-12-23T13:05:00Z'),
      ],
    },
    {
      name: 'Integration Shards (c)',
      started_at: '2026-12-23T13:00:00Z',
      completed_at: '2026-12-23T13:05:00Z',
      steps: [],
    },
    { name: 'Compile Binaries', started_at: '2026-12-23T13:00:00Z', completed_at: '2026-12-23T13:05:00Z', steps: [] },
  ]);
  expect(rows).toEqual([{ id: '9', name: 'Integration Shards (b)', total: 300, setup: 30, main: 260, tail: 10 }]);
});

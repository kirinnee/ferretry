import { expect, test } from 'bun:test';
import { LESSONS_CONFIG as LESSONS_FILE } from '../../../contract/index.ts';
import { lessonFacts, LESSONS_CONFIG, lessonsWorld } from '../support.ts';

/**
 * `maxMinersPerRun` and `minSpawnGapMinutes` in lessons.yaml: nothing reads them. PROOF (a): rg over packages/ finds `maxMinersPerRun` only in
 * the CLI's display line (cli/lib/render.ts:148) and the loosens text, and `minSpawnGapMinutes` of the lessons config nowhere (warden's own
 * `minSpawnGapMinutes` belongs to warden.yaml). PROOF (b), here: a scan starts exactly the same miners with any value of either.
 */
const startedWith = async (over: {
  maxMinersPerRun: number;
  minSpawnGapMinutes: number;
  enabled?: boolean;
  intervalMinutes?: number;
}) => {
  const world = lessonsWorld();
  world.config = { ...LESSONS_CONFIG, batchSize: 1, ...over };
  world.sessions.sessions = ['s1', 's2', 's3', 's4'].map((ferretId, index) =>
    lessonFacts({ ferretId, createdAt: `2024-05-01T09:${String(index * 10).padStart(2, '0')}:00.000Z` }),
  );
  await world.service.startScan({ scope: { kind: 'not-passive' } });
  return world.miner.starts.map(start => start.ferretIds);
};

test('(b) any maxMinersPerRun and any gap start the very same four miners', async () => {
  const tight = await startedWith({ maxMinersPerRun: 1, minSpawnGapMinutes: 600 });
  const loose = await startedWith({ maxMinersPerRun: 99, minSpawnGapMinutes: 0 });
  expect(tight).toEqual([['s1'], ['s2'], ['s3'], ['s4']]);
  expect(loose).toEqual(tight);
});

test('(b) mining switched off, and any interval, start the very same four miners', async () => {
  const on = await startedWith({ maxMinersPerRun: 2, minSpawnGapMinutes: 30 });
  const off = await startedWith({ maxMinersPerRun: 2, minSpawnGapMinutes: 30, enabled: false, intervalMinutes: 1 });
  expect(off).toEqual(on);
  expect(on).toHaveLength(4);
});

test('the file warns once, naming only the keys that are not at their default', () => {
  const both = LESSONS_FILE.notes?.({ maxMinersPerRun: 5, minSpawnGapMinutes: 0, batchSize: 3 }) ?? [];
  expect(both).toHaveLength(1);
  expect(both[0]).toMatchObject({
    message:
      'Not in effect yet: how many lesson miners one run may start (maxMinersPerRun); the minutes between two lesson miners (minSpawnGapMinutes). This version does not use them; a later update may, with the values that stand here. A scan starts only when somebody starts one, with mining on or off. What limits a scan today: how many ferrets one run reads (maxFerretsPerRun) and how many go into one batch (batchSize).',
  });
  expect(JSON.stringify(LESSONS_FILE.notes?.({ maxMinersPerRun: 2, minSpawnGapMinutes: 7 }))).toContain(
    'Not in effect yet: the minutes between two lesson miners (minSpawnGapMinutes). This version does not use it',
  );
  expect(LESSONS_FILE.notes?.({ maxMinersPerRun: 2, minSpawnGapMinutes: 30, enabled: true })).toEqual([]);
  const schedule = JSON.stringify(LESSONS_FILE.notes?.({ enabled: false, intervalMinutes: 5 }));
  expect(schedule).toContain(
    'whether lesson mining is on (enabled); the minutes between lesson runs (intervalMinutes)',
  );
  expect(LESSONS_FILE.notes?.({ enabled: true, intervalMinutes: 60 })).toEqual([]);
  expect(LESSONS_FILE.notes?.(null)).toEqual([]);
});

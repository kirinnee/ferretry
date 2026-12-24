import { expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import { decideMoney } from '../../daemon/lib/rounds/money.ts';

test('one ferret in A then B charges both immutable memberships to the project day', () => {
  const limits = effectiveLimits(
    { budget: {}, stop: {} },
    { ...DEFAULT_PROJECT_LOOP_SETTINGS, run: { minutes: 30, usd: 20 }, usdPerDay: 5 },
    DEFAULT_MACHINE_LOOP_CEILING,
  );
  const run = { task: 'F13', generation: 1, project: 'unfiled', startedAt: 500 };
  const shared = { id: 'same-ferret', project: 'unfiled', generation: 1 };
  const answer = decideMoney({
    run,
    runs: [run],
    sessions: [
      { ...shared, task: 'F12', startedAt: 100, endedAt: 400, live: false, usdMicros: 2_500_000 },
      { ...shared, task: 'F13', startedAt: 500, endedAt: null, live: true, usdMicros: 3_000_000 },
    ],
    limits,
    now: 1000,
    day: { startMs: 0, endMs: 10_000 },
    start: false,
    unknownForMs: 0,
  });
  expect(answer.kind).toBe('stop');
  if (answer.kind === 'allow') throw new Error('no money stop');
  expect(answer.bound?.scope).toBe('project-day');
  expect(answer.bound?.usedUsd).toBe(5.5);
});

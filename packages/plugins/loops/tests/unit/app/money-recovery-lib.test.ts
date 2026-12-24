import { expect, test } from 'bun:test';
import { continueMoneyRun, moneyPress } from '../../../app/lib/money-recovery.ts';

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const P3 = '00000000-0000-4000-8000-000000000003';
const run = (continuation: unknown, state = 'held') =>
  ({
    task: 'F12',
    state,
    money: { generation: 1, version: 2, amountUsd: 3 },
    continuation,
  }) as never;
const clientOf = (answer: unknown = {}) => {
  const calls: { path: string; headers: unknown }[] = [];
  return {
    calls,
    client: {
      call: async (path: string, options?: { headers?: unknown }) => {
        calls.push({ path, headers: options?.headers });
        return answer;
      },
    } as never,
  };
};

test('a press with nothing to read says to read the choice again', () => {
  expect(() => moneyPress({ task: 'F12' } as never, 'go')).toThrow('Read the current money choice again.');
});

test('a held task: allow, then More rounds for the lead; one identity per press', async () => {
  const w = clientOf();
  const press = moneyPress(run({ kind: 'hold', ask: 'loops.trip:F12:g1:1' }), 'go on', P1);
  expect(await continueMoneyRun(w.client, press)).toBe('lead');
  expect(w.calls.map(call => call.path)).toEqual([
    'POST /v1/rounds/:task/money/allow',
    'POST /v1/board/tasks/:taskId/hold',
  ]);
  expect(w.calls.map(call => call.headers)).toEqual([
    { 'x-fy-request-id': `${P1}:allow` },
    { 'x-fy-request-id': `${P1}:continue` },
  ]);
});

test('an allowed task starts its run, and an answer that does not confirm a newer active run is refused in words', async () => {
  const start = { kind: 'start', request: { lead: 'lead' } };
  const ok = clientOf({ state: 'active', generation: 2 });
  expect(await continueMoneyRun(ok.client, moneyPress(run(start, 'allowed'), 'go', P2))).toBe('started');
  expect(ok.calls.map(call => call.path)).toEqual(['POST /v1/rounds/:task/start']);
  for (const answer of [{ state: 'stopped', generation: 2 }, { state: 'active' }, { state: 'active', generation: 1 }]) {
    const bad = clientOf(answer);
    await expect(continueMoneyRun(bad.client, moneyPress(run(start, 'allowed'), 'go', P3))).rejects.toThrow(
      'The start did not confirm that rounds are active.',
    );
  }
});

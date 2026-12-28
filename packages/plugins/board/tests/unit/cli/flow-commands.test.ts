/** `fy task answer` and `fy task unknown` on the wire, and what the typed answers of a triage come to on a task with something unknown. */
import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientWorkGateway } from '../../../cli/lib/work-commands.ts';
import { type GivenTriage, MAX_ASSUMPTION_TEXT, triageDisagreement } from '../../../contract/index.ts';
import { MAX_TRIAGE_ASSUMPTIONS } from '../../../contract/work/discovery.ts';
import { recordOf } from '../../../daemon/lib/work/triage-given.ts';
import { clarity, triage } from '../work/fixtures.ts';
import { boardTask, taskResponse } from './fixtures.ts';

/** The daemon as the client sees it: it keeps each call and answers with the task, spelled the way the daemon spells it. */
const daemon = (reply: object) => {
  const calls: { route: string; init: unknown }[] = [];
  const { card } = taskResponse(boardTask({ id: 'F7' }));
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push({ route, init });
      return { task: card, ...reply };
    },
  } as unknown as PluginClient;
  return { calls, gateway: new ClientWorkGateway(client) };
};

describe('the client sends an answer and an unknown to the task they are about', () => {
  test('the answer goes with its next tasks, and the tasks it made come back', async () => {
    const { calls, gateway } = daemon({ made: [{ id: 'F8' }] });
    const body = {
      answer: 'the pump loses its prime',
      next: [{ kind: 'make' as const, title: 'Hold the prime', changes: 'a valve' }],
    };
    const answered = await gateway.answer('F7', body as never);
    expect(calls).toEqual([
      { route: 'POST /v1/board/tasks/:taskId/answer', init: { params: { taskId: 'F7' }, body } },
    ]);
    expect(answered.card.id).toBe('F7');
    expect(answered.made).toEqual([{ id: 'F8' }]);
  });

  test('the question goes with its size, and what the task does now comes back', async () => {
    const { calls, gateway } = daemon({ next: '&F7 waits for &F9.' });
    const body = { question: 'Which valve fits?', size: 'tiny' as const };
    const waiting = await gateway.unknown('F7', body);
    expect(calls).toEqual([
      { route: 'POST /v1/board/tasks/:taskId/unknown', init: { params: { taskId: 'F7' }, body } },
    ]);
    expect(waiting.next).toBe('&F7 waits for &F9.');
    expect(waiting.made).toEqual([]);
  });
});

describe('a triage that leaves its unknown unnamed', () => {
  const TITLE = 'Why does the pump stop at night?';
  const judged = (over: Partial<GivenTriage>, title = TITLE) =>
    recordOf(boardTask({ id: 'F7', title, work: { kind: null, stage: 'triage' } as never }), {
      ...triage({ kind: 'find-out' }),
      ...over,
    } as GivenTriage);
  const unknown = clarity({ noBlockingUnknowns: false });

  test('a Discovery’s own question is what blocks it, beside what was assumed', () => {
    const given = judged({ clarity: unknown, assumptions: [{ text: 'the tank is full', blocking: false }] });
    if (!given.ok) throw new Error(given.error.message);
    expect(given.value.assumptions).toEqual([
      { text: 'the tank is full', blocking: false },
      { text: TITLE, blocking: true },
    ]);
    expect(given.value.discovery).toEqual(['investigation']);
    expect(triageDisagreement(given.value)).toBeNull();
  });

  test('a long question is cut to the length an assumption may have, never refused for it', () => {
    const given = judged({ clarity: unknown }, `Why ${'so '.repeat(60)}long?`);
    if (!given.ok) throw new Error(given.error.message);
    expect(given.value.assumptions[0]?.text).toHaveLength(MAX_ASSUMPTION_TEXT);
  });

  test('an unclear goal is scoped with the owner first, and the inquiry that was named stays', () => {
    const vague = { ...unknown, goalUnclear: true };
    const named = judged({ clarity: vague, discovery: ['investigation'] });
    if (!named.ok) throw new Error(named.error.message);
    expect(named.value.discovery).toEqual(['scoping', 'investigation']);
    // Named already, it is not named twice.
    const twice = judged({ clarity: vague, discovery: ['investigation', 'scoping'] });
    if (!twice.ok) throw new Error(twice.error.message);
    expect(twice.value.discovery).toEqual(['investigation', 'scoping']);
  });

  test('with the list of assumptions full there is no room for the question: refused, and nothing is dropped to make some', () => {
    const full = Array.from({ length: MAX_TRIAGE_ASSUMPTIONS }, (_, at) => ({
      text: `assumed ${String(at)}`,
      blocking: false,
    }));
    const refused = judged({ clarity: unknown, assumptions: full });
    if (refused.ok) throw new Error('it was taken');
    expect(refused.error.code).toBe('invalid');
    expect(refused.error.message).toContain(String(MAX_TRIAGE_ASSUMPTIONS));
    // The same list with nothing unknown is taken whole.
    const taken = judged({ assumptions: full });
    expect(taken.ok && taken.value.assumptions).toEqual(full);
  });
});

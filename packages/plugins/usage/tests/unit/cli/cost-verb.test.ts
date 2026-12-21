import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';
import { aggregateResponse } from '../app/support/analytics-query-fixtures.ts';
import type { LiveCost } from '../../../contract/index.ts';

const fig = (usdMicros: number) => ({ usdMicros, calls: 1, unpricedCalls: 0 });
const COST: LiveCost = {
  v: 1,
  computedAt: '2026-12-21T10:00:00.000Z',
  estimate: true,
  note: 'An API-equivalent estimate: x.',
  windows: { '1h': fig(1_000), '24h': fig(2_000), '7d': fig(3_000) },
  sessions: [],
  leads: [],
  logins: [],
  models: [],
  coverage: { sessions: 0, read: 0, pending: 0, unreadable: 0, omitted: 0, partial: 0, notAsked: 0 },
};

function run(answers: Record<string, unknown>) {
  const calls: { route: string; query?: Record<string, string> }[] = [];
  const out: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, ...(init?.query === undefined ? {} : { query: init.query as Record<string, string> }) });
      const answer = answers[route];
      if (answer instanceof Error) throw answer;
      return answer as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => out.push(text), isTty: false };
  const verbs = cli.build?.({ manifest, client, io }).verbs;
  if (verbs === undefined) throw new Error('no verbs');
  return {
    calls,
    out,
    verb: (name: 'usage' | 'usage spend', args: string[], options: VerbInvocation['options'] = {}) =>
      verbs[name]({ args, options }),
  };
}

describe('fy usage spend', () => {
  test('asks the daemon once and prints the table, marked as an estimate', async () => {
    const world = run({ 'GET /v1/usage/cost': COST });
    expect(await world.verb('usage spend', [])).toBe(0);
    expect(world.calls).toEqual([{ route: 'GET /v1/usage/cost' }]);
    expect(world.out.join('')).toContain('API-equivalent estimate');
  });

  test('narrows to a ferret and everything under it with --under, and prints the protocol object with --json', async () => {
    const world = run({ 'GET /v1/usage/cost': COST });
    expect(await world.verb('usage spend', [], { under: 'wren', json: true })).toBe(0);
    expect(world.calls).toEqual([{ route: 'GET /v1/usage/cost', query: { under: 'wren' } }]);
    expect(JSON.parse(world.out.join(''))).toEqual(COST);
  });

  test('says why when the daemon cannot answer, and fails', async () => {
    const world = run({ 'GET /v1/usage/cost': new Error('no daemon') });
    expect(await world.verb('usage spend', [])).toBe(1);
    expect(world.out.join('')).toContain('no daemon');
  });
});

describe('fy usage with live sessions', () => {
  const finished = aggregateResponse('sum', []);

  test('adds one estimate line for live sessions after the finished ones', async () => {
    const world = run({ 'GET /v1/usage/insights': finished, 'GET /v1/usage/cost': COST });
    expect(await world.verb('usage', [])).toBe(0);
    expect(world.calls.map(call => call.route)).toEqual(['GET /v1/usage/insights', 'GET /v1/usage/cost']);
    const text = world.out.join('');
    expect(text).toContain('No sessions match the query.');
    expect(text).toContain('Live sessions (API-equivalent estimate): 1h ~$0.0010');
  });

  describe('with a partly read session', () => {
    const WHY = '1 of 1 sessions is only partly read, so what these totals hold of it is a floor.';
    const partly = (calls: number, micros: number): LiveCost => ({
      ...COST,
      windows: {
        '1h': { usdMicros: micros, calls, unpricedCalls: 0 },
        '24h': { usdMicros: micros, calls, unpricedCalls: 0 },
        '7d': { usdMicros: micros, calls, unpricedCalls: 0 },
      },
      coverage: { ...COST.coverage, sessions: 1, read: 1, partial: 1, why: WHY },
    });

    test('says why a priced prefix is a floor, on the line after the estimate', async () => {
      const world = run({ 'GET /v1/usage/insights': finished, 'GET /v1/usage/cost': partly(3, 500_000) });
      expect(await world.verb('usage', [])).toBe(0);
      const text = world.out.join('');
      expect(text).toContain('1h ~$0.500*');
      expect(text).toContain(WHY);
    });

    test('says why there is no figure when the read has not reached a call, never ~$0', async () => {
      const world = run({ 'GET /v1/usage/insights': finished, 'GET /v1/usage/cost': partly(0, 0) });
      expect(await world.verb('usage', [])).toBe(0);
      const text = world.out.join('');
      expect(text).toContain('1h not counted yet');
      expect(text).not.toContain('~$0');
      expect(text).toContain(WHY);
    });

    test('adds nothing when no session is partly read (a coverage sentence about other gaps stays in the table)', async () => {
      const world = run({
        'GET /v1/usage/insights': finished,
        'GET /v1/usage/cost': { ...COST, coverage: { ...COST.coverage, why: 'other gap' } },
      });
      await world.verb('usage', []);
      expect(world.out.join('')).not.toContain('other gap');
    });
  });

  test('prints the finished ones alone when the daemon cannot say what live ones cost', async () => {
    const world = run({ 'GET /v1/usage/insights': finished, 'GET /v1/usage/cost': new Error('down') });
    expect(await world.verb('usage', [])).toBe(0);
    expect(world.out.join('')).not.toContain('Live sessions');
  });

  test('keeps --json to the protocol object alone, with no second call', async () => {
    const world = run({ 'GET /v1/usage/insights': finished });
    expect(await world.verb('usage', [], { json: true })).toBe(0);
    expect(world.calls.map(call => call.route)).toEqual(['GET /v1/usage/insights']);
  });
});

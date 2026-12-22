import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { timeHandler, timePackHandler } from '../../../daemon/routes/time.ts';

const callOf = (query: Record<string, string>, ferretId: string, caller?: string) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: { get: () => undefined },
    },
    params: new Map([['ferretId', ferretId]]),
    ...(caller === undefined ? {} : { credential: { tokenClass: 'ferret', ferret: caller } }),
  }) as never;

const handlerOf = (mayTouch: (caller: FerretId, ferret: FerretId) => boolean = () => true) => {
  const asked: unknown[][] = [];
  return {
    asked,
    handler: timeHandler(
      {
        analyze: (async (...args: unknown[]) => {
          asked.push(args);
          return { v: 1 };
        }) as never,
      },
      { mayTouch },
    ),
  };
};

describe('GET /v1/ferrets/:ferretId/time', () => {
  test('passes the window it was given, and none when it was given none', async () => {
    const { handler, asked } = handlerOf();
    await handler(callOf({}, 'lead'));
    await handler(callOf({ from: '1000', to: '5000' }, 'lead'));
    expect(asked.map(args => args[1])).toEqual([
      { from: undefined, to: undefined },
      { from: 1_000, to: 5_000 },
    ]);
  });

  test('sends the exact sum only when asked: ?breakdown=1 is read, and nothing else turns it on', async () => {
    const { handler, asked } = handlerOf();
    await handler(callOf({}, 'lead'));
    await handler(callOf({ breakdown: '1' }, 'lead'));
    await handler(callOf({ breakdown: 'true' }, 'lead'));
    await handler(callOf({ breakdown: '0' }, 'lead'));
    expect(asked.map(args => args[2])).toEqual([
      { breakdown: false },
      { breakdown: true },
      { breakdown: false },
      { breakdown: false },
    ]);
  });

  test('the pack route asks the same way: only ?breakdown=1 turns the exact sum on', async () => {
    const asked: unknown[][] = [];
    const handler = timePackHandler(
      {
        analyze: (async (...args: unknown[]) => {
          asked.push(args);
          return { v: 1 };
        }) as never,
      },
      { mayTouch: () => true },
    );
    await handler(callOf({}, 'lead'));
    await handler(callOf({ breakdown: '1' }, 'lead'));
    expect(asked.map(args => args[2])).toEqual([{ breakdown: false }, { breakdown: true }]);
  });

  test('refuses a window nobody can use, in a sentence', async () => {
    const { handler } = handlerOf();
    const queries: Record<string, string>[] = [
      { from: '-1' },
      { from: '1.5' },
      { to: 'soon' },
      { from: '9', to: '9' },
      { from: '10', to: '5' },
    ];
    for (const query of queries)
      await expect(handler(callOf(query, 'lead'))).rejects.toMatchObject({ status: 400, code: 'invalid_query' });
    await expect(handler(callOf({}, ''))).rejects.toMatchObject({ status: 400, code: 'invalid_ferret_id' });
  });

  test('a ferret reads its own lineage only: not its lead, not a sibling', async () => {
    const { handler } = handlerOf((caller, ferret) => caller === ferret || ferret === 'helper');
    await handler(callOf({}, 'lead', 'lead'));
    await handler(callOf({}, 'helper', 'lead'));
    for (const target of ['lead-of-lead', 'sibling'])
      await expect(handler(callOf({}, target, 'lead'))).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    // a person (no ferret credential) reads any
    await handler(callOf({}, 'sibling'));
  });
});

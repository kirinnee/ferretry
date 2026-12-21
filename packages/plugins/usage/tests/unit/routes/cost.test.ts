import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { LiveCostSchema } from '../../../contract/index.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { SPEND_LIMITS } from '../../../daemon/lib/context/session-spend.ts';
import { costHandler } from '../../../daemon/routes/cost.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

const id = (name: string): FerretId => name as FerretId;
const summary = (name: string, parent?: string): FerretSummary =>
  ({
    id: id(name),
    name,
    state: 'working',
    ...(parent === undefined ? {} : { parent: id(parent) }),
  }) as unknown as FerretSummary;

const callOf = (query: Record<string, string>, ferret?: string) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: { get: () => undefined },
    },
    params: new Map(),
    ...(ferret === undefined ? {} : { credential: { tokenClass: 'ferret', ferret } }),
  }) as never;

const fold = emptyFold();
foldEvents(fold, [usage(0, { messageId: 'm' })], CATALOG);

const build = (mayTouch: (caller: string, ferret: string) => boolean = () => true) => {
  const asked: string[][] = [];
  const handler = costHandler(
    {
      list: async () => [summary('lead'), summary('helper', 'lead'), summary('stranger')],
      mayTouch: (caller, ferret) => mayTouch(caller, ferret),
    },
    {
      spend: sessions => (
        asked.push([...sessions]),
        new Map(
          sessions.map(session => [
            session,
            {
              status: 'read' as const,
              turns: 1,
              calls: 1,
              inputTokens: 0,
              cachedInputTokens: 0,
              outputTokens: 0,
              cost: { usdMicros: 6_000, unpricedCalls: 0 },
            },
          ]),
        )
      ),
      windowsOf: () => ({ windows: fold.windows, truncated: false }),
    },
    () => T0 + 60_000,
  );
  return { handler, asked };
};

describe('GET /v1/usage/cost', () => {
  test('answers the live cost of every session the caller may read, as the wire schema', async () => {
    // Arrange
    const { handler, asked } = build();

    // Act
    const response = await handler(callOf({}));
    const body = LiveCostSchema.parse(JSON.parse(response.body));

    // Assert
    expect(body.sessions.map(row => String(row.id)).sort()).toEqual(['helper', 'lead', 'stranger']);
    expect(body.windows['1h']).toMatchObject({ calls: 3, usdMicros: 18_000 });
    expect(asked[0]?.sort()).toEqual(['helper', 'lead', 'stranger']);
  });

  test('gives a ferret its own lineage only, and asks the reader for no one else', async () => {
    // Arrange
    const { handler, asked } = build((caller, ferret) => caller === 'lead' && ferret !== 'stranger');

    // Act
    const body = LiveCostSchema.parse(JSON.parse((await handler(callOf({}, 'lead'))).body));

    // Assert
    expect(body.sessions.map(row => String(row.id)).sort()).toEqual(['helper', 'lead']);
    expect(asked[0]?.sort()).toEqual(['helper', 'lead']);
  });

  test('narrows to the subtree under a named ferret, and refuses one the caller may not read', async () => {
    // Arrange
    const { handler } = build((caller, ferret) => ferret !== 'stranger' || caller === 'owner');

    // Act
    const under = LiveCostSchema.parse(JSON.parse((await handler(callOf({ under: 'helper' }))).body));

    // Assert
    expect(under.sessions.map(row => String(row.id))).toEqual(['helper']);
    await expect(handler(callOf({ under: 'stranger' }, 'lead'))).rejects.toMatchObject({ status: 403 });
    await expect(handler(callOf({ under: '' }))).rejects.toMatchObject({ status: 400, code: 'invalid_query' });
  });

  test('asks the reader for no more sessions than it keeps', async () => {
    // Arrange
    const many = Array.from({ length: SPEND_LIMITS.kept + 10 }, (_, index) => summary(`s${String(index)}`));
    const asked: string[][] = [];
    const handler = costHandler(
      { list: async () => many, mayTouch: () => true },
      { spend: sessions => (asked.push([...sessions]), new Map()), windowsOf: () => undefined },
      () => T0,
    );

    // Act
    await handler(callOf({}));

    // Assert
    expect(asked[0]).toHaveLength(SPEND_LIMITS.kept);
  });
});

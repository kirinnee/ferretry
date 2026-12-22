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

/** What `FerretsApi.resolve` answers for these doubles: an id is its own address, unless a test names the callsigns. */
const selfAddress = async (reference: string) => ({ kind: 'ferret' as const, id: reference as FerretId });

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

const build = (
  mayTouch: (caller: string, ferret: string) => boolean = () => true,
  generationOf?: (ferret: string) => Promise<string | undefined>,
  resolve: (
    reference: string,
  ) => ReturnType<typeof selfAddress> | Promise<Awaited<ReturnType<typeof selfAddress>>> = selfAddress,
) => {
  const asked: string[][] = [];
  const generations: (ReadonlyMap<string, string> | undefined)[] = [];
  const handler = costHandler(
    {
      list: async () => [summary('lead'), summary('helper', 'lead'), summary('stranger')],
      mayTouch: (caller, ferret) => mayTouch(caller, ferret),
      resolve: reference => Promise.resolve(resolve(reference)) as never,
    },
    {
      spend: (sessions, given) => (
        asked.push([...sessions]),
        generations.push(given),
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
      windowsOf: () => ({ windows: fold.windows }),
    },
    () => T0 + 60_000,
    generationOf,
  );
  return { handler, asked, generations };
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
      { list: async () => many, mayTouch: () => true, resolve: selfAddress },
      { spend: sessions => (asked.push([...sessions]), new Map()), windowsOf: () => undefined },
      () => T0,
    );

    // Act
    await handler(callOf({}));

    // Assert
    expect(asked[0]).toHaveLength(SPEND_LIMITS.kept);
  });
});

describe('the fleet cap applies after the scope, never before it', () => {
  const crowd = (extra: FerretSummary[]) => [
    ...Array.from({ length: SPEND_LIMITS.kept + 25 }, (_, index) => summary(`old${String(index)}`)),
    ...extra,
  ];
  const fresh = (list: readonly FerretSummary[]) => {
    const asked: string[][] = [];
    const handler = costHandler(
      { list: async () => list, mayTouch: () => true, resolve: selfAddress },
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
        windowsOf: () => ({ windows: fold.windows }),
      },
      () => T0 + 60_000,
    );
    return { handler, asked };
  };

  test('asks for a requested ferret that is newer than the first 2 000, and for its helper, and for nothing else', async () => {
    // Arrange: 2 025 older ferrets, then the one the card is open on (and its helper), registered last.
    const { handler, asked } = fresh(crowd([summary('target'), summary('target-helper', 'target')]));

    // Act
    const body = LiveCostSchema.parse(JSON.parse((await handler(callOf({ under: 'target' }))).body));

    // Assert
    expect(asked[0]?.sort()).toEqual(['target', 'target-helper']);
    expect(body.sessions.map(row => String(row.id))).toEqual(['target', 'target-helper']);
    expect(body.coverage.notAsked).toBe(0);
    expect(body.windows['1h'].calls).toBe(2);
  });

  test('asks for no more than it keeps, and says how many in scope it could not ask for', async () => {
    // Arrange: no scope, so the cap does apply — the root asked for must still be inside it.
    const { handler, asked } = fresh(crowd([summary('target')]));

    // Act
    const body = LiveCostSchema.parse(JSON.parse((await handler(callOf({}))).body));

    // Assert: input truncation (not asked) is reported apart from display truncation (not listed)
    expect(asked[0]).toHaveLength(SPEND_LIMITS.kept);
    expect(body.coverage.notAsked).toBe(26);
    expect(body.coverage.why).toContain('26');
    expect(body.coverage.omitted).toBe(SPEND_LIMITS.kept - 500);
  });

  test('keeps the requested root among the listed rows even when it is the quietest of a large pack', async () => {
    // Arrange: a lead with 600 helpers that all cost the same as it does; the root must still be listed first.
    const helpers = Array.from({ length: 600 }, (_, index) => summary(`h${String(index)}`, 'target'));
    const { handler } = fresh([summary('target'), ...helpers]);

    // Act
    const body = LiveCostSchema.parse(JSON.parse((await handler(callOf({ under: 'target' }))).body));

    // Assert
    expect(String(body.sessions[0]?.id)).toBe('target');
    expect(body.sessions).toHaveLength(500);
    expect(body.coverage.omitted).toBe(101);
  });

  test('hands the reader the generation of each session’s launch evidence, so a cached figure from before a relaunch is not served', async () => {
    const { handler, generations } = build(undefined, async ferret =>
      ferret === 'stranger' ? undefined : `gen-of-${ferret}`,
    );

    await handler(callOf({}));

    expect(generations[0]).toEqual(
      new Map([
        ['lead', 'gen-of-lead'],
        ['helper', 'gen-of-helper'],
      ]),
    );
  });

  test('asks with no generations when the daemon offers none', async () => {
    const { handler, generations } = build();

    await handler(callOf({}));

    expect(generations[0]).toBeUndefined();
  });

  describe('--under names a ferret by id OR callsign', () => {
    // The session's id and its callsign differ, as they do on a real daemon.
    const callsigns = async (reference: string) =>
      reference === 'review-helper'
        ? { kind: 'ferret' as const, id: id('helper') }
        : reference === 'twin'
          ? ({ kind: 'ambiguous', message: 'two ferrets are called twin: lead and helper' } as never)
          : reference === 'nobody'
            ? ({ kind: 'unknown' } as never)
            : { kind: 'ferret' as const, id: id(reference) };

    test('a callsign narrows to that ferret exactly as its id does, never to an empty scope shown as $0', async () => {
      const { handler } = build(undefined, undefined, callsigns);

      const byName = LiveCostSchema.parse(JSON.parse((await handler(callOf({ under: 'review-helper' }))).body));
      const byId = LiveCostSchema.parse(JSON.parse((await handler(callOf({ under: 'helper' }))).body));

      expect(byName.sessions.map(row => String(row.id))).toEqual(['helper']);
      expect(byName).toEqual(byId);
      expect(byName.windows['1h'].calls).toBe(1);
    });

    test('the lineage check applies to the ferret the callsign resolves to', async () => {
      const { handler } = build((caller, ferret) => ferret !== 'helper' || caller === 'owner', undefined, callsigns);

      await expect(handler(callOf({ under: 'review-helper' }, 'lead'))).rejects.toMatchObject({ status: 403 });
    });

    test('a callsign two ferrets hold is refused with the sentence, never guessed between', async () => {
      const { handler } = build(undefined, undefined, callsigns);

      await expect(handler(callOf({ under: 'twin' }))).rejects.toMatchObject({
        status: 409,
        code: 'ambiguous_name',
        message: 'two ferrets are called twin: lead and helper',
      });
    });

    test('a reference that names nobody is an error, not an empty scope: 404 for a person, the lineage refusal for a ferret', async () => {
      const { handler } = build(undefined, undefined, callsigns);

      await expect(handler(callOf({ under: 'nobody' }))).rejects.toMatchObject({ status: 404, code: 'unknown_ferret' });
      await expect(handler(callOf({ under: 'nobody' }, 'lead'))).rejects.toMatchObject({ status: 403 });
    });
  });
});

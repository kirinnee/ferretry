import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { RouteHandler } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { buildContext, contextHandler } from '../../../daemon/routes/context.ts';

import { CATALOG, T0 } from '../../support/context-fixtures.ts';

const id = (name: string): FerretId => name as FerretId;

const handlerOf = (
  analyze: (...args: unknown[]) => unknown,
  mayTouch = (_caller: FerretId, _ferret: FerretId) => true,
) => contextHandler({ analyze: analyze as never }, { mayTouch });

const callOf = (query: Record<string, string>, params: Record<string, string>, ferret?: string) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
      headers: { get: () => undefined },
    },
    params: new Map(Object.entries(params)),
    ...(ferret === undefined ? {} : { credential: { tokenClass: 'ferret', ferret } }),
  }) as never;

describe('GET /v1/ferrets/:ferretId/context', () => {
  test('asks for the whole pack unless told "self", and reads the cache unless told "fresh"', async () => {
    const asked: unknown[][] = [];
    const handler = handlerOf((...args) => (asked.push(args), { v: 1 }));
    const pack = await handler(callOf({}, { ferretId: 'lead' }));
    expect(JSON.parse(pack.body)).toEqual({ v: 1 });
    await handler(callOf({ scope: 'self', fresh: '1' }, { ferretId: 'lead' }));
    expect(asked.map(args => [args[0], args[1], (args[2] as { fresh: boolean }).fresh])).toEqual([
      ['lead', 'pack', false],
      ['lead', 'self', true],
    ]);
  });

  test('refuses a scope it does not know and an id it cannot use', async () => {
    const handler = handlerOf(() => ({}));
    await expect(handler(callOf({ scope: 'all' }, { ferretId: 'lead' }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_query',
    });
    await expect(handler(callOf({}, { ferretId: '' }))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_ferret_id',
    });
    await expect(handler(callOf({}, {}))).rejects.toMatchObject({ status: 400 });
  });

  test('a ferret reads its own lineage only: the others’ numbers are not its to see', async () => {
    const asked: ((ferret: string) => boolean)[] = [];
    const handler = handlerOf(
      (...args) => (asked.push((args[2] as { mayRead: (ferret: string) => boolean }).mayRead), { v: 1 }),
      (caller, ferret) => caller === ferret || ferret === 'helper',
    );
    await handler(callOf({}, { ferretId: 'lead' }, 'lead'));
    expect(asked[0]?.('helper')).toBe(true);
    expect(asked[0]?.('stranger')).toBe(false);
    await expect(handler(callOf({}, { ferretId: 'stranger' }, 'lead'))).rejects.toMatchObject({ status: 403 });
    // The owner (no ferret credential) reads any.
    await handler(callOf({}, { ferretId: 'stranger' }));
    expect(asked[1]?.('anyone')).toBe(true);
  });
});

describe('wiring the context read', () => {
  const summary = {
    id: id('lead'),
    name: 'lead',
    harness: 'claude-code',
    createdAt: new Date(T0).toISOString(),
  } as unknown as FerretSummary;
  const wire = (conversation: { events?: unknown }) => {
    return buildContext({
      kernel: {
        clock: { nowMs: () => T0, sleep: async () => undefined },
        events: { publish: () => undefined },
        jobs: { add: () => undefined },
      } as never,
      ferrets: {
        get: async () => summary,
        list: async () => [summary],
        mayTouch: () => true,
        summary: async () => undefined,
        resolve: async reference => ({ kind: 'ferret' as const, id: reference as FerretId }),
        loginTimeline: async () => ({ first: undefined, changes: [], transcripts: 1, launches: 0 }),
        turnUsage: async () => undefined,
      },
      conversation: conversation as never,
      rates: async () => CATALOG,
    }).handler as RouteHandler;
  };

  test('serves the analysis of the transcript Conversation reads', async () => {
    const handler = wire({ events: async () => ok({ v: 1, file: 'f', from: 0, end: 10, size: 10, events: [] }) });
    const body = JSON.parse((await handler(callOf({ scope: 'self' }, { ferretId: 'lead' }))).body) as {
      members: { id: string; status: string }[];
    };
    expect(body.members).toEqual([expect.objectContaining({ id: 'lead', status: 'read' })]);
  });

  test('says so when Conversation offers no such read, rather than showing an empty ferret', async () => {
    const handler = wire({});
    await expect(handler(callOf({ scope: 'self' }, { ferretId: 'lead' }))).rejects.toMatchObject({
      status: 503,
      code: 'plugin_unavailable',
    });
  });
});

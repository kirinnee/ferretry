import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { buildContext } from '../../../daemon/lib/context/index.ts';
import { CATALOG, message, usage } from '../../support/context-fixtures.ts';

const id = (name: string): FerretId => name as FerretId;
const summary = (name: string, parent?: string, extra: object = {}): FerretSummary =>
  ({
    id: id(name),
    name: `call-${name}`,
    state: 'working',
    login: 'work',
    ...(parent === undefined ? {} : { parent: id(parent) }),
    ...extra,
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

const lineage = new Map([['lead', ['lead', 'helper']]]);
const build = (
  listed: readonly FerretSummary[] = [summary('lead'), summary('helper', 'lead'), summary('stranger')],
) => {
  const ferrets = {
    list: async () => listed,
    get: async (ferret: FerretId) => listed.find(row => row.id === ferret),
    mayTouch: (caller: FerretId, ferret: FerretId) => lineage.get(caller)?.includes(ferret) ?? false,
    resolve: async (reference: string) => {
      const named = listed.filter(row => row.name === reference);
      if (named.length > 1) return { kind: 'ambiguous' as const, message: 'two ferrets' };
      const hit = listed.find(row => row.id === reference) ?? named[0];
      return hit === undefined ? { kind: 'unknown' as const } : { kind: 'ferret' as const, id: hit.id };
    },
    summary: async () => undefined,
  };
  const context = buildContext({
    kernel: { clock: { nowMs: () => Date.parse('2026-12-20T09:30:00.000Z'), sleep: async () => undefined } } as never,
    ferrets: ferrets as never,
    conversation: {
      events: async () =>
        ok({
          v: 1 as const,
          spendFromOffset: 0,
          file: 'f',
          from: 0,
          end: 1,
          size: 1,
          events: [message(1, 'user', 5), usage(2, { messageId: 'm' })],
        }),
    } as never,
    rates: async () => CATALOG,
  });
  const settled = async (query: Record<string, string> = {}, ferret?: string) => {
    let cost = await context.cost({ call: callOf(query, ferret) });
    for (let tries = 0; tries < 50 && cost.coverage.pending > 0; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
      cost = await context.cost({ call: callOf(query, ferret) });
    }
    return cost;
  };
  return { context, settled };
};

describe('GET /v1/usage/cost', () => {
  test('names every session not read yet, then sums them: the owner reads all, a ferret only its lineage', async () => {
    const { context, settled } = build();
    expect((await context.cost({ call: callOf({}) })).coverage).toMatchObject({ sessions: 3, pending: 3 });
    const all = await settled();
    expect(all).toMatchObject({
      coverage: { read: 3, pending: 0 },
      windows: { '1h': { calls: 3, usdMicros: 18_000 } },
    });
    expect(all.leads.map(lead => lead.id).sort()).toEqual(['lead', 'stranger']);
    const own = await settled({}, 'lead');
    expect(own.sessions.map(row => String(row.id)).sort()).toEqual(['helper', 'lead']);
  });

  test('`under` takes an id or a callsign and lists only that ferret and what is below it', async () => {
    const { settled } = build();
    for (const under of ['lead', 'call-lead'])
      expect((await settled({ under })).sessions.map(row => String(row.id)).sort()).toEqual(['helper', 'lead']);
    expect((await settled({ under: 'lead' })).sessions[0]).toMatchObject({ id: 'lead' });
  });

  test('refuses an empty name, an ambiguous one, an unknown one, and a ferret asking outside its lineage', async () => {
    const { context } = build([
      summary('a', undefined, { name: 'twin' }),
      summary('b', undefined, { name: 'twin' }),
      summary('lead'),
    ]);
    const refused = async (query: Record<string, string>, ferret?: string) =>
      await context.cost({ call: callOf(query, ferret) }).then(
        () => undefined,
        (error: { status: number; code: string }) => [error.status, error.code],
      );
    expect(await refused({ under: '' })).toEqual([400, 'invalid_query']);
    expect(await refused({ under: 'twin' })).toEqual([409, 'ambiguous_name']);
    expect(await refused({ under: 'nobody' })).toEqual([404, 'unknown_ferret']);
    expect(await refused({ under: 'nobody' }, 'lead')).toEqual([403, 'forbidden']);
    expect(await refused({ under: 'a' }, 'lead')).toEqual([403, 'forbidden']);
  });

  test('keeps a ferret asked for by name even among more sessions than the daemon keeps figures for', async () => {
    const many = Array.from({ length: 2_005 }, (_, n) =>
      summary(`s${String(n)}`, undefined, { stateAt: `2026-12-20T08:${String(10 + (n % 40))}:00.000Z` }),
    );
    const { context } = build([
      ...many,
      summary('wanted', undefined, { state: 'stopped', stateAt: '2020-01-01T00:00:00.000Z' }),
    ]);
    const cost = await context.cost({ call: callOf({ under: 'wanted' }) });
    expect(cost.sessions.map(row => String(row.id))).toEqual(['wanted']);
    expect((await context.cost({ call: callOf({}) })).coverage.notAsked).toBe(6);
  });
});

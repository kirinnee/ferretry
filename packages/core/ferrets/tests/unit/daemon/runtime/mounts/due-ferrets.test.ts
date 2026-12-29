import { describe, expect, test } from 'bun:test';
import { type DueFerretsView, DueFerretsViewSchema, type FerretId } from '../../../../../contract/index.ts';
import { dueFerretsRoutes } from '../../../../../daemon/lib/runtime/mounts/due-ferrets.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';

const DUE = 'mxko2u9z-10000000';
const LATER = 'mxko2u9z-10000001';
const inScope = (scope: string) => (scope === 'due' ? [DUE] : [DUE, LATER]) as FerretId[];

const world = () => {
  const kept = new Set<string>();
  const routes = dueFerretsRoutes({
    list: async scope =>
      ({
        ferrets: inScope(scope).map(id => ({ id, endedAt: '2026-11-03T12:00:00.000Z', kept: kept.has(id) })),
        total: inScope(scope).length,
      }) as unknown as DueFerretsView,
    everyOne: async scope => inScope(scope),
    set: async (ferrets, keep) => {
      for (const id of ferrets) keep ? kept.add(id) : kept.delete(id);
    },
  });
  const press = async (key: 'keep' | 'let-go', body: unknown) =>
    await routes[`POST /v1/archived-ferrets/${key}`](
      requestOf({ method: 'POST', path: `/v1/archived-ferrets/${key}`, body: JSON.stringify(body) }),
    );
  const read = async (scope?: string) =>
    await routes['GET /v1/archived-ferrets'](
      requestOf({ path: '/v1/archived-ferrets', query: scope === undefined ? {} : { scope } }),
    );
  return { press, read, kept };
};

describe('the owner keeps an archived ferret', () => {
  test('one, all of a scope, and letting go by a door of its own; each press answers the list after it', async () => {
    const { press, kept } = world();
    const states = async (key: 'keep' | 'let-go', body: unknown) =>
      DueFerretsViewSchema.parse(jsonOf(await press(key, body))).ferrets.map(ferret => ferret.kept);
    expect(await states('keep', { ferrets: 'all', scope: 'due' })).toEqual([true]);
    expect([...kept]).toEqual([DUE]);
    expect(await states('keep', { ferrets: [LATER], scope: 'archived' })).toEqual([true, true]);
    expect(await states('let-go', { ferrets: [DUE], scope: 'archived' })).toEqual([false, true]);
    expect(await states('let-go', { ferrets: 'all', scope: 'archived' })).toEqual([false, false]);
  });

  test('the read answers the list of its scope and refuses one it does not know', async () => {
    const { read } = world();
    expect(DueFerretsViewSchema.parse(jsonOf(await read('archived'))).ferrets).toHaveLength(2);
    expect(DueFerretsViewSchema.parse(jsonOf(await read('due'))).ferrets).toHaveLength(1);
    await expect(read()).rejects.toThrow('scope must be due or archived');
    await expect(read('all')).rejects.toThrow('scope must be due or archived');
  });

  test.each([
    { ferrets: [], scope: 'due' },
    { ferrets: ['../x'], scope: 'due' },
    { ferrets: 'all' },
    { ferrets: 'some', scope: 'due' },
    // The door says which of the two it is; a body cannot turn a Keep into letting go.
    { ferrets: 'all', scope: 'due', keep: false },
  ])('a body that is not a press is refused and changes nothing: %p', async body => {
    const { press, kept } = world();
    await expect(press('keep', body)).rejects.toThrow();
    expect(kept.size).toBe(0);
  });
});

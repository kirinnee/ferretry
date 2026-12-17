import { describe, expect, test } from 'bun:test';
import type { CallContext, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { repoOrderRoute, type WriteRepoSection } from '../../../daemon/features/repos/order.ts';
import { fakeMachine, registryOver } from './support.ts';

const callWith = (body: unknown, params: Record<string, string>): CallContext =>
  ({
    request: { text: async () => JSON.stringify(body) },
    params: new Map(Object.entries(params)),
  }) as unknown as CallContext;
const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as { status: number; code: string };
  }
  throw new Error('the route answered');
};
const WRITTEN: ConfigWriteOutcome = { kind: 'written', etag: 'e', loosened: [] };

const setup = async (outcome: ConfigWriteOutcome = WRITTEN) => {
  const world = registryOver(fakeMachine(['/home/me/work/alpha']));
  const made = await world.registry.register({ kind: 'existing-folder', path: '/home/me/work/alpha' });
  if (!made.ok) throw new Error('not registered');
  const writes: unknown[] = [];
  const write: WriteRepoSection = async (id, repos) => {
    writes.push([id, repos]);
    return outcome;
  };
  return { ...world, id: made.value.id, writes, route: repoOrderRoute(world.registry, write) };
};

describe('PUT /v1/projects/:id/repo-order', () => {
  test('saves the order in lower case, once each, and answers the order now in force', async () => {
    const { route, id, writes } = await setup();
    const response = await route(callWith({ order: ['O/Zinc', 'o/zinc', 'o/argon'] }, { id }));
    expect(response.status).toBe(200);
    expect(JSON.parse(String(response.body))).toEqual({ order: ['o/zinc', 'o/argon'] });
    expect(writes).toEqual([[id, { order: ['o/zinc', 'o/argon'] }]]);
  });

  test('an empty list removes the saved order', async () => {
    const { route, id, writes } = await setup();
    await route(callWith({ order: [] }, { id }));
    expect(writes).toEqual([[id, undefined]]);
  });

  test('answers 404 for a project nobody registered, and writes nothing', async () => {
    const { route, writes } = await setup();
    const failed = await failure(() =>
      route(callWith({ order: ['o/a'] }, { id: '99999999-9999-4999-8999-999999999999' })),
    );
    expect(failed.status).toBe(404);
    expect(writes).toEqual([]);
  });

  test('refuses a list that is not owner/name addresses', async () => {
    const { route, id } = await setup();
    expect((await failure(() => route(callWith({ order: ['nope'] }, { id })))).status).toBe(400);
  });

  test.each([
    [{ kind: 'conflict' } as ConfigWriteOutcome, 409, 'conflict'],
    [{ kind: 'held', etag: 'e', id: 'h', sentences: [] } as ConfigWriteOutcome, 409, 'held_for_owner'],
    [{ kind: 'refused', reason: 'schema', issues: [] } as ConfigWriteOutcome, 422, 'settings_refused'],
  ])('says why the file did not take it (%p)', async (outcome, status, code) => {
    const { route, id } = await setup(outcome);
    const failed = await failure(() => route(callWith({ order: ['o/a'] }, { id })));
    expect([failed.status, failed.code]).toEqual([status, code]);
  });
});

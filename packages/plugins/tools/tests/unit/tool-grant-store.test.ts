import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { GrantsFileSchema, grantOf, type ToolCall } from '../../contract/tool-acts/grants.ts';
import { GrantStore } from '../../daemon/lib/tool-acts/grant-store.ts';

const NOW = 1_800_000_000_000;
const call: ToolCall = {
  project: 'p1',
  tool: 'kubectl',
  install: 'work',
  kind: 'change',
  target: 'c/garden',
  ferret: 'f1',
};

/** One file on a serialized chain, as the kernel's port does it. */
function memoryState(): StatePort {
  let value: unknown;
  let chain: Promise<unknown> = Promise.resolve();
  return {
    read: async () => ({ ok: true, value }),
    remove: async () => {
      value = undefined;
    },
    update: (_file: unknown, fn: (current: unknown) => unknown) => {
      const run = chain.then(async () => {
        value = GrantsFileSchema.parse(await fn(value));
        return { ok: true as const, value };
      });
      chain = run.catch(() => undefined);
      return run;
    },
  } as unknown as StatePort;
}

describe('the grants file', () => {
  test('two runs at once cannot both take the last use of a count', async () => {
    const store = new GrantStore(memoryState(), () => NOW);
    const grant = grantOf('g1', call, 'ferret', { times: 1 }, NOW);
    expect(grant).toBeDefined();
    expect(await store.add(grant as NonNullable<typeof grant>)).toBe(true);
    const [a, b] = await Promise.all([store.take(call), store.take(call)]);
    expect([a, b].filter(each => each !== undefined)).toHaveLength(1);
    expect(await store.list()).toEqual([]);
  });

  test('a count counts down, a withdrawn yes covers nothing, and a project taken off ends its yes', async () => {
    const store = new GrantStore(memoryState(), () => NOW);
    await store.add(grantOf('g1', call, 'project', { times: 3 }, NOW) as never);
    expect((await store.take(call))?.id).toBe('g1');
    expect((await store.list())[0]?.left).toBe(2);
    expect(await store.withdraw('g1')).toBe(true);
    expect(await store.take(call)).toBeUndefined();
    await store.add(grantOf('g2', call, 'project', { times: 3 }, NOW) as never);
    expect(await store.endProject('p1')).toBe(true);
    expect(await store.list()).toEqual([]);
  });

  test('a time ends by the clock', async () => {
    let now = NOW;
    const store = new GrantStore(memoryState(), () => now);
    await store.add(grantOf('g1', call, 'ferret', { until: NOW + 1_000 }, NOW) as never);
    expect(await store.take(call)).toBeDefined();
    now = NOW + 1_000;
    expect(await store.take(call)).toBeUndefined();
    expect(await store.list()).toEqual([]);
  });
});

describe('a yes lasts for the install it was given for', () => {
  test('an install taken off, or given another login, ends its yes; the others stay', async () => {
    const store = new GrantStore(memoryState(), () => NOW);
    await store.add(grantOf('g1', call, 'project', { times: 10 }, NOW) as never);
    await store.add(grantOf('g2', { ...call, install: 'other' }, 'project', { times: 10 }, NOW) as never);
    await store.add(grantOf('g3', { ...call, project: 'p2' }, 'project', { times: 10 }, NOW) as never);
    // "work" of p1 is gone (or has another login now); the rest still stand.
    expect(await store.sweep(grant => !(grant.project === 'p1' && grant.install === 'work'))).toBe(true);
    expect((await store.list()).map(grant => grant.id).sort()).toEqual(['g2', 'g3']);
    // Nothing to end: the file is not written again.
    expect(await store.sweep(() => true)).toBe(true);
    expect(await store.list()).toHaveLength(2);
  });
});

/**
 * What Agenda provides to a chat's `^A3` (`conversation.reference-proof.attention`, docs/reference-standard.md §6): an ask's id
 * is unique on its machine, so a token proves by ONE read of that ask by id (`GET /v1/agenda/asks/:ask`), only for an id a
 * visible text holds, whoever raised it; a refusal or a 404 proves nothing; the asks-changed event reads again; and the address
 * is the item's own page under a ferret's conversation. Built as the shell builds a hook: over one client on one daemon.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders, ReferenceProof } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';
import { full } from '../../support/app/ask-world.ts';

const HOOK = 'conversation.reference-proof.attention';
const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;

/** A daemon holding `asks` by id; every read is recorded; `changed` fires the asks-changed event. */
const scripted = (asks: Record<string, ReturnType<typeof full> | number>) => {
  const reads: string[] = [];
  const listeners = new Set<(payload: unknown) => void>();
  const client = {
    call: async (route: string, init?: { readonly params?: Record<string, string> }) => {
      if (route !== 'GET /v1/agenda/asks/:ask') throw new Error(`no route ${route}`);
      const id = init?.params?.ask ?? '';
      reads.push(id);
      const held = asks[id];
      if (held === undefined || typeof held === 'number')
        throw Object.assign(new Error('refused'), { status: held ?? 404 });
      return held;
    },
    subscribe: (_event: unknown, listener: (payload: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as PluginClient;
  return {
    client,
    reads,
    asks,
    changed: () => {
      for (const listener of [...listeners]) listener({});
    },
  };
};

const proofOver = (client: PluginClient, daemon = 'daemon/laptop'): ReferenceProof => {
  const provide = hooks[HOOK];
  if (provide === undefined) throw new Error('Agenda provides no attention proof');
  return provide({ client, daemon }) as ReferenceProof;
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('conversation.reference-proof.attention', () => {
  it('is a machine-wide proof with an address and a way to name the ids a text holds', () => {
    const proof = proofOver(scripted({}).client);
    expect(proof.scope).toBe('machine');
    expect(typeof proof.href).toBe('function');
    expect(typeof proof.want).toBe('function');
  });

  it('reads nothing until a text wants an id, then one read per id however often it is wanted', async () => {
    const world = scripted({ A3: full(3), A4: full(4) });
    const proof = proofOver(world.client);
    const release = proof.watch({ ferret: 'f1' });
    await settle();
    expect(world.reads).toEqual([]);
    proof.want?.(['A3', 'A4'], { ferret: 'f1' });
    proof.want?.(['A3'], { ferret: 'f1' });
    await settle();
    expect(world.reads.sort()).toEqual(['A3', 'A4']);
    release();
  });

  it('proves an ask whoever raised it, so a lead’s ^A702 is not dead in a sub-ferret’s chat', async () => {
    const world = scripted({ A702: full(702, { from: 'lead-1', about: { kind: 'ferret', ref: 'lead-1' } }) });
    const proof = proofOver(world.client);
    proof.watch({ ferret: 'sub-9' });
    proof.want?.(['A702'], { ferret: 'sub-9' });
    await settle();
    expect(proof.prove('A702', { ferret: 'sub-9' })).toEqual({ key: 'A702', state: 'open' });
  });

  it('a resolved ask is still there; an unknown or refused one proves nothing and says nothing', async () => {
    const world = scripted({ A5: full(5, { state: 'answered' }), A6: 403 });
    const proof = proofOver(world.client);
    proof.watch({ ferret: 'f1' });
    proof.want?.(['A5', 'A6', 'A9'], { ferret: 'f1' });
    await settle();
    expect(proof.prove('A5', { ferret: 'f1' })?.state).toBe('open');
    expect(proof.prove('A6', { ferret: 'f1' })).toBeUndefined();
    expect(proof.prove('A9', { ferret: 'f1' })).toBeUndefined();
  });

  it('the address is the item’s own page under the ferret that raised it, else under this chat’s ferret', async () => {
    const world = scripted({
      A3: full(3, { from: 'raiser-1' }),
      A4: full(4, { from: undefined, about: { kind: 'machine' } }),
    });
    const proof = proofOver(world.client, 'daemon/laptop');
    proof.watch({ ferret: 'chat-7' });
    proof.want?.(['A3', 'A4'], { ferret: 'chat-7' });
    await settle();
    expect(proof.href?.('A3', { ferret: 'chat-7' })).toMatch(/\/agenda\/raiser-1\/A3$/u);
    expect(proof.href?.('A4', { ferret: 'chat-7' })).toMatch(/\/agenda\/chat-7\/A4$/u);
    expect(proof.href?.('A4', {})).toBeUndefined();
  });

  it('reads the ids it holds again when the machine’s asks change, and tells its listeners', async () => {
    const world = scripted({ A3: full(3) });
    const proof = proofOver(world.client);
    let told = 0;
    proof.subscribe(() => {
      told += 1;
    });
    proof.watch({ ferret: 'f1' });
    proof.want?.(['A3', 'A8'], { ferret: 'f1' });
    await settle();
    expect(proof.prove('A8', { ferret: 'f1' })).toBeUndefined();
    const before = told;
    world.asks.A8 = full(8);
    world.changed();
    await settle();
    expect(proof.prove('A8', { ferret: 'f1' })?.state).toBe('open');
    expect(told).toBeGreaterThan(before);
  });

  it('gives its event subscription back with its last watch', async () => {
    const world = scripted({ A3: full(3) });
    const proof = proofOver(world.client);
    const first = proof.watch({ ferret: 'f1' });
    const second = proof.watch({ ferret: 'f2' });
    first();
    second();
    proof.want?.(['A3'], { ferret: 'f1' });
    await settle();
    // nothing watches: an asks-changed event reads nothing
    const before = world.reads.length;
    world.changed();
    await settle();
    expect(world.reads.length).toBe(before);
  });
});

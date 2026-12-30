/**
 * What Topics provides to a text's `#T12` (`conversation.reference-proof.topic`): proved by one read of the topic itself, shown beside the chat
 * the words are in, and from anywhere else in the chat of the topic's own ferret.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders } from '@ferretry/app';
import app from '../../../app/index.ts';
import { topicProof } from '../../../app/reference-proof-hooks.ts';
import { topicRead } from '../../support/app/topic-world.ts';

const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;

const machine = () => {
  const reads: string[] = [];
  const listeners = new Set<(change: unknown) => void>();
  const topics: Record<string, unknown> = {
    A12: topicRead({ id: 'A12' as never, lead: 'lead-1' }),
    A13: topicRead({ id: 'A13' as never, state: 'archived' }),
  };
  const client = {
    call: async (route: string, init?: { readonly params?: Record<string, string> }) => {
      if (route !== 'GET /v1/topics/:id') throw new Error(`no route ${route}`);
      const id = init?.params?.id ?? '';
      reads.push(id);
      // An item's number is no topic: the machine answers 404.
      if (topics[id] === undefined) throw Object.assign(new Error('refused'), { status: 404 });
      return topics[id];
    },
    subscribe: (_event: unknown, listener: (change: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const changed = (ask: string): void => {
    for (const tell of [...listeners]) tell({ ask });
  };
  return { client: client as never, reads, topics, changed };
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const wanted = async (ids: readonly string[], show?: Parameters<typeof topicProof>[2]) => {
  const world = machine();
  const proof = topicProof(world.client, 'd1', show);
  proof.watch({ ferret: 'zoe' });
  proof.want?.(ids, { ferret: 'zoe' });
  await settle();
  return { ...world, proof };
};

describe('conversation.reference-proof.topic', () => {
  it('is given by the Topics half itself, for a whole machine', () => {
    const proof = hooks['conversation.reference-proof.topic']?.({ client: machine().client, daemon: 'd1' });
    expect(proof).toMatchObject({ scope: 'machine' });
  });

  it('proves a topic, open or archived, by one read each, and an item’s number never', async () => {
    const { proof, reads } = await wanted(['A12', 'A13', 'A3', 'A12']);
    expect(reads.sort()).toEqual(['A12', 'A13', 'A3']);
    expect(proof.prove('A12', {})).toMatchObject({ key: 'A12', state: 'open' });
    expect(proof.prove('A13', {})).toMatchObject({ key: 'A13', state: 'archived' });
    expect(proof.prove('A3', {})).toBeUndefined();
  });

  it('goes to the chat of the topic’s own ferret, or to the topic’s page when none leads it', async () => {
    const { proof } = await wanted(['A12', 'A13']);
    expect(proof.href?.('A12', { ferret: 'zoe' })).toBe('/d/d1/ferrets/lead-1/chat?topic=A12');
    expect(proof.href?.('A13', { ferret: 'zoe' })).toBe('/d/d1/topic/A13');
    expect(proof.href?.('A3', { ferret: 'zoe' })).toBeUndefined();
  });

  it('is shown beside the chat the words are in, also from an item over it; where the column is not in sight, or with no chat, it is not', async () => {
    const shown: unknown[] = [];
    const { proof } = await wanted(['A12'], at => shown.push(at) > 0);
    const inItem = { closest: () => ({}) } as unknown as HTMLElement;
    expect(proof.here?.('A12', { ferret: 'zoe' }, inItem)).toBe(true);
    expect(shown).toEqual([{ daemon: 'd1', ferret: 'zoe', topic: 'A12' }]);
    expect(proof.here?.('A12', {})).toBe(false);
    expect(proof.here?.('A3', { ferret: 'zoe' })).toBe(false);
    expect(shown).toHaveLength(1);
    const { proof: nowhere } = await wanted(['A12'], () => false);
    expect(nowhere.here?.('A12', { ferret: 'zoe' })).toBe(false);
  });

  it('reads a topic again when the machine says it changed', async () => {
    const { proof, topics, changed } = await wanted(['A12']);
    delete topics.A12;
    changed('A12');
    await settle();
    expect(proof.prove('A12', {})).toBeUndefined();
  });
});

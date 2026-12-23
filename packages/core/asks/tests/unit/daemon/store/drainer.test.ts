import { describe, expect, test } from 'bun:test';
import type { LeasedEffect, WorkerDb } from '@ferretry/kernel/worker-db';
import { err, ok } from '@ferretry/std';
import { AskNotTypedError } from '../../../../contract/v2/index.ts';
import { LEASE_MS, OutboxDrainer, retryAfterMs } from '../../../../daemon/lib/drainer.ts';
import type { AsksStorePort as AsksStore } from '../../../../daemon/lib/store/ports.ts';

const effect = (n: number, attempts = 1, payload?: string): LeasedEffect => ({
  effectId: `deliver:an_${n}`,
  kind: 'deliver',
  payload: payload ?? JSON.stringify({ ferret: `f${n}`, text: `hello ${n}` }),
  attempts,
  leaseUntil: 0,
});

/** A database that hands out `batches` of effects, one batch per claim, and records what the drainer did with each. */
function world(batches: readonly (readonly LeasedEffect[])[], options: { completeFails?: boolean } = {}) {
  const calls: string[] = [];
  let claims = 0;
  const db = {
    claim: async (limit: number, lease: number) => {
      calls.push(`claim ${limit} ${lease}`);
      return ok({ effects: batches[claims++] ?? [], dead: 0 });
    },
    complete: async (id: string, token: number) => {
      calls.push(`complete ${id} ${token}`);
      return options.completeFails ? err({ kind: 'lease-lost' as const, effectId: id }) : ok(null);
    },
    release: async (id: string, token: number, at: number) => {
      calls.push(`release ${id} ${token} ${at}`);
      return ok({ dead: false, deadTotal: 0 });
    },
  } as unknown as WorkerDb;
  return { calls, store: { db } as unknown as AsksStore };
}

const drainer = (
  store: AsksStore,
  send: (ferret: string, text: string, sendId: string) => Promise<void>,
  warned: string[] = [],
) =>
  new OutboxDrainer({
    store,
    nowMs: () => 1_000,
    warn: message => void warned.push(message),
    delivery: () => ({ send }),
  });

describe('draining the asks outbox', () => {
  test('sends each due effect with its effect id as the send id, then completes it under the lease token', async () => {
    const { calls, store } = world([[effect(1), effect(2, 3)]]);
    const sent: string[] = [];
    const done = await drainer(
      store,
      async (ferret, text, sendId) => void sent.push(`${ferret}|${text}|${sendId}`),
    ).drain();
    expect(done).toBe(2);
    expect(sent).toEqual(['f1|hello 1|deliver:an_1', 'f2|hello 2|deliver:an_2']);
    expect(calls).toEqual([`claim 20 ${LEASE_MS}`, 'complete deliver:an_1 1', 'complete deliver:an_2 3']);
  });

  test('the files an answer carries go in the same send, as its fourth argument', async () => {
    const files = [{ id: 'att_1', name: 'a.png' }];
    const { store } = world([[effect(1, 1, JSON.stringify({ ferret: 'f1', text: 'words', files }))]]);
    const seen: unknown[] = [];
    await new OutboxDrainer({
      store,
      nowMs: () => 0,
      warn: () => undefined,
      delivery: () => ({ send: async (...args) => void seen.push(args) }),
    }).drain();
    expect(seen).toEqual([['f1', 'words', 'deliver:an_1', files]]);
  });

  test('with no delivery provider nothing is claimed, so nothing is burned', async () => {
    const { calls, store } = world([[effect(1)]]);
    const none = new OutboxDrainer({ store, nowMs: () => 0, warn: () => undefined, delivery: () => undefined });
    expect(await none.drain()).toBe(0);
    expect(calls).toEqual([]);
  });

  test('a ferret that cannot be typed into yet is retried later without a warning; any other failure warns', async () => {
    const warned: string[] = [];
    const first = world([[effect(1, 2)]]);
    await drainer(first.store, async () => Promise.reject(new AskNotTypedError('composer occupied')), warned).drain();
    expect(first.calls[1]).toBe(`release deliver:an_1 2 ${1_000 + retryAfterMs(2)}`);
    expect(warned).toEqual([]);
    const second = world([[effect(2)]]);
    await drainer(second.store, async () => Promise.reject(new Error('boom')), warned).drain();
    expect(second.calls[1]).toBe(`release deliver:an_2 1 ${1_000 + retryAfterMs(1)}`);
    expect(warned).toEqual(['asks: delivering deliver:an_2 failed: Error: boom']);
  });

  test('a payload nobody can read is released at once, never sent', async () => {
    const { calls, store } = world([[effect(1, 1, 'not json')]]);
    const sent: string[] = [];
    expect(await drainer(store, async (_f, _t, id) => void sent.push(id)).drain()).toBe(0);
    expect(sent).toEqual([]);
    expect(calls[1]).toBe('release deliver:an_1 1 1000');
  });

  test('an effect whose lease another holder took is not counted: its send carried the same id', async () => {
    const { store } = world([[effect(1)]], { completeFails: true });
    expect(await drainer(store, async () => undefined).drain()).toBe(0);
  });

  test('a full batch claims again, at most five batches per drain; an abort stops it', async () => {
    const full = (from: number) => Array.from({ length: 20 }, (_, i) => effect(from + i));
    const { calls, store } = world([full(0), full(20), full(40), full(60), full(80), full(100)]);
    expect(await drainer(store, async () => undefined).drain()).toBe(100);
    expect(calls.filter(call => call.startsWith('claim'))).toHaveLength(5);
    const controller = new AbortController();
    controller.abort();
    await expect(drainer(world([[effect(1)]]).store, async () => undefined).drain(controller.signal)).rejects.toThrow();
  });

  test('the retry backoff starts at five seconds, doubles, and stops at five minutes', () => {
    expect([1, 2, 3, 4, 20].map(retryAfterMs)).toEqual([5_000, 10_000, 20_000, 40_000, 300_000]);
    expect(retryAfterMs(0)).toBe(5_000);
  });
});

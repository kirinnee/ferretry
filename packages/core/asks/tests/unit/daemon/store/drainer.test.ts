import { describe, expect, test } from 'bun:test';
import type { LeasedEffect, WorkerDb } from '@ferretry/kernel/worker-db';
import { err, ok } from '@ferretry/std';
import { AskFerretGoneError, AskFerretStoppedError, AskNotTypedError } from '../../../../contract/v2/index.ts';
import { GONE_LOOKS, LEASE_MS, OutboxDrainer, retryAfterMs, WARN_EVERY_MS } from '../../../../daemon/lib/drainer.ts';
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

  test('with no delivery provider nothing is claimed, so nothing is burned', async () => {
    const { calls, store } = world([[effect(1)]]);
    const none = new OutboxDrainer({ store, nowMs: () => 0, warn: () => undefined, delivery: () => undefined });
    expect(await none.drain()).toBe(0);
    expect(calls).toEqual([]);
  });

  test('a later line of a ferret waits behind one that could not be typed yet, and never passes it; another ferret waits for nobody', async () => {
    const to = (n: number, ferret: string, attempts = 1) =>
      effect(n, attempts, JSON.stringify({ ferret, text: `line ${n}` }));
    const { calls, store } = world([
      [to(1, 'wren'), to(2, 'wren'), to(3, 'robin')],
      [to(4, 'wren')],
      [to(4, 'wren', 2), to(1, 'wren', 2), to(2, 'wren', 2)],
      [to(4, 'wren', 3)],
    ]);
    const sent: string[] = [];
    let busy = true;
    const one = drainer(store, async (ferret, text) => {
      if (busy && ferret === 'wren') throw new AskNotTypedError('composer occupied');
      sent.push(`${ferret}: ${text}`);
    });
    await one.drain();
    expect(sent).toEqual(['robin: line 3']);
    const again = 1_000 + retryAfterMs(1);
    expect(calls.filter(each => each.startsWith('release'))).toEqual([
      `release deliver:an_1 1 ${again}`,
      `release deliver:an_2 1 ${again}`,
    ]);
    busy = false;
    for (let turn = 0; turn < 3; turn += 1) await one.drain();
    expect(sent).toEqual(['robin: line 3', 'wren: line 1', 'wren: line 2', 'wren: line 4']);
  });

  test('a line whose first is never tried again waits a minute at most', async () => {
    const { store } = world([
      [effect(1, 1, JSON.stringify({ ferret: 'wren', text: 'first' }))],
      [effect(2, 1, JSON.stringify({ ferret: 'wren', text: 'second' }))],
    ]);
    const sent: string[] = [];
    let now = 1_000;
    const one = new OutboxDrainer({
      store,
      nowMs: () => now,
      warn: () => undefined,
      delivery: () => ({
        send: async (_ferret, text) => {
          if (text === 'first') throw new AskNotTypedError('starting');
          sent.push(text);
        },
      }),
    });
    await one.drain();
    now += retryAfterMs(1) + 60_000;
    await one.drain();
    expect(sent).toEqual(['second']);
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

  test('a payload nobody can read is never sent: it is ended with ONE warning, not retried (with no limit of tries it would spin)', async () => {
    const warned: string[] = [];
    for (const payload of [
      'not json',
      'null',
      JSON.stringify({ ferret: 'f1' }),
      JSON.stringify({ ferret: 1, text: 'x' }),
    ]) {
      const { calls, store } = world([[effect(1, 1, payload)]]);
      const sent: string[] = [];
      expect(await drainer(store, async (_f, _t, id) => void sent.push(id), warned).drain()).toBe(0);
      expect(sent).toEqual([]);
      expect(calls[1]).toBe('complete deliver:an_1 1');
      expect(calls.filter(call => call.startsWith('release'))).toEqual([]);
    }
    expect(warned).toHaveLength(4);
    expect(warned[0]).toContain('deliver:an_1');
  });

  test('a ferret that is gone is ended only after three looks in a row AND a minute; the item is told first, then the row ends, nothing is delivered', async () => {
    const told: string[] = [];
    const warned: string[] = [];
    // ONE drainer is driven three times, 30 s apart: it keeps its count of looks and the first look's time in memory.
    let now = 1_000;
    const calls: string[] = [];
    let claims = 0;
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: claims++ < GONE_LOOKS ? [effect(1)] : [], dead: 0 } }),
      complete: async (id: string, token: number) => (
        calls.push(`complete ${id} ${token}`), { ok: true as const, value: null }
      ),
      release: async (id: string, token: number, at: number) => (
        calls.push(`release ${id} ${token} ${at}`), { ok: true as const, value: { dead: false, deadTotal: 0 } }
      ),
    };
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => now,
      warn: message => void warned.push(message),
      delivery: () => ({ send: async () => Promise.reject(new AskFerretGoneError('session not found: f1')) }),
      gone: async ({ effectId, ferret }) => void told.push(`${effectId}|${ferret}`),
    });
    for (let look = 1; look <= GONE_LOOKS; look += 1) {
      await one.drain();
      now += 30_000;
    }
    expect(calls).toEqual([
      `release deliver:an_1 1 ${1_000 + retryAfterMs(1)}`,
      `release deliver:an_1 1 ${31_000 + retryAfterMs(1)}`,
      'complete deliver:an_1 1',
    ]);
    expect(told).toEqual(['deliver:an_1|f1']);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('gone');
  });

  test('a ferret reported gone and then found again is never ended: the count starts over', async () => {
    const calls: string[] = [];
    let step = 0;
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [effect(1)], dead: 0 } }),
      complete: async (id: string, token: number) => (
        calls.push(`complete ${id} ${token}`), { ok: true as const, value: null }
      ),
      release: async (id: string, token: number, at: number) => (
        calls.push(`release ${id} ${token} ${at}`), { ok: true as const, value: { dead: false, deadTotal: 0 } }
      ),
    };
    const told: string[] = [];
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => 1_000,
      warn: () => undefined,
      delivery: () => ({
        // gone, gone, found (the send goes through), gone, gone: never three in a row.
        send: async () => {
          step += 1;
          if (step === 3) return;
          throw new AskFerretGoneError('session not found: f1');
        },
      }),
      gone: async ({ effectId }) => void told.push(effectId),
    });
    for (let look = 0; look < 5; look += 1) await one.drain();
    expect(told).toEqual([]);
    expect(calls.filter(call => call.startsWith('complete'))).toEqual(['complete deliver:an_1 1']);
  });

  test('when the item cannot be told, the row stays and the ferret is looked at again: the sentence is never lost', async () => {
    const calls: string[] = [];
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [effect(1)], dead: 0 } }),
      complete: async (id: string, token: number) => (
        calls.push(`complete ${id} ${token}`), { ok: true as const, value: null }
      ),
      release: async (id: string, token: number, at: number) => (
        calls.push(`release ${id} ${token} ${at}`), { ok: true as const, value: { dead: false, deadTotal: 0 } }
      ),
    };
    const warned: string[] = [];
    let now = 1_000;
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => now,
      warn: message => void warned.push(message),
      delivery: () => ({ send: async () => Promise.reject(new AskFerretGoneError('session not found: f1')) }),
      gone: async () => Promise.reject(new Error('asks database busy')),
    });
    for (let look = 0; look < GONE_LOOKS + 1; look += 1) {
      await one.drain();
      now += 30_000;
    }
    expect(calls.filter(call => call.startsWith('complete'))).toEqual([]);
    expect(warned.some(message => message.includes('could not be marked as not delivered'))).toBe(true);
  });

  test('a stopped ferret warns at the first try and then once a day per effect, not every retry', async () => {
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [effect(1, 1)], dead: 0 } }),
      complete: async () => ({ ok: true as const, value: null }),
      release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
    };
    const warned: string[] = [];
    let now = 1_000;
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => now,
      warn: message => void warned.push(message),
      delivery: () => ({
        send: async () => Promise.reject(new Error('the ferret could not be revived: a money limit')),
      }),
    });
    for (let look = 0; look < 50; look += 1) {
      await one.drain();
      now += 5 * 60_000;
    }
    expect(warned).toHaveLength(1);
    now += WARN_EVERY_MS;
    await one.drain();
    expect(warned).toHaveLength(2);
    for (let look = 0; look < 20; look += 1) {
      now += 5 * 60_000;
      await one.drain();
    }
    expect(warned).toHaveLength(2);
  });

  test('any other refusal (a stopped ferret, a refused start) is retried with a warning and never ended, however many times', async () => {
    const calls: string[] = [];
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [effect(1, 500)], dead: 0 } }),
      complete: async (id: string, token: number) => (
        calls.push(`complete ${id} ${token}`), { ok: true as const, value: null }
      ),
      release: async (id: string, token: number, at: number) => (
        calls.push(`release ${id} ${token} ${at}`), { ok: true as const, value: { dead: false, deadTotal: 0 } }
      ),
    };
    const warned: string[] = [];
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => 1_000,
      warn: message => void warned.push(message),
      delivery: () => ({
        send: async () => Promise.reject(new Error('the ferret could not be revived: a money limit')),
      }),
      gone: async () => Promise.reject(new Error('never asked')),
    });
    await one.drain();
    expect(calls).toEqual([`release deliver:an_1 500 ${1_000 + 300_000}`]);
    expect(warned).toHaveLength(1);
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
    // With no limit of tries the count grows without end: the wait is still the five minutes, never NaN or Infinity.
    expect(retryAfterMs(1_000_000)).toBe(300_000);
    expect(retryAfterMs(Number.MAX_SAFE_INTEGER)).toBe(300_000);
  });
});

describe('a waiting answer starts a ferret only in its first tries; a refusal in between says the ferret is there', () => {
  test('a held notice (hold: true) never starts a ferret, from the very first try; it says nothing on an item, even when its ferret is gone', async () => {
    const seen: unknown[] = [];
    const told: string[] = [];
    const calls: string[] = [];
    let now = 1_000;
    const db = {
      claim: async () => ({
        ok: true as const,
        value: {
          effects: [{ ...effect(1, 1), payload: JSON.stringify({ ferret: 'f1', text: 'hi', hold: true }) }],
          dead: 0,
        },
      }),
      complete: async (id: string) => (calls.push(`complete ${id}`), { ok: true as const, value: null }),
      release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
    };
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => now,
      warn: () => undefined,
      delivery: () => ({
        send: async (_f, _t, _id, options) => {
          seen.push(options);
          throw new AskFerretGoneError('session not found');
        },
      }),
      gone: async ({ effectId }) => void told.push(effectId),
    });
    for (let look = 0; look < 4; look += 1) {
      await one.drain();
      now += 30_000;
    }
    expect(seen[0]).toEqual({ mayStart: false });
    expect(told).toEqual([]);
    expect(calls).toEqual(['complete deliver:an_1']);
  });

  test('a told line carries its time: the delivery gets it as answeredAt; without it, or with a time nobody can read, as before', async () => {
    const seen: unknown[] = [];
    const payloads = [
      { ferret: 'f1', text: 'hi', at: '2026-12-24T12:00:00.000Z' },
      { ferret: 'f1', text: 'hi' },
      { ferret: 'f1', text: 'hi', at: 'not a time' },
    ];
    for (const payload of payloads) {
      const db = {
        claim: async () => ({
          ok: true as const,
          value: {
            effects: [{ ...effect(1, 1), effectId: 'tell:board:s1', payload: JSON.stringify(payload) }],
            dead: 0,
          },
        }),
        complete: async () => ({ ok: true as const, value: null }),
        release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
      };
      await new OutboxDrainer({
        store: { db } as unknown as AsksStore,
        nowMs: () => 1_000,
        warn: () => undefined,
        delivery: () => ({
          send: async (_f, _t, _id, options) => void seen.push(options),
        }),
      }).drain();
    }
    expect(seen).toEqual([
      { mayStart: true, answeredAt: '2026-12-24T12:00:00.000Z' },
      { mayStart: true },
      { mayStart: true },
    ]);
  });

  const dbOf = (attempts: () => number) => ({
    claim: async () => ({ ok: true as const, value: { effects: [effect(1, attempts())], dead: 0 } }),
    complete: async () => ({ ok: true as const, value: null }),
    release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
  });

  test('mayStart is true for tries 1 to 10 and false from the 11th (a revived row comes back at 10, so its first try is the 11th)', async () => {
    let attempts = 1;
    const seen: boolean[] = [];
    const one = new OutboxDrainer({
      store: {
        db: dbOf(() => attempts),
        one: async () => ({ at: '2026-12-24T12:00:00.000Z' }),
      } as unknown as AsksStore,
      nowMs: () => 1_000,
      warn: () => undefined,
      delivery: () => ({
        send: async (_f, _t, _id, options) => {
          seen.push(options?.mayStart === true);
          throw new Error('stopped');
        },
      }),
    });
    for (attempts = 1; attempts <= 12; attempts += 1) await one.drain();
    expect(seen).toEqual([true, true, true, true, true, true, true, true, true, true, false, false]);
  });

  test("M1b: the answer's own time (ask_acts.at) goes to the delivery with the first ten tries, and with none after", async () => {
    let attempts = 1;
    const seen: unknown[] = [];
    const store = {
      db: dbOf(() => attempts),
      one: async () => ({ at: '2026-12-24T12:00:00.000Z' }),
    } as unknown as AsksStore;
    const one = new OutboxDrainer({
      store,
      nowMs: () => 1_000,
      warn: () => undefined,
      delivery: () => ({
        send: async (_f, _t, _id, options) => {
          seen.push(options);
          throw new Error('stopped');
        },
      }),
    });
    for (attempts = 1; attempts <= 11; attempts += 10) await one.drain();
    expect(seen).toEqual([{ mayStart: true, answeredAt: '2026-12-24T12:00:00.000Z' }, { mayStart: false }]);
  });

  test('looks at a gone ferret must be in a row: any other refusal in between starts the count over', async () => {
    let now = 1_000;
    let step = 0;
    const calls: string[] = [];
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [effect(1)], dead: 0 } }),
      complete: async (id: string) => (calls.push(`complete ${id}`), { ok: true as const, value: null }),
      release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
    };
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => now,
      warn: () => undefined,
      delivery: () => ({
        // gone, gone, another refusal (the ferret is there), gone, gone: never three in a row, however much time passes.
        send: async () => {
          step += 1;
          throw step === 3 ? new Error('the ferret is stopped') : new AskFerretGoneError('session not found');
        },
      }),
      gone: async () => undefined,
    });
    for (let look = 0; look < 5; look += 1) {
      await one.drain();
      now += 60_000;
    }
    expect(calls).toEqual([]);
  });
});

describe('M2: the item says the answer waits, at the FIRST refusal that says the ferret is stopped, once per effect', () => {
  const run = async (
    payload: string,
    errors: (look: number) => Error,
    drains: number,
    waits?: (effectId: string) => Promise<void>,
  ) => {
    const told: string[] = [];
    const warned: string[] = [];
    let look = 0;
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [{ ...effect(1, 1), payload }], dead: 0 } }),
      complete: async () => ({ ok: true as const, value: null }),
      release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
    };
    const one = new OutboxDrainer({
      store: { db } as unknown as AsksStore,
      nowMs: () => 1_000,
      warn: message => void warned.push(message),
      delivery: () => ({
        send: async () => {
          look += 1;
          throw errors(look);
        },
      }),
      waits: async ({ effectId, ferret }) => {
        await (waits?.(effectId) ?? Promise.resolve());
        told.push(`${effectId}|${ferret}`);
      },
    });
    for (let n = 0; n < drains; n += 1) await one.drain();
    return { told, warned };
  };
  const payload = JSON.stringify({ ferret: 'f1', text: 'x' });

  test('the first stopped refusal tells the item; twelve more tell nothing', async () => {
    const { told } = await run(payload, () => new AskFerretStoppedError('the ferret is stopped'), 13);
    expect(told).toEqual(['deliver:an_1|f1']);
  });

  test('another refusal (not stopped) never tells the item; a held notice never does either', async () => {
    expect((await run(payload, () => new Error('boom'), 3)).told).toEqual([]);
    const held = JSON.stringify({ ferret: 'f1', text: 'x', hold: true });
    expect((await run(held, () => new AskFerretStoppedError('stopped'), 3)).told).toEqual([]);
  });

  test('when telling the item fails, it is warned and the next stopped refusal tells again', async () => {
    let calls = 0;
    const { told, warned } = await run(
      payload,
      () => new AskFerretStoppedError('stopped'),
      3,
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('database busy');
      },
    );
    expect(told).toEqual(['deliver:an_1|f1']);
    expect(warned.some(message => message.includes('asks: deliver:an_1 could not be marked as waiting'))).toBe(true);
  });
});

describe('an answer whose time cannot be read may not start the ferret this try', () => {
  const tries = async (one: unknown, effectId: string): Promise<unknown[]> => {
    const seen: unknown[] = [];
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [{ ...effect(1, 1), effectId }], dead: 0 } }),
      complete: async () => ({ ok: true as const, value: null }),
      release: async () => ({ ok: true as const, value: { dead: false, deadTotal: 0 } }),
    };
    const drainer = new OutboxDrainer({
      store: { db, one } as unknown as AsksStore,
      nowMs: () => 1_000,
      warn: () => undefined,
      delivery: () => ({
        send: async (_f, _t, _id, options) => {
          seen.push(options);
          throw new Error('stopped');
        },
      }),
    });
    await drainer.drain();
    return seen;
  };

  test('the act row is missing, or the read fails: this try is mayStart false (a running ferret still gets it; a stopped one is a plain refusal)', async () => {
    expect(await tries(async () => undefined, 'deliver:an_1')).toEqual([{ mayStart: false }]);
    expect(
      await tries(async () => {
        throw new Error('busy');
      }, 'deliver:an_1'),
    ).toEqual([{ mayStart: false }]);
  });

  test('a notice or a tell (no act, no answer time) keeps today: it may start the ferret', async () => {
    expect(await tries(async () => undefined, 'tell:vault:x')).toEqual([{ mayStart: true }]);
  });
});

describe('an accepted answer ends its row only on proof (the receipt), never on "accepted" alone', () => {
  const run = async (
    receipt: (() => Promise<unknown>) | undefined,
    over: { hold?: boolean; lostFails?: boolean; arrivedFails?: boolean } = {},
  ) => {
    const calls: string[] = [];
    const told: string[] = [];
    const warned: string[] = [];
    const payload = JSON.stringify({ ferret: 'f1', text: 'hello', ...(over.hold === true ? { hold: true } : {}) });
    const db = {
      claim: async () => ({ ok: true as const, value: { effects: [{ ...effect(1, 3, payload) }], dead: 0 } }),
      complete: async () => {
        calls.push('complete');
        return { ok: true as const, value: null };
      },
      release: async () => {
        calls.push('release');
        return { ok: true as const, value: { dead: false, deadTotal: 0 } };
      },
    };
    const drainer = new OutboxDrainer({
      store: { db, one: async () => ({ at: '2026-12-24T12:00:00.000Z' }) } as unknown as AsksStore,
      nowMs: () => 1_000,
      warn: message => warned.push(message),
      delivery: () => ({
        send: async () => undefined,
        ...(receipt === undefined ? {} : { receipt: receipt as never }),
      }),
      arrived: async () => {
        if (over.arrivedFails === true) throw new Error('the item is locked');
        told.push('arrived');
        calls.push('arrived');
      },
      lost: async () => {
        if (over.lostFails === true) throw new Error('the item is locked');
        told.push('lost');
      },
    });
    await drainer.drain();
    return { calls, told, warned };
  };

  test('delivered: the item is told FIRST (a crash between the two leaves nothing to repair), then the row ends', async () => {
    const r = await run(async () => ({ state: 'delivered' }));
    expect(r).toEqual({ calls: ['arrived', 'complete'], told: ['arrived'], warned: [] });
  });

  test('no receipt to ask: an accepted send counts as delivered (today)', async () => {
    const r = await run(undefined);
    expect(r).toEqual({ calls: ['arrived', 'complete'], told: ['arrived'], warned: [] });
  });

  test('pending (waiting in the queue, or not readable): the row stays, is asked again later, nothing is said, no warning', async () => {
    expect(await run(async () => ({ state: 'pending' }))).toEqual({ calls: ['release'], told: [], warned: [] });
    expect(
      await run(async () => {
        throw new Error('unreadable');
      }),
    ).toEqual({ calls: ['release'], told: [], warned: [] });
  });

  test('typed but never confirmed: the row ends with ONE warning, the item is told it may not have arrived, and it never says "arrived"', async () => {
    const r = await run(async () => ({ state: 'failed', reason: 'timed_out' }));
    expect(r.calls).toEqual(['complete']);
    expect(r.told).toEqual(['lost']);
    expect(r.warned).toHaveLength(1);
    expect(r.warned[0]).toContain('timed_out');
  });

  test('cancelled (the owner took the message back): the row ends quietly, the item is told NOTHING, and the warning does not say it was typed', async () => {
    const r = await run(async () => ({ state: 'failed', reason: 'cancelled' }));
    expect(r.calls).toEqual(['complete']);
    expect(r.told).toEqual([]);
    expect(r.warned).toHaveLength(1);
    expect(r.warned[0]).not.toContain('typed but');
    expect(r.warned[0]).toContain('cancelled');
  });

  test('timed_out and an unproven landing: the row ends with ONE warning and the item is told it may not have arrived (never "arrived")', async () => {
    for (const reason of ['timed_out', 'ferret_ended']) {
      const r = await run(async () => ({ state: 'failed', reason }));
      expect(r).toMatchObject({ calls: ['complete'], told: ['lost'] });
      expect(r.warned).toHaveLength(1);
    }
  });

  test('when the item cannot be told it may not have arrived, the row STAYS (released, as gone does) and the next try tells again', async () => {
    const r = await run(async () => ({ state: 'failed', reason: 'timed_out' }), { lostFails: true });
    expect(r.calls).toEqual(['release']);
    expect(r.told).toEqual([]);
    expect(r.warned.some(line => line.includes('could not be marked as not confirmed'))).toBe(true);
  });

  test('when the item cannot be told it arrived, the row still ends and the warning names the effect', async () => {
    const r = await run(async () => ({ state: 'delivered' }), { arrivedFails: true });
    expect(r.calls).toEqual(['complete']);
    expect(r.told).toEqual([]);
    expect(r.warned).toEqual(['asks: deliver:an_1 could not be marked as arrived: Error: the item is locked']);
  });

  test('a held notice says nothing on an item either way', async () => {
    expect((await run(async () => ({ state: 'delivered' }), { hold: true })).told).toEqual([]);
    expect((await run(async () => ({ state: 'failed', reason: 'x' }), { hold: true })).told).toEqual([]);
  });
});

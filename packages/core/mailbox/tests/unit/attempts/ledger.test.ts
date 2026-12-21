import { describe, expect, test } from 'bun:test';
import type { DeliverRequest } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { lastAttempt, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

const last = (request: DeliverRequest | undefined): DeliverRequest => {
  if (request === undefined) throw new Error('nothing was handed over');
  return request;
};

describe('S-2 write-ahead', () => {
  test('prepared and handed are on disk before any byte is handed to the tail', async () => {
    // Arrange
    const r = rig();
    const seen: string[][] = [];
    r.port.onRequest = () => void seen.push(r.store.writes.map(entry => lastAttempt(entry)?.phase ?? 'none'));
    // Act
    const status = await send(r, 's1');
    // Assert
    expect(seen).toEqual([['prepared', 'handed']]);
    expect(status).toMatchObject({ sendId: 's1', state: 'in-flight' });
    expect(r.port.requests).toHaveLength(1);
    expect(last(r.port.requests[0])).toMatchObject({
      sendId: 's1',
      text: 'words of s1',
      attempt: { n: 1, channel: 'mcp-channel', phase: 'handed' },
    });
  });

  test('the same send id is never a second message', async () => {
    const r = rig();
    await send(r, 's1');
    const again = await send(r, 's1', ['typed'], 'other words');
    expect(again.attempts).toHaveLength(1);
    expect(r.port.requests).toHaveLength(1);
    expect(await r.ledger.status('s1')).toEqual(again);
    expect(await r.ledger.status('nope')).toBeUndefined();
  });
});

describe('S-3 and S-4 one result per attempt, and a refusal goes to the next channel', () => {
  test('refused: the same send goes to the next channel as attempt 2, once', async () => {
    // Arrange
    const r = rig();
    await send(r, 's1');
    // Act
    r.port.settle(last(r.port.requests[0]), { result: 'refused', reason: 'no wrapper' });
    await flush();
    // Assert
    expect(r.port.requests.map(q => [q.attempt.n, q.attempt.channel])).toEqual([
      [1, 'mcp-channel'],
      [2, 'typed'],
    ]);
    expect((await r.ledger.status('s1'))?.attempts.map(a => a.phase)).toEqual(['refused', 'handed']);
  });

  test('refused by every channel: the send is refused and keeps none of its words', async () => {
    const r = rig();
    await send(r, 's1');
    r.port.settle(last(r.port.requests[0]), { result: 'refused', reason: 'a' });
    await flush();
    r.port.settle(last(r.port.requests[1]), { result: 'refused', reason: 'b' });
    await flush();
    expect(await r.ledger.status('s1')).toMatchObject({ state: 'refused' });
    expect(r.store.entries.get('s1')).not.toHaveProperty('text');
    expect(r.port.requests).toHaveLength(2);
  });

  test('an answer for an attempt that is not the open one is ignored and reported', async () => {
    const r = rig();
    await send(r, 's1');
    const first = last(r.port.requests[0]);
    r.port.settle(first, { result: 'acked', key: 'k1' });
    await flush();
    r.port.settle(first, { result: 'refused', reason: 'late' }); // a second answer for the same attempt
    r.port.settle({ ...first, sendId: 'ghost' }, { result: 'acked' });
    r.port.settle({ ...first, attempt: { ...first.attempt, n: 9 } }, { result: 'acked' });
    await flush();
    expect(r.anomalies).toHaveLength(3);
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
    expect(r.port.requests).toHaveLength(1);
  });
});

describe('S-5 acked is never sent again; no proof in the window is unconfirmed', () => {
  test('acked, then the harness shows it by its key: proven, and never handed over again', async () => {
    const r = rig();
    await send(r, 's1');
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
    r.port.proof(proofOf('send-1'));
    await flush();
    expect(await r.ledger.status('s1')).toMatchObject({
      state: 'proven',
      attempts: [{ phase: 'proven', key: 'send-1' }],
    });
    await r.clock.advance(WINDOW_MS * 2);
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('proven');
    expect(r.port.requests).toHaveLength(1);
    expect(r.clock.pending()).toBe(0);
  });

  test('a proof that arrives before the ack is held and proves the send when the ack comes', async () => {
    const r = rig();
    await send(r, 's1');
    r.texts.set('rec-send-1', 'words of s1');
    r.port.proof(proofOf('send-1'));
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('proven');
  });

  test('no proof inside the window: unconfirmed, with the reason, and still sent once', async () => {
    const r = rig();
    await send(r, 's1');
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
    await flush();
    await r.clock.advance(WINDOW_MS - 1);
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
    await r.clock.advance(1);
    await flush();
    const status = await r.ledger.status('s1');
    expect(status).toMatchObject({
      state: 'unconfirmed',
      attempts: [{ phase: 'unconfirmed', reason: 'the harness did not show the message in time' }],
    });
    expect(r.port.requests).toHaveLength(1);
  });

  test('a proof for a key nobody holds is kept for a while and then forgotten, never an error', async () => {
    const r = rig();
    for (let at = 0; at < 300; at += 1) r.port.proof(proofOf(`stray-${at}`));
    await flush();
    await send(r, 's1');
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'stray-0' }); // the oldest was dropped
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
  });
});

describe('typed sends link to the harness id by the words of the record (lead decision)', () => {
  test('a typed attempt has no key at ack; the proof for a record with its words gives it the Claude user-message uuid', async () => {
    const r = rig();
    await send(r, 's1', ['typed'], 'please run the tests');
    r.port.settle(last(r.port.requests[0]), { result: 'acked' });
    await flush();
    r.texts.set('rec-1', '  please run the tests\n');
    r.port.proof(proofOf('uuid-1', 'rec-1'));
    await flush();
    expect(await r.ledger.status('s1')).toMatchObject({
      state: 'proven',
      attempts: [{ channel: 'typed', phase: 'proven', key: 'uuid-1' }],
    });
  });

  test('two typed sends with different words are each proven by their own record, in either order', async () => {
    const r = rig();
    await send(r, 'a', ['typed'], 'first words');
    await send(r, 'b', ['typed'], 'second words');
    for (const request of r.port.requests) r.port.settle(request, { result: 'acked' });
    await flush();
    r.texts.set('rec-b', 'second words');
    r.texts.set('rec-a', 'first words');
    r.texts.set('rec-x', 'something a person typed');
    r.port.proof(proofOf('uuid-x', 'rec-x'));
    r.port.proof(proofOf('uuid-b', 'rec-b'));
    r.port.proof(proofOf('uuid-a', 'rec-a'));
    await flush();
    expect((await r.ledger.status('a'))?.attempts[0]?.key).toBe('uuid-a');
    expect((await r.ledger.status('b'))?.attempts[0]?.key).toBe('uuid-b');
  });

  test('the record may be seen before the ack: the ack then links it', async () => {
    const r = rig();
    await send(r, 's1', ['typed'], 'words');
    r.texts.set('rec-1', 'words');
    r.port.proof(proofOf('uuid-1', 'rec-1'));
    r.port.settle(last(r.port.requests[0]), { result: 'acked' });
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('proven');
  });

  test('a record that is not in the conversation yet proves nothing', async () => {
    const r = rig();
    await send(r, 's1', ['typed'], 'words');
    r.port.settle(last(r.port.requests[0]), { result: 'acked' });
    await flush();
    r.port.proof(proofOf('uuid-1', 'unknown-record'));
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
  });

  test('a channel send is never linked by words: its own key decides', async () => {
    const r = rig();
    await send(r, 's1', ['mcp-channel'], 'words');
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
    await flush();
    r.texts.set('rec-1', 'words');
    r.port.proof(proofOf('uuid-1', 'rec-1'));
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
  });
});

describe('one proof per Codex turn: a steer into a turn that already has a send', () => {
  test('the second send of a turn is unconfirmed at once, says why, and is not sent again', async () => {
    const r = rig();
    await send(r, 'first', ['app-server', 'typed']);
    await send(r, 'steer', ['app-server', 'typed']);
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'turn-9' });
    await flush();
    r.port.settle(last(r.port.requests[1]), { result: 'acked', key: 'turn-9' });
    await flush();
    expect(await r.ledger.status('steer')).toMatchObject({
      state: 'unconfirmed',
      attempts: [{ key: 'turn-9', reason: expect.stringContaining('one proof per turn') }],
    });
    expect(r.anomalies).toEqual(['steer shares a turn key with first']);
    r.port.proof(proofOf('turn-9'));
    await flush();
    expect((await r.ledger.status('first'))?.state).toBe('proven');
    expect(r.port.requests).toHaveLength(2);
  });

  test('also when the first send of the turn was already proven', async () => {
    const r = rig();
    await send(r, 'first', ['app-server']);
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'turn-9' });
    await flush();
    r.port.proof(proofOf('turn-9'));
    await flush();
    await send(r, 'steer', ['app-server']);
    r.port.settle(last(r.port.requests[1]), { result: 'acked', key: 'turn-9' });
    await flush();
    expect((await r.ledger.status('steer'))?.state).toBe('unconfirmed');
    expect((await r.ledger.status('first'))?.state).toBe('proven');
  });

  test('the keys it remembers are bounded, so a long run does not grow without end', async () => {
    const r = rig();
    for (let at = 0; at < 1_030; at += 1) {
      await send(r, `s${at}`, ['app-server']);
      r.port.settle(last(r.port.requests[at]), { result: 'acked', key: `turn-${at}` });
      await flush();
      r.port.proof(proofOf(`turn-${at}`));
      await flush();
    }
    expect((await r.ledger.status('s1029'))?.state).toBe('proven');
  });
});

describe('S-6 unknown: look for evidence, never guess', () => {
  const unknownSend = async (r: ReturnType<typeof rig>): Promise<void> => {
    await send(r, 's1');
    r.port.settle(last(r.port.requests[0]), { result: 'unknown', reason: 'timed out' });
    await flush();
  };

  test('found: it was taken, so it is acked, awaits its proof and is not sent again', async () => {
    const r = rig();
    r.evidence = { kind: 'found', key: 'send-1' };
    await unknownSend(r);
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
    r.port.proof(proofOf('send-1'));
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('proven');
    expect(r.port.requests).toHaveLength(1);
  });

  test('found with the proof in hand: proven at once', async () => {
    const r = rig();
    r.evidence = { kind: 'found', proof: proofOf('send-1') };
    await unknownSend(r);
    expect(await r.ledger.status('s1')).toMatchObject({ state: 'proven', attempts: [{ key: 'send-1' }] });
  });

  test('found without any id: acked and waits out the window like any other', async () => {
    const r = rig();
    r.evidence = { kind: 'found' };
    await unknownSend(r);
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
    await r.clock.advance(WINDOW_MS);
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('unconfirmed');
  });

  test('proven absent: refused, and the next channel gets the same send', async () => {
    const r = rig();
    r.evidence = { kind: 'absent' };
    await unknownSend(r);
    expect(r.port.requests.map(q => q.attempt.channel)).toEqual(['mcp-channel', 'typed']);
    expect((await r.ledger.status('s1'))?.attempts[0]).toMatchObject({ phase: 'refused', reason: 'proven absent' });
  });

  test('neither found nor absent: unconfirmed, never sent again', async () => {
    const r = rig();
    r.evidence = { kind: 'unknown' };
    await unknownSend(r);
    expect(await r.ledger.status('s1')).toMatchObject({
      state: 'unconfirmed',
      attempts: [{ reason: 'could not tell whether the message left' }],
    });
    expect(r.port.requests).toHaveLength(1);
  });

  test('evidence that fails is no evidence: unconfirmed', async () => {
    const r = rig();
    r.evidence = () => Promise.reject(new Error('reader down'));
    await unknownSend(r);
    expect((await r.ledger.status('s1'))?.state).toBe('unconfirmed');
  });

  test('the evidence is asked about the attempt and its words', async () => {
    const r = rig();
    const asked: unknown[] = [];
    r.evidence = query => {
      asked.push([query.sendId, query.attempt.n, query.text]);
      return Promise.resolve({ kind: 'unknown' });
    };
    await unknownSend(r);
    expect(asked).toEqual([['s1', 1, 'words of s1']]);
  });

  test('a tail that cannot take the hand-over at all: the attempt is unknown and the evidence decides', async () => {
    const r = rig();
    r.evidence = { kind: 'absent' };
    r.port.onRequest = request => {
      if (request.attempt.n === 1) throw new Error('tail restarting');
    };
    await send(r, 's1');
    await flush();
    expect(r.port.requests.map(q => q.attempt.n)).toEqual([1, 2]);
  });
});

describe('H18 a send made while the link is down is held, never handed', () => {
  test('held as prepared, then handed once when the gate opens', async () => {
    // Arrange
    const r = rig();
    r.open = false;
    // Act
    const held = await send(r, 's1');
    await r.ledger.release();
    // Assert
    expect(held.state).toBe('held');
    expect(r.port.requests).toHaveLength(0);
    expect(r.store.writes.map(w => lastAttempt(w)?.phase)).toEqual(['prepared']);
    r.open = true;
    await r.ledger.release();
    await r.ledger.release();
    expect(r.port.requests).toHaveLength(1);
    expect((await r.ledger.status('s1'))?.state).toBe('in-flight');
  });

  test('a send with no gate at all is always handed', async () => {
    const r = rig({ gate: undefined });
    await send(r, 's1');
    expect(r.port.requests).toHaveLength(1);
  });
});

describe('S-2 and S-6 after a restart', () => {
  const second = (store: ReturnType<typeof rig>['store']) => rig({}, store);
  const seed = async (setup: (r: ReturnType<typeof rig>) => Promise<void>) => {
    const first = rig();
    await setup(first);
    first.ledger.dispose();
    return first.store;
  };

  test('prepared on disk: it is handed now, once', async () => {
    const store = await seed(async r => {
      r.open = false;
      await send(r, 's1');
    });
    const r = second(store);
    await r.ledger.recover();
    expect(r.port.requests).toHaveLength(1);
  });

  test('handed on disk: bytes may have left, so it is looked for, not sent again', async () => {
    const store = await seed(r => send(r, 's1').then(() => undefined));
    const r = second(store);
    r.evidence = { kind: 'found', key: 'send-1' };
    await r.ledger.recover();
    expect(r.port.requests).toHaveLength(0);
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
  });

  test('unknown on disk: the evidence decides again; absent goes to the next channel', async () => {
    const store = await seed(async r => {
      r.evidence = () => new Promise(() => undefined); // the first run died while looking
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'unknown', reason: 'x' });
      await flush();
    });
    const r = second(store);
    r.evidence = { kind: 'absent' };
    await r.ledger.recover();
    expect(r.port.requests.map(q => q.attempt.channel)).toEqual(['typed']);
  });

  test('refused on disk with a channel left (a crash between the two writes): the next channel starts', async () => {
    const store = await seed(async r => {
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'refused', reason: 'x' });
      await flush();
    });
    const entry = store.entries.get('s1') as SendEntry;
    store.entries.set('s1', {
      ...entry,
      attempts: entry.attempts.slice(0, 1).map(a => ({ ...a, phase: 'refused' as const })),
    });
    const r = second(store);
    await r.ledger.recover();
    expect(r.port.requests.map(q => q.attempt.n)).toEqual([2]);
  });

  test('an entry with no attempt yet starts its first', async () => {
    const store = await seed(async () => undefined);
    store.entries.set('s1', { sendId: 's1', text: 'words', order: ['typed'], attempts: [] });
    const r = second(store);
    await r.ledger.recover();
    expect(r.port.requests.map(q => q.attempt.n)).toEqual([1]);
  });

  test('acked on disk with time left: it waits out the rest of the window, then is unconfirmed', async () => {
    const store = await seed(async r => {
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
      await flush();
    });
    const r = second(store);
    await r.clock.advance(WINDOW_MS - 10);
    await r.ledger.recover();
    expect((await r.ledger.status('s1'))?.state).toBe('awaiting-proof');
    await r.clock.advance(10);
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('unconfirmed');
  });

  test('acked on disk and the proof arrives after the restart: proven', async () => {
    const store = await seed(async r => {
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
      await flush();
    });
    const r = second(store);
    await r.ledger.recover();
    r.port.proof(proofOf('send-1'));
    await flush();
    expect((await r.ledger.status('s1'))?.state).toBe('proven');
  });

  test('acked on disk and the evidence has the proof: proven without waiting', async () => {
    const store = await seed(async r => {
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
      await flush();
    });
    const r = second(store);
    r.evidence = { kind: 'found', proof: proofOf('send-1') };
    await r.ledger.recover();
    expect((await r.ledger.status('s1'))?.state).toBe('proven');
  });

  test('acked on disk with its window long gone: unconfirmed, and the clock is not asked to wait', async () => {
    const store = await seed(async r => {
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
      await flush();
    });
    const r = second(store);
    await r.clock.advance(WINDOW_MS * 3);
    await r.ledger.recover();
    expect((await r.ledger.status('s1'))?.state).toBe('unconfirmed');
    expect(r.clock.pending()).toBe(0);
  });

  test('finished sends are left alone', async () => {
    const store = await seed(async r => {
      await send(r, 's1');
      r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
      await flush();
      r.port.proof(proofOf('send-1'));
      await flush();
    });
    const r = second(store);
    await r.ledger.recover();
    expect(r.port.requests).toHaveLength(0);
  });
});

describe('dispose', () => {
  test('stops listening and cancels the proof timers, leaving the send on disk', async () => {
    const r = rig();
    await send(r, 's1');
    r.port.settle(last(r.port.requests[0]), { result: 'acked', key: 'send-1' });
    await flush();
    expect(r.clock.pending()).toBe(1);
    expect(r.port.listeners()).toBe(2);
    r.ledger.dispose();
    expect(r.clock.pending()).toBe(0);
    expect(r.port.listeners()).toBe(0);
    expect(r.store.entries.get('s1')?.attempts[0]?.phase).toBe('acked');
  });
});

describe('H12 two hundred sends, faults at random points: 0 duplicates, 0 lost', () => {
  /** A small seeded generator, so a failure names the seed that makes it again. */
  const generator = (seed: number) => () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: the harness never gets a send twice, and every send ends proven, refused or unconfirmed`, async () => {
      // Arrange: a world where each channel may take a send or not, and may say so truthfully, vaguely or not at all.
      const random = generator(seed);
      const r = rig();
      const taken = new Map<string, number>();
      const tookIt = new Map<string, boolean>();
      r.evidence = query => {
        const roll = random();
        const took = taken.get(query.sendId) ?? 0;
        return Promise.resolve(roll < 0.5 ? (took > 0 ? { kind: 'found' } : { kind: 'absent' }) : { kind: 'unknown' });
      };
      r.port.onRequest = request => {
        const takes = random() < 0.5;
        tookIt.set(`${request.sendId}#${request.attempt.n}`, takes);
        if (takes) taken.set(request.sendId, (taken.get(request.sendId) ?? 0) + 1);
        const say = random();
        // A channel that did not take it may say refused or unknown; one that did may say acked or unknown. Never the lie.
        queueMicrotask(() =>
          r.port.settle(
            request,
            say < 0.2
              ? { result: 'unknown', reason: 'no answer' }
              : takes
                ? { result: 'acked', ...(random() < 0.5 ? { key: `${request.sendId}-key` } : {}) }
                : { result: 'refused', reason: 'not taken' },
          ),
        );
      };
      // Act
      const ids = Array.from({ length: 200 }, (_, at) => `s${at}`);
      for (const id of ids) {
        await send(r, id, ['mcp-channel', 'typed']);
        await flush();
        if (random() < 0.7 && taken.has(id)) r.port.proof(proofOf(`${id}-key`));
      }
      await flush();
      await r.clock.advance(WINDOW_MS * 2);
      await flush();
      // Assert
      for (const id of ids) {
        const status = await r.ledger.status(id);
        const times = taken.get(id) ?? 0;
        expect(times).toBeLessThanOrEqual(1); // 0 duplicates
        expect(['proven', 'unconfirmed', 'refused']).toContain(status?.state as string); // nothing left in the air
        if (status?.state === 'refused') expect(times).toBe(0); // refused means it never left
        if (times === 1 && status?.state !== 'proven') expect(status?.state).toBe('unconfirmed'); // doubt is unconfirmed, not lost
      }
    });
  }
});

test('instants written by the ledger are on the clock it was given', async () => {
  const r = rig();
  await send(r, 's1');
  expect(r.store.entries.get('s1')?.attempts[0]?.at).toBe(instantFromEpochMs(r.clock.nowMs()));
});

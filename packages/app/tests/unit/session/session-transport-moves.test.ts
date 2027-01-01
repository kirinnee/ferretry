import { describe, expect, test } from 'bun:test';
import type { SocketListeners } from '../../../src/client/transport.ts';
import type { CarrierSocketEvents } from '../../../src/session/session-transport.ts';
import { SessionTransport } from '../../../src/session/session-transport.ts';
import { decodeFrame, FRAME_KINDS, SESSION_PROTOCOL_ID } from '../../../src/session/wire/index.ts';
import {
  LEASE_ENDS,
  newDaemonIdentity,
  readyFrame,
  relayCrypto,
  ScriptedDaemon,
  settle,
  testDevice,
  testSessionId,
} from '../../support/relay.ts';

/**
 * The page moves to a better way (`CarrierSocketEvents.onMove`): the next session is opened FIRST, what is under way on the old
 * one ends there, and a stream that can be taken up again goes on without an end or a missed frame.
 */

const device = await testDevice('fy_dev_moves');

type Script = 'answers' | 'dead' | 'late';

/** A machine that keeps every session apart; `late` sessions are accepted when the test says. */
async function machine() {
  const identity = await newDaemonIdentity();
  const next: { script: Script } = { script: 'answers' };
  const sessions: {
    readonly events: CarrierSocketEvents;
    readonly asked: string[];
    readonly holds: Set<string>;
    closed: boolean;
    accept: () => Promise<void>;
    answer: () => Promise<void>;
    push: (text: string) => Promise<void>;
  }[] = [];
  const dial = (events: CarrierSocketEvents) => {
    const { script } = next;
    if (script === 'dead') {
      queueMicrotask(() => events.onClose(4404, 'no daemon on this route'));
      return { send() {}, sendText() {}, close() {} };
    }
    const id = testSessionId(sessions.length + 1);
    const daemon = new ScriptedDaemon(identity, id);
    const deliver = async (record: Parameters<ScriptedDaemon['record']>[0]) =>
      events.onBinary(await daemon.record(record));
    const waiting: (() => Promise<void>)[] = [];
    let release = script !== 'late';
    const mine = {
      events,
      asked: [] as string[],
      /** Paths whose answer waits for {@link answer}. */
      holds: new Set<string>(),
      closed: false,
      accept: async () => {
        release = true;
        for (const run of waiting.splice(0)) await run();
        await settle();
      },
      answer: async () => {
        for (const run of held.splice(0)) await run();
        await settle();
      },
      push: async (text: string) => {
        await deliver({ t: 'data', text });
        await settle();
      },
    };
    const held: (() => Promise<void>)[] = [];
    sessions.push(mine);
    queueMicrotask(() => events.onBinary(readyFrame(id)));
    let queue = Promise.resolve();
    let keyed = false;
    return {
      send(bytes: Uint8Array) {
        const copy = Uint8Array.from(bytes);
        queue = queue.then(async () => {
          const decoded = decodeFrame(copy);
          if (!decoded.ok) return;
          if (decoded.frame.kind === FRAME_KINDS.handshake && !keyed) {
            keyed = true;
            events.onBinary(await daemon.answer(copy));
            return;
          }
          if (decoded.frame.kind !== FRAME_KINDS.data) return;
          const record = (await daemon.receive(copy)) as Record<string, unknown>;
          const accept = async (t: 'authenticated' | 'stream-opened') => {
            const say = () => deliver({ t, protocol: SESSION_PROTOCOL_ID, accessExpiresAt: LEASE_ENDS });
            if (release) await say();
            else waiting.push(say);
          };
          if (record.t === 'auth') await accept('authenticated');
          else if (record.t === 'stream') await accept('stream-opened');
          else if (record.t === 'stream-close') mine.asked.push('left');
          else if (record.t === 'data') mine.asked.push(`data ${String(record.text)}`);
          else if (record.t === 'req') {
            const path = String(record.path);
            mine.asked.push(path);
            const say = () => deliver({ t: 'res', id: record.id as number, status: 200, headers: {}, body: '{}' });
            if (mine.holds.has(path)) held.push(say);
            else await say();
          }
        });
      },
      sendText() {},
      close() {
        mine.closed = true;
      },
    };
  };
  let reconnects = 0;
  const transport = new SessionTransport({
    crypto: relayCrypto,
    daemonId: identity.daemonId,
    device: device.claim,
    dial,
  });
  transport.onReconnect(() => {
    reconnects += 1;
  });
  const at = (index: number) => {
    const found = sessions[index];
    if (found === undefined) throw new Error(`no session ${String(index)}`);
    return found;
  };
  const move = async (index: number) => {
    at(index).events.onMove?.();
    await settle();
  };
  const ask = async (path: string, method = 'GET', body?: string) =>
    (await transport.request({ method, path, ...(body === undefined ? {} : { body }) })).status;
  const stream = (moves: boolean) => {
    const seen: string[] = [];
    const listeners: SocketListeners = {
      ...(moves ? { moves: true as const } : {}),
      onOpen: () => {
        seen.push('open');
        socket.send(`from ${String(seen.length)}`);
      },
      onFrame: frame => seen.push(String(frame)),
      onClose: (_reason, code) => seen.push(`closed ${code ?? ''}`.trim()),
    };
    const socket = transport.socket('/v1/sync', listeners);
    return { seen, close: () => socket.close() };
  };
  return { transport, next, sessions, at, move, ask, stream, reconnects: () => reconnects };
}

describe('the requests of a page that moves', () => {
  test('go on over the old session until the next one is there, and nothing calls it a reconnect', async () => {
    const m = await machine();
    expect(await m.ask('/a')).toBe(200);
    m.next.script = 'late';
    await m.move(0);
    expect(await m.ask('/b')).toBe(200);
    expect([m.at(0).closed, m.at(0).asked]).toEqual([false, ['/a', '/b']]);

    await m.at(1).accept();
    expect(await m.ask('/c')).toBe(200);
    expect(m.at(1).asked).toEqual(['/c']);
    expect(m.at(0).closed).toBe(true);
    expect(m.sessions).toHaveLength(2);
    expect(m.reconnects()).toBe(0);
    m.transport.close();
  });

  test('one under way is answered where it was sent, once, before the old session ends', async () => {
    const m = await machine();
    await m.ask('/a');
    m.at(0).holds.add('/send');
    const sending = m.ask('/send', 'POST', '{}');
    await settle();
    await m.move(0);
    expect(await m.ask('/b')).toBe(200);
    expect(m.at(0).closed).toBe(false);

    await m.at(0).answer();
    expect(await sending).toBe(200);
    await settle();
    expect(m.at(0).closed).toBe(true);
    expect([m.at(0).asked, m.at(1).asked]).toEqual([['/a', '/send'], ['/b']]);
    m.transport.close();
  });

  test('a next session that does not open changes nothing', async () => {
    const m = await machine();
    await m.ask('/a');
    m.next.script = 'dead';
    await m.move(0);
    expect(await m.ask('/b')).toBe(200);
    expect([m.at(0).asked, m.at(0).closed]).toEqual([['/a', '/b'], false]);
    m.transport.close();
  });

  test('a large body’s session is let go, and the next large body opens its own on the new way', async () => {
    const m = await machine();
    const large = 'x'.repeat(512 * 1024);
    expect(await m.ask('/upload', 'POST', large)).toBe(200);
    const before = m.sessions.length;
    await m.move(0);
    expect(m.sessions).toHaveLength(before);
    expect(m.at(0).closed).toBe(true);
    expect(await m.ask('/upload', 'POST', large)).toBe(200);
    expect(m.sessions).toHaveLength(before + 1);
    m.transport.close();
  });

  test('a page left while its next session is opening keeps neither', async () => {
    const m = await machine();
    await m.ask('/a');
    m.next.script = 'late';
    await m.move(0);
    m.transport.close();
    await m.at(1).accept();
    expect([m.at(0).closed, m.at(1).closed]).toEqual([true, true]);
  });
});

describe('a stream of a page that moves', () => {
  test('that can be taken up again: opened twice, never ended, and no frame of either session is lost', async () => {
    const m = await machine();
    const s = m.stream(true);
    await settle();
    m.next.script = 'late';
    await m.move(0);
    await m.at(0).push('still here');
    // The machine speaks the moment it accepts, before the page has heard that it did.
    await m.at(1).accept();
    await m.at(1).push('from the new one');
    expect(s.seen).toEqual(['open', 'still here', 'open', 'from the new one']);
    expect(m.at(1).asked).toEqual(['data from 3']);
    expect(m.at(0).asked).toEqual(['data from 1', 'left']);
    // The end that counts is the new one's.
    m.at(1).events.onClose(1006, 'the carrier dropped');
    await settle();
    expect(s.seen.at(-1)).toBe('closed 1006');
    m.transport.close();
  });

  /**
   * A list that is caught up gets its missed rows as one change, and the daemon remembers for each socket how far it told them
   * (`#told`, `packages/core/kernel/host/sync/lib/socket.ts`). The new session's socket knows nothing of the old one's: a change
   * heard from the old one after the page asked on the new one would put its rows there twice.
   */
  test('hears nothing more from the old session once it has asked on the next one', async () => {
    const m = await machine();
    const s = m.stream(true);
    await settle();
    await m.move(0);
    expect(m.at(1).asked).toEqual(['data from 2']);
    await m.at(0).push('sent on the old one before it heard of the move');
    await m.at(1).push('from the new one');
    expect(s.seen).toEqual(['open', 'open', 'from the new one']);
    m.transport.close();
  });

  test('that says nothing about it stays on the old session', async () => {
    const m = await machine();
    const s = m.stream(false);
    await settle();
    await m.move(0);
    await m.at(0).push('here');
    expect([s.seen, m.sessions.length]).toEqual([['open', 'here'], 1]);
    s.close();
    m.transport.close();
  });

  test('a next one that does not open leaves the old one alone, and it can be asked again', async () => {
    const m = await machine();
    const s = m.stream(true);
    await settle();
    m.next.script = 'dead';
    await m.move(0);
    await m.at(0).push('here');
    expect(s.seen).toEqual(['open', 'here']);
    m.next.script = 'answers';
    await m.move(0);
    expect(s.seen).toEqual(['open', 'here', 'open']);
    m.transport.close();
  });

  test('left, or lost, while its next session is opening: that one is ended too', async () => {
    for (const ends of ['left', 'lost'] as const) {
      const m = await machine();
      const s = m.stream(true);
      await settle();
      m.next.script = 'late';
      await m.move(0);
      if (ends === 'left') s.close();
      else m.at(0).events.onClose(1006, 'the carrier dropped');
      await settle();
      await m.at(1).accept();
      expect(m.at(1).closed).toBe(true);
      expect(s.seen).toEqual(ends === 'left' ? ['open'] : ['open', 'closed 1006']);
      m.transport.close();
    }
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import type { CarrierSocketEvents } from '../../../src/session/session-transport.ts';
import { SESSION_CONCLUDED_CLOSE_CODE } from '../../../src/client/transport.ts';
import { SessionTransport } from '../../../src/session/session-transport.ts';
import { decodeFrame, FRAME_KINDS, RELAY_CLOSE_CODES, SESSION_PROTOCOL_ID } from '../../../src/session/wire/index.ts';
import {
  LEASE_ENDS,
  newDaemonIdentity,
  readyFrame,
  relayCrypto,
  ScriptedDaemon,
  settle as turns,
  testDevice,
  testSessionId,
} from '../../support/relay.ts';

/**
 * Pages of one machine over a relay with EIGHT places, each session a real sealed one. Two chats want ten: the second page
 * was left without its rows (`/v1/sync`) and stood still in silence.
 */

const device = await testDevice('fy_dev_places');
const open: SessionTransport[] = [];
/** Whether a relay of this test still has a session on its way: real sealing takes longer on a busy computer. */
const opening: (() => boolean)[] = [];
const settle = async (times?: number): Promise<void> => {
  await turns(times);
  for (let more = 0; more < 100 && opening.some(on => on()); more += 1) await turns();
};
afterEach(() => {
  opening.length = 0;
  for (const transport of open.splice(0)) transport.close();
});

async function relay(limit: number, first = 'session limit reached') {
  const identity = await newDaemonIdentity();
  /** Who holds a place, as `<page>:<path>`. */
  const held = new Map<number, string>();
  opening.push(() => [...held.values()].some(entry => entry.endsWith(':opening')));
  const refused: string[] = [];
  /** Streams the machine itself refuses, each with its status: it is locked, or knows no such stream. */
  const denied = new Map<string, number>();
  let dialled = 0;
  let says = first;
  /** What happens while a page waits for its second dial. */
  let meanwhile = async (_ms: number): Promise<void> => {};
  const page = (name: string) => {
    const dial = (events: CarrierSocketEvents) => {
      dialled += 1;
      const id = dialled;
      const nothing = { send() {}, sendText() {}, close() {} };
      if (held.size >= limit) {
        refused.push(name);
        queueMicrotask(() => events.onClose(RELAY_CLOSE_CODES.rendezvousBusy, says));
        return nothing;
      }
      held.set(id, `${name}:opening`);
      const daemon = new ScriptedDaemon(identity, testSessionId(id));
      let queue = Promise.resolve();
      const deliver = (bytes: Uint8Array): void => {
        if (held.has(id)) events.onBinary(bytes);
      };
      queueMicrotask(() => deliver(readyFrame(testSessionId(id))));
      return {
        send(bytes: Uint8Array) {
          const copy = Uint8Array.from(bytes);
          queue = queue.then(async () => {
            const decoded = decodeFrame(copy);
            if (!decoded.ok || !held.has(id)) return;
            if (decoded.frame.kind === FRAME_KINDS.handshake) return deliver(await daemon.answer(copy));
            if (decoded.frame.kind !== FRAME_KINDS.data) return;
            const record = (await daemon.receive(copy)) as Record<string, unknown>;
            const status = record.t === 'stream' ? denied.get(String(record.path)) : undefined;
            // The machine says no and ends the session itself, which frees the place.
            if (status !== undefined) {
              deliver(await daemon.record({ t: 'stream-refused', protocol: SESSION_PROTOCOL_ID, status, body: '{}' }));
              held.delete(id);
              events.onClose(SESSION_CONCLUDED_CLOSE_CODE, 'the session is over');
              return;
            }
            if (record.t === 'auth' || record.t === 'stream') {
              held.set(id, `${name}:${record.t === 'auth' ? 'requests' : String(record.path)}`);
              deliver(
                await daemon.record({
                  t: record.t === 'auth' ? 'authenticated' : 'stream-opened',
                  protocol: SESSION_PROTOCOL_ID,
                  accessExpiresAt: LEASE_ENDS,
                }),
              );
            }
            // A stream left politely: the daemon ends the session, and only then is its place free.
            if (record.t === 'stream-close') {
              held.delete(id);
              events.onClose(1000, 'the stream was closed');
            }
            if (record.t === 'req')
              deliver(await daemon.record({ t: 'res', id: record.id, status: 200, headers: {}, body: '"ok"' }));
          });
        },
        sendText() {},
        close: () => void held.delete(id),
      };
    };
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: identity.daemonId,
      device: device.claim,
      dial,
      wait: ms => meanwhile(ms),
    });
    open.push(transport);
    const closes: string[] = [];
    const stream = (path: string, extra?: 'wait' | 'ask') =>
      transport.socket(path, {
        ...(extra === undefined ? {} : { extra }),
        onFrame: () => {},
        onClose: (_reason, code) => closes.push(`${path} ${code}`),
      });
    return {
      transport,
      closes,
      stream,
      read: () => transport.request({ method: 'GET', path: '/v1/health' }),
      press: () => transport.request({ method: 'POST', path: '/v1/messages', body: {} }),
    };
  };
  return {
    page,
    refused,
    denied,
    say(reason: string): void {
      says = reason;
    },
    whileItWaits(run: (ms: number) => Promise<void>): void {
      meanwhile = run;
    },
    dialled: () => dialled,
    holds: (name: string) =>
      [...held.values()]
        .filter(entry => entry.startsWith(`${name}:`))
        .map(entry => entry.slice(name.length + 1))
        .sort(),
  };
}

const NEEDED = ['/v1/bus', '/v1/sync', 'requests'];

/** What a chat page asks for, the extras FIRST: the order nobody chose is the one that left a page without its rows. */
const chat = (page: Awaited<ReturnType<typeof relay>>['page'] extends (name: string) => infer P ? P : never) => {
  void page.read().catch(() => {});
  page.transport.events(
    () => {},
    () => {},
  );
  page.stream('/v1/events', 'wait');
  page.stream('/v1/drafts', 'ask');
  page.stream('/v1/sync');
};

describe('pages of one machine over a relay with eight places', () => {
  test('the page that comes first takes five places, and the second gets what it needs', async () => {
    const { page, holds, refused } = await relay(8);
    const one = page('one');
    chat(one);
    await settle();
    // The message box is told at once that it is not its turn; its owner asks again.
    expect(one.closes).toEqual(['/v1/drafts 4429']);
    one.stream('/v1/drafts', 'ask');
    await settle();
    expect(holds('one')).toEqual(['/v1/bus', '/v1/drafts', '/v1/events', '/v1/sync', 'requests']);
    chat(page('two'));
    await settle();
    expect(holds('two')).toEqual(NEEDED);
    expect(holds('one')).toHaveLength(5);
    // The extra of the second page asked once and stays away.
    expect(refused).toEqual(['two']);
  });

  test.each([
    ['a locked machine refuses its news and its rows until the unlock', ['/v1/bus', '/v1/sync'], 401],
    ['a device without sync is refused its rows', ['/v1/sync'], 404],
  ])('%s: the extras open all the same, and all five are there when it lets them in', async (_what, paths, status) => {
    const { page, holds, denied } = await relay(8);
    for (const path of paths) denied.set(path, status);
    const one = page('one');
    chat(one);
    await settle();
    one.stream('/v1/drafts', 'ask');
    await settle();
    const answered = ['/v1/bus', '/v1/drafts', '/v1/events', '/v1/sync', 'requests'];
    expect(holds('one')).toEqual(answered.filter(path => !paths.includes(path)));
    expect(one.transport.crowded()).toBe(false);
    denied.clear();
    for (const path of paths) one.stream(path);
    await settle();
    expect(holds('one')).toEqual(answered);
  });

  test('a reload of the second page beside a full first one gets the same three again', async () => {
    const { page, holds } = await relay(8);
    const one = page('one');
    chat(one);
    await settle();
    one.stream('/v1/drafts', 'ask');
    await settle();
    for (const load of ['first', 'reload']) {
      const two = page(load);
      chat(two);
      await settle();
      expect(holds('one')).toHaveLength(5);
      expect(holds(load)).toEqual(NEEDED);
      two.transport.close();
      await settle();
      expect(holds(load)).toEqual([]);
    }
  });

  test('a page that finds no place for its rows gives its own extra up for them, and the extra ends as a drop', async () => {
    const { page, holds } = await relay(4);
    const one = page('one');
    void one.read();
    one.transport.events(
      () => {},
      () => {},
    );
    const rows = one.stream('/v1/sync');
    await settle();
    rows.close();
    await settle();
    one.stream('/v1/events', 'wait');
    one.stream('/v1/drafts', 'ask');
    await settle();
    expect(holds('one')).toEqual(['/v1/bus', '/v1/drafts', '/v1/events', 'requests']);
    one.stream('/v1/sync');
    await settle(80);
    expect(holds('one')).toEqual(['/v1/bus', '/v1/drafts', '/v1/sync', 'requests']);
    expect(one.closes).toEqual(['/v1/events 4429']);
  });

  test('requests take the place of an extra too', async () => {
    const { page, holds } = await relay(3);
    const one = page('one');
    one.stream('/v1/bus');
    one.stream('/v1/sync');
    one.stream('/v1/events', 'wait');
    await settle();
    expect(holds('one')).toEqual(['/v1/bus', '/v1/events', '/v1/sync']);
    expect((await one.read()).body).toBe('ok');
    expect(holds('one')).toEqual(NEEDED);
  });

  test('without any place a read fails at once for a while, with no dial, and a press still asks', async () => {
    const { page, dialled } = await relay(0);
    const one = page('one');
    await expect(one.read()).rejects.toMatchObject({ code: RELAY_CLOSE_CODES.rendezvousBusy });
    const before = dialled();
    await expect(one.read()).rejects.toMatchObject({ code: RELAY_CLOSE_CODES.rendezvousBusy });
    expect(dialled()).toBe(before);
    await expect(one.press()).rejects.toMatchObject({ code: RELAY_CLOSE_CODES.rendezvousBusy });
    expect(dialled()).toBe(before + 1);
  });

  test('a third page says that it is crowded at its first refusal, and no longer when a page closes', async () => {
    const { page, holds } = await relay(8);
    const phone = page('chat');
    chat(phone);
    const home = page('home');
    void home.read();
    home.transport.events(
      () => {},
      () => {},
    );
    home.stream('/v1/sync');
    await settle();
    phone.stream('/v1/drafts', 'ask');
    await settle();
    expect(holds('chat').length + holds('home').length).toBe(8);
    const computer = page('computer');
    const told: boolean[] = [];
    computer.transport.onCrowded(() => told.push(computer.transport.crowded()));
    await expect(computer.press()).rejects.toMatchObject({ code: RELAY_CLOSE_CODES.rendezvousBusy });
    expect(told).toEqual([true]);
    expect(computer.transport.missing()).toBe('requests');
    computer.stream('/v1/sync');
    await settle();
    expect(computer.transport.missing()).toBe('rows');
    home.transport.close();
    computer.stream('/v1/sync');
    await settle();
    expect((await computer.press()).body).toBe('ok');
    await settle();
    expect(told).toEqual([true, true, true, false]);
  });

  test('a page that reloads while its old self still holds its places is in at the second dial, without a word', async () => {
    const { page, whileItWaits, refused } = await relay(3);
    const before = page('before');
    chat(before);
    await settle();
    const after = page('after');
    let told = 0;
    after.transport.onCrowded(() => (told += 1));
    const waits: number[] = [];
    whileItWaits(async ms => {
      waits.push(ms);
      before.transport.close();
      await turns();
    });
    expect((await after.read()).body).toBe('ok');
    expect(waits).toEqual([500]);
    expect(refused.filter(name => name === 'after')).toHaveLength(1);
    expect(told).toBe(0);
  });

  test('a page known to have no place dials once for a press, and one closed while it waits not at all', async () => {
    const { page, dialled, whileItWaits } = await relay(3);
    chat(page('full'));
    await settle();
    const two = page('two');
    await two.press().catch(() => {});
    expect(two.transport.crowded()).toBe(true);
    const known = dialled();
    await two.press().catch(() => {});
    expect(dialled()).toBe(known + 1);
    const three = page('three');
    whileItWaits(async () => three.transport.close());
    await three.press().catch(() => {});
    await settle();
    expect(dialled()).toBe(known + 2);
  });

  test('"too many pages" stands while the relay only counts dials, and goes when a page closes', async () => {
    const { page, holds, say } = await relay(3);
    const phone = page('phone');
    chat(phone);
    await settle();
    expect(holds('phone')).toEqual(NEEDED);
    const computer = page('computer');
    chat(computer);
    await settle();
    expect(computer.transport.crowded()).toBe(true);
    say('too many connections');
    computer.stream('/v1/sync');
    await computer.press().catch(() => {});
    await settle();
    expect(computer.transport.crowded()).toBe(true);
    phone.transport.close();
    await settle();
    computer.stream('/v1/sync');
    await computer.press();
    await settle();
    // The news left the first free place to the rows, and comes when it asks next.
    computer.stream('/v1/bus');
    await settle();
    expect(computer.transport.crowded()).toBe(false);
  });

  test('one place comes free for a page with neither rows nor news: the rows take it, whoever asks first', async () => {
    const { page, holds, dialled } = await relay(8);
    const phone = page('phone');
    chat(phone);
    await settle();
    phone.stream('/v1/drafts', 'ask');
    const home = page('home');
    void home.read();
    home.stream('/v1/bus');
    await settle();
    const computer = page('computer');
    void computer.read();
    await settle();
    expect(holds('phone').length + holds('home').length + holds('computer').length).toBe(8);
    const news = () =>
      computer.transport.events(
        () => {},
        () => computer.closes.push('the news'),
      );
    news();
    computer.stream('/v1/sync');
    await settle();
    expect(computer.closes.sort()).toEqual(['/v1/sync 4429', 'the news']);
    expect(computer.transport.missing()).toBe('rows');
    const before = dialled();
    home.transport.close();
    phone.stream('/v1/drafts');
    await settle();
    expect(holds('phone').length + holds('computer').length).toBe(7);
    // The news' own clock runs out first. It steps back, with no dial, and hears it as any refusal.
    computer.closes.length = 0;
    news();
    await settle();
    expect(computer.closes).toEqual(['the news']);
    expect(dialled()).toBe(before + 1);
    computer.stream('/v1/sync');
    await settle();
    expect(holds('computer')).toEqual(['/v1/sync', 'requests']);
    expect(computer.transport.crowded()).toBe(true);
    expect(computer.transport.missing()).toBe('news');
    // The next free place is the news'.
    phone.transport.close();
    news();
    await settle();
    expect(holds('computer')).toEqual(NEEDED);
    expect(computer.transport.missing()).toBeUndefined();
  });

  test('a page that asks for no rows takes a place for its news, and keeps it when it asks for them later', async () => {
    const { page, holds } = await relay(2);
    const home = page('home');
    void home.read();
    home.stream('/v1/bus');
    await settle();
    expect(holds('home')).toEqual(['/v1/bus', 'requests']);
    home.stream('/v1/sync');
    await settle();
    expect(home.transport.missing()).toBe('rows');
    expect(holds('home')).toEqual(['/v1/bus', 'requests']);
  });

  test('news that steps back and is closed at once says nothing', async () => {
    const { page, dialled } = await relay(0);
    const one = page('one');
    one.stream('/v1/sync');
    await settle();
    const before = dialled();
    one.closes.length = 0;
    one.stream('/v1/bus').close();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(one.closes).toEqual([]);
    expect(dialled()).toBe(before);
  });

  test('a relay that counted too many dials is not a page too many, and takes no extra away', async () => {
    const { page, holds } = await relay(4, 'too many connections');
    const one = page('one');
    void one.read();
    one.stream('/v1/bus');
    const rows = one.stream('/v1/sync');
    await settle();
    rows.close();
    await settle();
    one.stream('/v1/events', 'wait');
    one.stream('/v1/drafts', 'ask');
    await settle();
    one.stream('/v1/sync');
    await settle();
    expect(one.closes).toEqual(['/v1/sync 4429']);
    expect(one.transport.crowded()).toBe(false);
    expect(holds('one')).toEqual(['/v1/bus', '/v1/drafts', '/v1/events', 'requests']);
  });

  test('an extra closed while it waits is never dialled', async () => {
    const { page, dialled } = await relay(8);
    const one = page('one');
    void one.read();
    one.stream('/v1/events', 'wait').close();
    await settle();
    expect(dialled()).toBe(1);
  });
});

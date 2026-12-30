import { describe, expect, test } from 'bun:test';
import { aboutItemText } from '@ferretry/core-asks/contract/v2';
import { DaemonCallError } from '@ferretry/app';
import {
  MemoryOutboxBackend,
  type OutboxBackend,
  type OutboxEntry,
  type OutboxFile,
  type OutboxSender,
  SendOutbox,
  WAITING_REASON,
} from '../../../../app/composer/send-outbox.ts';
import { NO_ANSWER_REASON, SendNoAnswerError } from '../../../../app/composer/send-no-answer.ts';

/** What the session client throws for a request that never left this browser (its `RelayRequestNotSentError`). */
const notSent = (message: string): Error => Object.assign(new Error(message), { name: 'RelayRequestNotSentError' });

interface Call {
  readonly ferretId: string;
  readonly message: string;
  readonly attachmentIds?: string[];
  readonly now?: boolean;
  readonly requestId: string;
}

/** A machine that can be switched off, and a record of what reached it. */
const machine = (options: { up?: boolean; failWith?: () => unknown; uploadFailWith?: () => unknown } = {}) => {
  const state = { up: options.up ?? true, failWith: options.failWith, uploadFailWith: options.uploadFailWith };
  const received: Call[] = [];
  const uploaded: string[] = [];
  const seen = new Set<string>();
  const sender: OutboxSender = {
    send: async (ferretId, input, requestId) => {
      if (!state.up) throw notSent('no carrier');
      if (state.failWith !== undefined) throw state.failWith();
      // The daemon answers a repeat of a request id from its first record: it is not typed twice.
      if (!seen.has(requestId)) {
        seen.add(requestId);
        received.push({ ferretId, ...input, requestId });
      }
      return { disposition: 'queued' };
    },
    upload: async (_sessionId, file) => {
      if (!state.up) throw notSent('no carrier');
      if (state.uploadFailWith !== undefined) throw state.uploadFailWith();
      uploaded.push(file.name);
      return `att-${file.name}`;
    },
  };
  return { state, received, uploaded, sender };
};

/** No outbox here gets a real retry timer: one whose message still waits would arm it for ever, in later files too. */
const noTimer = { setTimer: () => undefined, clearTimer: () => undefined };

const outboxOver = (
  backend: OutboxBackend,
  host: ReturnType<typeof machine>,
  extra: { reachable?: () => boolean; timers?: (() => void)[] } = {},
) => {
  let n = 0;
  let clock = Date.parse('2026-10-30T10:00:00.000Z');
  return new SendOutbox({
    backend,
    mintId: () => `m${++n}`,
    now: () => (clock += 1000),
    resolve: async () => (extra.reachable?.() === false ? null : host.sender),
    ...(extra.timers === undefined
      ? noTimer
      : { setTimer: (run: () => void) => extra.timers?.push(run), clearTimer: () => undefined }),
  });
};

const text = (name: string, body = 'hello'): OutboxFile => ({ name, type: 'text/plain', blob: new Blob([body]) });
const input = (message: string, ferretId = 's1') => ({ daemonId: 'd1', ferretId, message });

describe('SendOutbox', () => {
  test('a message sent while the machine is down is kept, then goes once on reconnect, in order', async () => {
    const host = machine({ up: false });
    const backend = new MemoryOutboxBackend();
    const outbox = outboxOver(backend, host);
    const first = await outbox.submit(input('thank you'));
    await outbox.submit(input('and one more'));
    expect(first.outcome).toEqual({ kind: 'waiting', reason: WAITING_REASON });
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['thank you', 'and one more']);
    // Only the first was tried: a message that cannot leave holds the ones behind it.
    expect(outbox.snapshot()[1]?.reason).toBeUndefined();
    expect((await backend.all()).length).toBe(2);

    host.state.up = true;
    await outbox.drainDaemon('d1');
    await outbox.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['thank you', 'and one more']);
    expect(outbox.snapshot()).toEqual([]);
    expect(await backend.all()).toEqual([]);
  });

  test('a second drain of the same session joins the first, and sessions do not hold each other', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    host.state.up = false;
    await outbox.submit(input('a', 's1'));
    await outbox.submit(input('b', 's2'));
    host.state.up = true;
    const one = outbox.drain('d1', 's1');
    expect(outbox.drain('d1', 's1')).toBe(one);
    await Promise.all([one, outbox.drain('d1', 's2')]);
    expect(host.received.map(call => `${call.ferretId}:${call.message}`).sort()).toEqual(['s1:a', 's2:b']);
  });

  test('sending under an id twice types it once: the daemon answers the repeat from its first record', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    host.state.up = false;
    const { entry } = await outbox.submit(input('once'));
    host.state.up = true;
    await host.sender.send('s1', { message: 'once' }, entry.id);
    await outbox.drainAll();
    expect(host.received).toHaveLength(1);
  });

  test('a reload with a non-empty outbox finds the messages and sends them', async () => {
    const backend = new MemoryOutboxBackend();
    const host = machine({ up: false });
    await (await Promise.resolve(outboxOver(backend, host))).submit(input('typed on the train'));

    const reloaded = outboxOver(backend, machine());
    expect(reloaded.snapshot()).toEqual([]);
    await reloaded.load();
    await reloaded.load();
    expect(reloaded.snapshot().map(entry => entry.message)).toEqual(['typed on the train']);
    const arrived = machine();
    const again = outboxOver(backend, arrived);
    await again.drainAll();
    expect(arrived.received.map(call => call.message)).toEqual(['typed on the train']);
    expect(await backend.all()).toEqual([]);
  });

  test('a backend that cannot be read is an empty outbox; one that cannot be written does not lose the entry on screen', async () => {
    const broken: OutboxBackend = {
      all: async () => {
        throw new Error('blocked');
      },
      put: async () => {
        throw new Error('quota');
      },
      delete: async () => {
        throw new Error('quota');
      },
    };
    const host = machine({ up: false });
    const outbox = outboxOver(broken, host);
    await outbox.load();
    await outbox.submit(input('kept in memory'));
    expect(outbox.snapshot()).toHaveLength(1);
    host.state.up = true;
    await outbox.drainAll();
    expect(outbox.snapshot()).toEqual([]);
    expect((await outbox.cancel('nope')).valueOf()).toBe('elsewhere');
  });

  test('edit and cancel work on a message still on this device, and say so when it has left', async () => {
    const host = machine({ up: false });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const a = await outbox.submit(input('thnak you'));
    const b = await outbox.submit(input('drop me'));
    expect(await outbox.edit(a.entry.id, 'thank you')).toBe('edited');
    expect(outbox.snapshot()[0]).toMatchObject({ message: 'thank you' });
    expect(outbox.snapshot()[0]?.reason).toBeUndefined();
    expect(await outbox.cancel(b.entry.id)).toBe('cancelled');
    expect(outbox.has(b.entry.id)).toBe(false);

    host.state.up = true;
    await outbox.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['thank you']);
    expect(await outbox.edit(a.entry.id, 'late')).toBe('elsewhere');
    expect(await outbox.cancel(a.entry.id)).toBe('elsewhere');
  });

  test('an edit waits for a send of that message that is already in flight', async () => {
    const host = machine();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const inFlight = new Promise<void>(resolve => {
      started = resolve;
    });
    const slow: OutboxSender = {
      ...host.sender,
      send: async (ferretId, body, requestId) => {
        started();
        await gate;
        return await host.sender.send(ferretId, body, requestId);
      },
    };
    const outbox = new SendOutbox({
      ...noTimer,
      backend: new MemoryOutboxBackend(),
      mintId: () => 'm1',
      resolve: async () => slow,
    });
    const submitted = outbox.submit(input('hello'));
    await inFlight;
    const edited = outbox.edit('m1', 'changed');
    release();
    await submitted;
    expect(await edited).toBe('elsewhere');
    expect(host.received[0]?.message).toBe('hello');
  });

  test('the explicit now flag and uploaded attachment ids ride along', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    await outbox.submit({ ...input('stop'), attachmentIds: ['a1'], now: true });
    expect(host.received[0]).toMatchObject({ message: 'stop', attachmentIds: ['a1'], now: true });
  });

  test('the composer’s own sender carries the first attempt; later drains use the machine’s', async () => {
    const host = machine({ up: false });
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { reachable: () => false });
    const via: string[] = [];
    const first = await outbox.submit(input('with a prefix'), {
      send: async (_s, body, requestId) => {
        via.push(`${requestId}:${body.message}`);
        return 'composer';
      },
    });
    // No route to the machine, but the composer's client can still try this one entry.
    expect(first.outcome).toEqual({ kind: 'sent', result: 'composer' });
    expect(via).toEqual(['m1:with a prefix']);
    expect(outbox.snapshot()).toEqual([]);
  });

  test('a machine that answers "no" refuses the message: it stays for the person, and the next one goes by itself', async () => {
    const host = machine({ failWith: () => new DaemonCallError(422, `http_${422}`, 'the message is too long') });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const first = await outbox.submit(input('too long'));
    expect(first.outcome).toMatchObject({ kind: 'refused' });
    expect(outbox.snapshot()[0]).toMatchObject({ refused: true });
    host.state.failWith = undefined;
    expect((await outbox.submit(input('behind it'))).outcome.kind).toBe('sent');
    expect(host.received.map(call => call.message)).toEqual(['behind it']);
    // The refused one was not sent again: it waits for the person, who may take it back.
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['too long']);
    expect(await outbox.cancel(first.entry.id)).toBe('cancelled');
    expect(outbox.snapshot()).toEqual([]);
  });

  test('a message the machine was not sure of, kept by a page that is gone, does not hold the next one', async () => {
    const host = machine({ failWith: () => new DaemonCallError(409, 'send_unconfirmed', 'not sure') });
    const backend = new MemoryOutboxBackend();
    const kept = await outboxOver(backend, host).submit(input('not sure of this one'));
    // The page is loaded anew: the row it finds is a refused one, and nobody is left to take it away.
    const again = outboxOver(backend, host);
    await again.load();
    expect(again.snapshot()[0]).toMatchObject({ id: kept.entry.id, refused: true });
    host.state.failWith = undefined;
    expect((await again.submit({ ...input('the next one'), id: 'next' })).outcome.kind).toBe('sent');
    expect(host.received.map(call => call.message)).toEqual(['the next one']);
  });

  test('two messages kept by a page that is gone: the refused one stays, the one behind it goes by itself', async () => {
    const backend = new MemoryOutboxBackend();
    const host = machine({ up: false });
    const before = outboxOver(backend, host);
    await before.submit(input('first'));
    await before.submit({ ...input('second'), id: 'second' });
    for (const row of await backend.all()) if (row.message === 'first') await backend.put({ ...row, refused: true });
    host.state.up = true;
    const after = outboxOver(backend, host);
    await after.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['second']);
    expect(after.snapshot().map(entry => entry.message)).toEqual(['first']);
  });

  test('what was tapped while a message was on its way to a refusal leaves at once, and only once', async () => {
    let refuse: ((error: unknown) => void) | undefined;
    const got: string[] = [];
    const host = machine();
    host.sender.send = async (_ferretId, { message }) => {
      if (message === 'refused') return await new Promise((_resolve, reject) => (refuse = reject));
      got.push(message);
      return { disposition: 'queued' };
    };
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const first = outbox.submit(input('refused'));
    const second = outbox.submit({ ...input('behind it'), id: 'behind' });
    while (refuse === undefined) await Promise.resolve();
    refuse(new DaemonCallError(409, 'send_unconfirmed', 'not sure'));
    // The sender of the refused one hears it without waiting for the other.
    expect((await first).outcome.kind).toBe('refused');
    await second;
    await outbox.drainAll();
    expect(got).toEqual(['behind it']);
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['refused']);
  });

  describe('words an older page left standing behind a refused message', () => {
    const NOW = Date.parse('2026-10-30T10:00:00.000Z');
    const MINUTE = 60_000;
    /** Rows as a build before this one stored them: nothing on them says that a refusal holds nothing. */
    const row = (id: string, minutesAgo: number, more: Partial<OutboxEntry> = {}): OutboxEntry => ({
      format: 1,
      id,
      daemonId: 'd1',
      ferretId: 's1',
      message: id,
      attachmentIds: [],
      files: [],
      now: false,
      createdAt: new Date(NOW - minutesAgo * MINUTE).toISOString(),
      seq: 1,
      ...more,
    });
    const pageOver = async (
      rows: readonly OutboxEntry[],
      options: { reachable?: () => boolean; clock?: () => number } = {},
    ) => {
      const backend = new MemoryOutboxBackend();
      for (const each of rows) await backend.put(each);
      const host = machine();
      const open = () =>
        new SendOutbox({
          backend,
          mintId: () => 'new',
          now: options.clock ?? (() => NOW),
          resolve: async () => (options.reachable?.() === false ? null : host.sender),
          ...noTimer,
        });
      return { backend, host, open, got: () => host.received.map(call => call.message) };
    };
    const refusedAt = (minutesAgo: number, more: Partial<OutboxEntry> = {}) =>
      row('refused', minutesAgo, { refused: true, reason: 'not sure', ...more });

    test('younger than ten minutes they go, older they say when they were written and stay, also after another load', async () => {
      for (const [age, goes] of [
        [3 * 24 * 60, false],
        [11, false],
        [9, true],
        [5, true],
      ] as const) {
        const { host, open, got, backend } = await pageOver([refusedAt(age + 1), row('old words', age)]);
        const page = open();
        await page.drainAll();
        expect(got()).toEqual(goes ? ['old words'] : []);
        const left = page.snapshot().find(entry => entry.id === 'old words');
        if (goes) {
          expect(left).toBeUndefined();
          continue;
        }
        expect(left).toMatchObject({ refused: true });
        expect(left?.reason).toMatch(/^written .*\d.*It stood behind a message that was not sent/u);
        await open().drainAll();
        expect(got()).toEqual([]);
        // By hand it goes, however old, once and under its own id.
        expect(await page.sendAgain('old words')).toBe(true);
        expect(host.received.map(call => call.requestId)).toEqual(['old words']);
        expect((await backend.all()).map(entry => entry.id)).toEqual(['refused']);
      }
    });

    test('an old one holds neither the younger one behind it nor another ferret, whom no old words start', async () => {
      const { open, got } = await pageOver([
        refusedAt(60),
        row('an hour old', 59),
        row('just now', 2),
        refusedAt(60, { id: 'refused elsewhere', ferretId: 'stopped' }),
        row('for the stopped one', 40, { ferretId: 'stopped' }),
        row('only waited, elsewhere', 40, { ferretId: 'other' }),
      ]);
      await open().drainAll();
      expect(got().sort()).toEqual(['just now', 'only waited, elsewhere']);
    });

    test('the age is looked at when it would leave, and a time ahead of the clock counts as old', async () => {
      let up = false;
      let now = NOW;
      const { open, got } = await pageOver([refusedAt(6), row('five minutes', 5), row('from tomorrow', -24 * 60)], {
        reachable: () => up,
        clock: () => now,
      });
      const page = open();
      await page.drainAll();
      up = true;
      now += 6 * MINUTE;
      await page.drainAll();
      expect(got()).toEqual([]);
      expect(page.snapshot().map(entry => entry.refused)).toEqual([true, true, true]);
    });

    test('it stays known as one that stood behind a refusal when the refused one is taken away first', async () => {
      const { open, got } = await pageOver([refusedAt(60), row('an hour old', 59)], { reachable: () => false });
      const before = open();
      await before.load();
      await before.cancel('refused');
      const later = open();
      await later.drainAll();
      expect(later.snapshot()).toMatchObject([{ id: 'an hour old', refused: true }]);
      expect(got()).toEqual([]);
    });

    test('a message typed on a train after this build goes hours later, though a refused one still stands in front', async () => {
      let up = false;
      let now = NOW;
      const { open, got } = await pageOver([refusedAt(60)], { reachable: () => up, clock: () => now });
      await open().submit(input('typed on a train'));
      now += 120 * MINUTE;
      up = true;
      await open().drainAll();
      expect(got()).toEqual(['typed on a train']);
    });

    test('what waited for the passkey over night waits for the person, not for the unlock', async () => {
      let now = NOW;
      let up = false;
      let locked = true;
      const { host, open, got } = await pageOver([], { reachable: () => up, clock: () => now });
      const take = host.sender.send;
      host.sender.send = async (...sent) => {
        if (locked) throw new DaemonCallError(401, 'unlock_required', 'This machine wants its unlock first.');
        return await take(...sent);
      };
      const page = open();
      await page.submit({ ...input('one'), id: 'one' });
      await page.submit({ ...input('two'), id: 'two' });
      up = true;
      await page.drainAll();
      locked = false;
      now += 8 * 60 * MINUTE;
      await page.drainDaemon('d1');
      expect(got()).toEqual([]);
      expect(await page.sendAgain('two')).toBe(true);
      expect(got()).toEqual(['two']);
    });

    test('"Send again" says no when it is refused once more, and for a message that is not here', async () => {
      const { host, open } = await pageOver([refusedAt(1)]);
      host.state.failWith = () => new DaemonCallError(422, 'http_422', 'still no');
      const page = open();
      expect(await page.sendAgain('refused')).toBe(false);
      expect(page.snapshot()).toMatchObject([{ id: 'refused', refused: true, reason: 'still no' }]);
      expect(await page.sendAgain('nobody')).toBe(false);
    });
  });

  test('two refused in a row, both seen, the others go in their order, and nothing goes twice', async () => {
    const host = machine();
    const take = host.sender.send;
    const tried: string[] = [];
    host.sender.send = async (ferretId, sent, id) => {
      tried.push(sent.message);
      if (sent.message.startsWith('no')) throw new DaemonCallError(422, 'http_422', 'no');
      return await take(ferretId, sent, id);
    };
    let up = false;
    const timers: (() => void)[] = [];
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { reachable: () => up, timers });
    for (const words of ['one', 'no two', 'no three', 'four', 'five']) await outbox.submit(input(words));
    // Away: nothing is tried, the refused ones to be are not known yet, and all wait in their order.
    expect(tried).toEqual([]);
    up = true;
    await outbox.drainAll();
    while (outbox.snapshot().some(entry => entry.refused !== true)) await Promise.resolve();
    await outbox.drainAll();
    expect(tried).toEqual(['one', 'no two', 'no three', 'four', 'five']);
    expect(host.received.map(call => call.message)).toEqual(['one', 'four', 'five']);
    expect(outbox.snapshot().map(entry => [entry.message, entry.refused])).toEqual([
      ['no two', true],
      ['no three', true],
    ]);
  });

  test('a refused one in front while the net is away: the next waits for the connection, then goes', async () => {
    const backend = new MemoryOutboxBackend();
    const host = machine({ failWith: () => new DaemonCallError(422, 'http_422', 'no') });
    let up = true;
    const outbox = outboxOver(backend, host, { reachable: () => up });
    await outbox.submit(input('refused'));
    host.state.failWith = undefined;
    up = false;
    expect((await outbox.submit(input('typed on a train'))).outcome).toEqual({
      kind: 'waiting',
      reason: WAITING_REASON,
    });
    up = true;
    await outbox.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['typed on a train']);
  });

  test('a machine that wants its passkey is asked once: what stands behind waits until it is unlocked or the person sends', async () => {
    for (const code of ['unlock_required', 'grant_step_up_required']) {
      let locked = true;
      const host = machine();
      const take = host.sender.send;
      let asked = 0;
      host.sender.send = async (...sent) => {
        if (!locked) return await take(...sent);
        asked += 1;
        throw new DaemonCallError(401, code, 'This machine wants its unlock first.');
      };
      let up = false;
      const timers: (() => void)[] = [];
      const outbox = outboxOver(new MemoryOutboxBackend(), host, { reachable: () => up, timers });
      for (const words of ['one', 'two', 'three']) await outbox.submit(input(words));
      up = true;
      await outbox.drainAll();
      // The timers of before, and the browser coming online, ask nothing.
      for (const run of timers) run();
      await outbox.drainAll();
      expect(asked).toBe(1);
      expect(outbox.snapshot().map(entry => entry.refused === true)).toEqual([true, false, false]);
      locked = false;
      await outbox.drainDaemon('d1');
      expect(host.received.map(call => call.message)).toEqual(['two', 'three']);
    }
  });

  test('files a locked machine will not take ask for the passkey once too, also when the upload wraps its answer', async () => {
    const locked = new DaemonCallError(401, 'unlock_required', 'This machine wants its unlock first.');
    for (const failure of [locked, new Error('the file could not go up', { cause: locked })]) {
      let asked = 0;
      let up = false;
      const host = machine({
        uploadFailWith: () => {
          asked += 1;
          return failure;
        },
      });
      const outbox = outboxOver(new MemoryOutboxBackend(), host, { reachable: () => up });
      for (const name of ['a.txt', 'b.txt', 'c.txt']) await outbox.submit({ ...input(name), files: [text(name)] });
      up = true;
      await outbox.drainAll();
      await outbox.drainAll();
      expect(asked).toBe(1);
      host.state.uploadFailWith = undefined;
      await outbox.drainDaemon('d1');
      expect(host.received.map(call => call.message)).toEqual(['b.txt', 'c.txt']);
    }
  });

  test('the person sending again after a refused unlock takes the waiting ones along', async () => {
    let locked = true;
    const host = machine();
    const take = host.sender.send;
    host.sender.send = async (...sent) => {
      if (locked) throw new DaemonCallError(401, 'unlock_required', 'This machine wants its unlock first.');
      return await take(...sent);
    };
    let up = false;
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { reachable: () => up });
    for (const words of ['one', 'two']) await outbox.submit(input(words));
    up = true;
    await outbox.drainAll();
    locked = false;
    await outbox.submit(input('three'));
    expect(host.received.map(call => call.message)).toEqual(['two', 'three']);
  });

  test('an edit lifts a refusal so the message is tried again', async () => {
    const host = machine({ failWith: () => new DaemonCallError(400, `http_${400}`, 'no') });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const { entry } = await outbox.submit(input('bad'));
    host.state.failWith = undefined;
    expect(await outbox.edit(entry.id, 'good')).toBe('edited');
    await outbox.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['good']);
  });

  test('a busy or down machine (5xx, 408, 429) is waiting, not a refusal', async () => {
    for (const status of [500, 503, 408, 429]) {
      const host = machine({ failWith: () => new DaemonCallError(status, `http_${status}`, 'later') });
      const outbox = outboxOver(new MemoryOutboxBackend(), host);
      expect((await outbox.submit(input('x'))).outcome).toEqual({ kind: 'waiting', reason: WAITING_REASON });
    }
    for (const words of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed']) {
      const offline = machine({ failWith: () => new TypeError(words) });
      expect((await outboxOver(new MemoryOutboxBackend(), offline).submit(input('x'))).outcome.kind).toBe('waiting');
    }
    const plain = machine({ failWith: () => 'a string' });
    expect((await outboxOver(new MemoryOutboxBackend(), plain).submit(input('x'))).outcome).toMatchObject({
      kind: 'refused',
      reason: 'the machine refused it',
    });
  });

  test('a send the computer never answered waits as "no answer yet", keeps its place, and goes again under its id', async () => {
    const host = machine();
    const timers: (() => void)[] = [];
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { timers });
    host.state.failWith = () => new SendNoAnswerError();
    const first = await outbox.submit(input('first'));
    await outbox.submit(input('second'));
    expect(first.outcome).toEqual({ kind: 'waiting', reason: NO_ANSWER_REASON });
    // Same place: nothing behind it went past it, and its words stay.
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['first', 'second']);
    expect(host.received).toEqual([]);
    host.state.failWith = undefined;
    await outbox.drain('d1', 's1');
    expect(host.received.map(call => call.message)).toEqual(['first', 'second']);
    expect(outbox.snapshot()).toEqual([]);
  });

  describe('cancel and edit of a send that got no answer', () => {
    /** A message whose request left and was never answered, and one behind it. */
    const unanswered = async (backend: OutboxBackend = new MemoryOutboxBackend()) => {
      const host = machine({ failWith: () => new SendNoAnswerError() });
      const outbox = outboxOver(backend, host, { timers: [] });
      await outbox.submit(input('old words'));
      return { host, outbox, backend, id: outbox.snapshot()[0]?.id ?? '' };
    };

    test('edit: the ferret has it already, so the words stay as they were sent and the page is told', async () => {
      const { outbox, id } = await unanswered();
      expect(await outbox.edit(id, 'new words', async () => 'has')).toBe('typed');
      expect(outbox.snapshot().map(entry => entry.message)).toEqual(['old words']);
    });

    test('edit: it still waits at the machine, so it is changed there and this device lets it go', async () => {
      const { outbox, id, backend, host } = await unanswered();
      const asked: string[] = [];
      expect(
        await outbox.edit(id, 'new words', async words => {
          asked.push(words);
          return 'changed';
        }),
      ).toBe('edited');
      expect(asked).toEqual(['new words']);
      expect(await backend.all()).toEqual([]);
      // Nothing goes again: a repeat would be answered from the machine's own record.
      host.state.failWith = undefined;
      await outbox.drainAll();
      expect(host.received).toEqual([]);
    });

    test('edit: it never came, so the new words go, once', async () => {
      const { outbox, id, host, backend } = await unanswered();
      await outbox.submit(input('behind'));
      expect(await outbox.edit(id, 'new words', async () => 'never')).toBe('edited');
      expect((await backend.all()).map(entry => entry.message).sort()).toEqual(['behind', 'new words']);
      host.state.failWith = undefined;
      await outbox.drainAll();
      // In its old place, and under an id of its own: the old request can still arrive, and must not swallow the new words.
      expect(host.received.map(call => call.message)).toEqual(['new words', 'behind']);
      expect(host.received[0]?.requestId).not.toBe(id);
    });

    test('cancel: taken back at the machine or never there, it is gone; with the ferret, it stays and the page is told', async () => {
      for (const reach of ['changed', 'never'] as const) {
        const { outbox, id, backend } = await unanswered();
        expect(await outbox.cancel(id, async () => reach)).toBe('cancelled');
        expect(await backend.all()).toEqual([]);
      }
      const { outbox, id } = await unanswered();
      expect(await outbox.cancel(id, async () => 'has')).toBe('typed');
      expect(outbox.has(id)).toBe(true);
    });

    test('a machine that cannot be asked: nothing is changed, and the message still goes by itself later', async () => {
      const { outbox, id, host } = await unanswered();
      const silent = async (): Promise<never> => {
        throw new Error('no answer');
      };
      expect(outbox.cancel(id, silent)).rejects.toThrow('no answer');
      expect(outbox.edit(id, 'new words', silent)).rejects.toThrow('no answer');
      expect(outbox.snapshot().map(entry => entry.message)).toEqual(['old words']);
      host.state.failWith = undefined;
      await outbox.drainAll();
      expect(host.received.map(call => call.message)).toEqual(['old words']);
    });

    test('while the machine is asked the message does not leave, and nothing goes past it', async () => {
      const { outbox, id, host } = await unanswered();
      await outbox.submit(input('behind'));
      host.state.failWith = undefined;
      let answer: (reach: 'never') => void = () => undefined;
      const cancelled = outbox.cancel(
        id,
        async () =>
          await new Promise<'never'>(resolve => {
            answer = resolve;
          }),
      );
      await Promise.resolve();
      await outbox.drainAll();
      expect(host.received).toEqual([]);
      answer('never');
      expect(await cancelled).toBe('cancelled');
      await outbox.drainAll();
      expect(host.received.map(call => call.message)).toEqual(['behind']);
    });

    test('a cancel pressed while the message is being made ready to leave: it does not leave until the machine has answered', async () => {
      const { host, backend } = await unanswered();
      host.state.failWith = undefined;
      // Its hold ran out: the drain reads the stored row once more before it sends, and that takes a moment.
      const [stored] = await backend.all();
      await backend.put({ ...(stored as OutboxEntry), holdUntil: 1 });
      let ready: () => void = () => undefined;
      let waiting = false;
      const slow = new SendOutbox({
        backend,
        mintId: () => 'other',
        resolve: async () => host.sender,
        ...noTimer,
      });
      await slow.load();
      const id = slow.snapshot()[0]?.id ?? '';
      const put = backend.all.bind(backend);
      backend.all = async () => {
        waiting = true;
        await new Promise<void>(resolve => {
          ready = resolve;
        });
        return await put();
      };
      const drained = slow.drainAll();
      for (let turn = 0; turn < 20 && !waiting; turn += 1) await Promise.resolve();
      let answer: (reach: 'never') => void = () => undefined;
      const cancelled = slow.cancel(id, async () => await new Promise<'never'>(resolve => (answer = resolve)));
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      ready();
      await drained;
      expect(host.received).toEqual([]);
      answer('never');
      expect(await cancelled).toBe('cancelled');
    });

    test('a message that provably never left is changed here alone, as ever', async () => {
      const host = machine({ up: false });
      const outbox = outboxOver(new MemoryOutboxBackend(), host, { timers: [] });
      const { entry } = await outbox.submit(input('on the train'));
      let asked = 0;
      const ask = async () => {
        asked += 1;
        return 'has' as const;
      };
      expect(await outbox.edit(entry.id, 'better', ask)).toBe('edited');
      expect(await outbox.cancel(entry.id, ask)).toBe('cancelled');
      expect(asked).toBe(0);
    });

    test('a later try that did not leave does not undo an earlier one that may have arrived', async () => {
      const { outbox, id, host } = await unanswered();
      host.state.up = false;
      await outbox.drainAll();
      expect(await outbox.cancel(id, async () => 'has')).toBe('typed');
    });

    test('a connection that broke in the middle may have carried it; one that proves it did not leave has not', async () => {
      for (const [delivery, answer] of [
        ['unknown', 'typed'],
        ['unsent', 'cancelled'],
      ] as const) {
        const broke = Object.assign(new DaemonCallError(0, 'carrier', 'the connection closed', undefined, true), {
          delivery,
        });
        const outbox = outboxOver(new MemoryOutboxBackend(), machine({ failWith: () => broke }), { timers: [] });
        const { entry } = await outbox.submit(input('on the way'));
        expect(await outbox.cancel(entry.id, async () => 'has')).toBe(answer);
      }
    });

    test('a page closed while the request was out: the next page asks too', async () => {
      const backend = new MemoryOutboxBackend();
      const host = machine();
      const never: OutboxSender = { ...host.sender, send: async () => await new Promise(() => undefined) };
      const closed = new SendOutbox({
        backend,
        mintId: () => 'm1',
        resolve: async () => never,
        ...noTimer,
      });
      void closed.submit(input('old words'));
      for (let turn = 0; turn < 50 && (await backend.all())[0]?.out !== true; turn += 1)
        await new Promise(resolve => setTimeout(resolve, 1));
      const next = outboxOver(backend, machine({ up: false }), { timers: [] });
      await next.load();
      expect(await next.edit('m1', 'new words', async () => 'has')).toBe('typed');
    });

    test('a refused one is put away by Drop without a question, whatever became of it', async () => {
      const host = machine({ failWith: () => new DaemonCallError(409, 'send_unconfirmed', 'not sure') });
      const outbox = outboxOver(new MemoryOutboxBackend(), host, { timers: [] });
      const { entry } = await outbox.submit(input('unsure'));
      expect(await outbox.edit(entry.id, 'new words', async () => 'has')).toBe('typed');
      expect(await outbox.cancel(entry.id, async () => 'has')).toBe('cancelled');
    });
  });

  test('a TypeError that is not a fetch failing is a bug: shown as a refusal, never retried as offline', async () => {
    const host = machine({ failWith: () => new TypeError("Cannot read properties of undefined (reading 'id')") });
    const timers: (() => void)[] = [];
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { timers });
    const { outcome } = await outbox.submit(input('x'));
    expect(outcome).toMatchObject({ kind: 'refused', reason: "Cannot read properties of undefined (reading 'id')" });
    expect(outbox.snapshot()[0]).toMatchObject({ refused: true });
    // Nothing is scheduled to try it again: it waits for the person, not for a connection.
    expect(timers).toEqual([]);
  });

  test('the Agenda items a message is about go with it on every attempt, after a reload too', async () => {
    const host = machine({ up: false });
    const backend = new MemoryOutboxBackend();
    const first = outboxOver(backend, host);
    const { entry } = await first.submit({ ...input('yes, ship it'), references: ['A3'] });
    // The words stay as typed, so an edit shows only what the person wrote.
    expect(entry).toMatchObject({ message: 'yes, ship it', references: ['A3'] });
    first.stop();
    host.state.up = true;
    const reloaded = outboxOver(backend, host);
    await reloaded.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['^A3 yes, ship it']);
  });

  test('an edit keeps the item a message is about, and a message about none is sent as typed', async () => {
    const host = machine({ up: false });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const about = await outbox.submit({ ...input('ok'), references: ['A3', 'A9'] });
    await outbox.submit({ ...input('plain'), references: [] });
    expect(await outbox.edit(about.entry.id, 'ok, do it')).toBe('edited');
    expect(outbox.snapshot()[1]).not.toHaveProperty('references');
    host.state.up = true;
    await outbox.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['^A3 ^A9 ok, do it', 'plain']);
  });

  test('a reply keeps the item as it stood at the press: whole after a reload, and an edit changes the words alone', async () => {
    const host = machine({ up: false });
    const backend = new MemoryOutboxBackend();
    const first = outboxOver(backend, host);
    const question = { question: 'May I open the gate?', choices: [{ id: 'allow', label: 'Allow' }] };
    const about = { item: { id: 'A3', title: 'Open the gate', questions: [question] }, needsPress: true };
    const { entry } = await first.submit({ ...input('why at night?'), references: ['A3'], about });
    expect(entry).toMatchObject({ message: 'why at night?', about });
    // An editor gives back the whole text as it was drawn: only the words of it are the message's.
    expect(await first.edit(entry.id, aboutItemText(about.item, 'why so late?', { needsPress: true }))).toBe('edited');
    expect(first.snapshot()[0]).toMatchObject({ message: 'why so late?', about });
    first.stop();
    host.state.up = true;
    await outboxOver(backend, host).drainAll();
    const sent = host.received[0]?.message ?? '';
    expect(sent).toBe(aboutItemText(about.item, 'why so late?', { needsPress: true }));
    expect(sent).toContain('^A3 (Open the gate)');
    expect(sent).toContain('Allow');
    expect(sent).not.toMatch(/^\^A3/u);
  });

  test('attachments upload as part of the drain, before the send, and are not uploaded twice after a failure', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    host.state.up = false;
    await outbox.submit({ ...input('see attached'), files: [text('a.txt'), text('b.txt')] });
    host.state.up = true;
    await outbox.drainAll();
    expect(host.uploaded).toEqual(['a.txt', 'b.txt']);
    expect(host.received[0]).toMatchObject({ message: 'see attached', attachmentIds: ['att-a.txt', 'att-b.txt'] });
  });

  test('a failed upload keeps the message with a plain reason and sends nothing', async () => {
    const host = machine({ uploadFailWith: () => new DaemonCallError(413, `http_${413}`, 'the file is too large') });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const { outcome } = await outbox.submit({ ...input('see attached'), files: [text('big.bin')] });
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: 'big.bin could not be uploaded: This file is too big for one request. Send it again.',
    });
    expect(outbox.snapshot()[0]).toMatchObject({
      refused: true,
      reason: 'big.bin could not be uploaded: This file is too big for one request. Send it again.',
    });
    expect(host.received).toEqual([]);
  });

  test('an upload cut off by the connection waits, and the files already up are not sent again', async () => {
    const host = machine();
    let calls = 0;
    const flaky: OutboxSender = {
      ...host.sender,
      upload: async (ferretId, file) => {
        calls += 1;
        if (calls === 2) throw notSent('dropped');
        return await host.sender.upload(ferretId, file);
      },
    };
    const outbox = new SendOutbox({
      ...noTimer,
      backend: new MemoryOutboxBackend(),
      mintId: () => 'm1',
      resolve: async () => flaky,
    });
    const { outcome } = await outbox.submit({ ...input('two files'), files: [text('a.txt'), text('b.txt')] });
    expect(outcome).toEqual({ kind: 'waiting', reason: `${WAITING_REASON} — b.txt is not uploaded yet` });
    expect(outbox.snapshot()[0]).toMatchObject({ attachmentIds: ['att-a.txt'] });
    await outbox.drainAll();
    expect(host.uploaded).toEqual(['a.txt', 'b.txt']);
    expect(host.received[0]?.attachmentIds).toEqual(['att-a.txt', 'att-b.txt']);
  });

  test('files cannot be uploaded with no route to the machine, even for the composer’s own sender', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { reachable: () => false });
    const { outcome } = await outbox.submit(
      { ...input('x'), files: [text('a.txt')] },
      { send: async () => 'composer' },
    );
    expect(outcome.kind).toBe('waiting');
  });

  test('a resolver that throws is a machine that cannot be reached', async () => {
    const outbox = new SendOutbox({
      ...noTimer,
      backend: new MemoryOutboxBackend(),
      mintId: () => 'm1',
      resolve: async () => {
        throw new Error('no client');
      },
    });
    expect((await outbox.submit(input('x'))).outcome.kind).toBe('waiting');
  });

  test('while anything waits it looks again later; a refused message alone does not', async () => {
    const timers: (() => void)[] = [];
    const host = machine({ up: false });
    const outbox = outboxOver(new MemoryOutboxBackend(), host, { timers });
    await outbox.submit(input('wait'));
    expect(timers).toHaveLength(1);
    host.state.up = true;
    timers[0]?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    await outbox.drainAll();
    expect(host.received.map(call => call.message)).toEqual(['wait']);
    outbox.stop();

    const refusing = machine({ failWith: () => new DaemonCallError(400, `http_${400}`, 'no') });
    const quiet: (() => void)[] = [];
    await outboxOver(new MemoryOutboxBackend(), refusing, { timers: quiet }).submit(input('no'));
    expect(quiet).toEqual([]);
  });

  test('entriesFor narrows to a machine and a ferret; subscribers hear every change', async () => {
    const host = machine({ up: false });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    let heard = 0;
    const stop = outbox.subscribe(() => {
      heard += 1;
    });
    await outbox.submit(input('a', 's1'));
    await outbox.submit({ daemonId: 'd2', ferretId: 's9', message: 'b' });
    expect(outbox.entriesFor('d1').map(entry => entry.message)).toEqual(['a']);
    expect(outbox.entriesFor('d2', 's9')).toHaveLength(1);
    expect(outbox.entriesFor('d2', 's1')).toEqual([]);
    expect(heard).toBeGreaterThan(1);
    stop();
    const before = heard;
    await outbox.submit(input('c'));
    expect(heard).toBe(before);
  });

  test('entries keep their order across a reload even when made in the same millisecond', async () => {
    const backend = new MemoryOutboxBackend();
    const stored: OutboxEntry[] = ['c', 'a', 'b'].map((message, index) => ({
      format: 1,
      id: message,
      daemonId: 'd1',
      ferretId: 's1',
      message,
      attachmentIds: [],
      files: [],
      now: false,
      createdAt: '2026-10-30T10:00:00.000Z',
      seq: [3, 1, 2][index] as number,
    }));
    for (const entry of stored) await backend.put(entry);
    const outbox = outboxOver(backend, machine({ up: false }));
    await outbox.load();
    expect(outbox.snapshot().map(entry => entry.message)).toEqual(['a', 'b', 'c']);
    const next = await outbox.enqueue(input('d'));
    expect(next.seq).toBe(4);
    await backend.delete('zzz');
  });
});

describe('SendOutbox — whether a message reached this device (&F331 review)', () => {
  test('says the message is stored when storage took it, and not when storage refused', async () => {
    const host = machine({ up: false });
    const stored = await outboxOver(new MemoryOutboxBackend(), host).submit(input('kept'));
    const refusing = new MemoryOutboxBackend();
    refusing.put = async () => {
      throw new Error('quota');
    };
    const unstored = await outboxOver(refusing, host).submit(input('in memory only'));
    expect([stored.stored, stored.outcome.kind]).toEqual([true, 'waiting']);
    expect([unstored.stored, unstored.outcome.kind]).toEqual([false, 'waiting']);
  });

  test('sends what a message takes out of the shared draft with it, however much later it leaves', async () => {
    const host = machine({ up: false });
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const sharedDraft = { generation: 'g', epoch: 0, base: 2, text: [-5] };
    await outbox.submit({ ...input('later'), sharedDraft });
    host.state.up = true;
    await outbox.drainAll();
    expect(host.received.at(-1)).toMatchObject({ message: 'later', sharedDraft });
  });
});

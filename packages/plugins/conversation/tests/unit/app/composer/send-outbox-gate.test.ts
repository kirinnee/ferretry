import { describe, expect, test } from 'bun:test';
import {
  MemoryOutboxBackend,
  type OutboxEntry,
  type OutboxSender,
  SendOutbox,
} from '../../../../app/composer/send-outbox.ts';

/** The send must carry the shared-draft clear it is still waiting for, whichever path starts the drain. */
const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 0));
const clearOf = (base: number) => ({ generation: 1, epoch: 1, base, text: [-1] }) as never;

const machine = () => {
  const bodies: { message: string; sharedDraft?: unknown }[] = [];
  const sender: OutboxSender = {
    send: async (_ferret, body) => {
      bodies.push(body as { message: string; sharedDraft?: unknown });
      return { disposition: 'queued' };
    },
    upload: async () => 'att',
  };
  return { bodies, sender };
};

const outboxOf = (
  sender: OutboxSender,
  backend = new MemoryOutboxBackend(),
  timers?: { set: (run: () => void, ms: number) => unknown },
) => {
  let n = 0;
  let clock = Date.parse('2026-12-05T10:00:00.000Z');
  const outbox = new SendOutbox({
    backend,
    mintId: () => `m${++n}`,
    resolve: async () => sender,
    now: () => clock,
    setTimer: timers === undefined ? () => 0 : (run, ms) => timers.set(run, ms),
    clearTimer: () => undefined,
  });
  return { outbox, advance: (ms: number) => (clock += ms) };
};

const stored = (id: string, message: string, seq: number): OutboxEntry =>
  ({
    format: 1,
    id,
    daemonId: 'd',
    ferretId: 's',
    message,
    attachmentIds: [],
    files: [],
    now: false,
    createdAt: new Date(Date.parse('2026-12-05T09:00:00.000Z') + seq).toISOString(),
    seq,
  }) as unknown as OutboxEntry;

describe('a send never leaves before its shared-draft clear is worked out', () => {
  test('a reconnect drain that starts while the clear is pending waits for it, then carries it', async () => {
    const m = machine();
    const { outbox } = outboxOf(m.sender);
    let release: (clear: never) => void = () => undefined;
    const clear = new Promise<never>(resolve => {
      release = resolve;
    });
    outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you', sharedDraft: clear });
    // The machine comes back (or the retry timer fires) before the person's last keystroke is answered.
    const reconnect = outbox.drainDaemon('d');
    await tick();
    await tick();
    expect(m.bodies).toHaveLength(0);
    release(clearOf(7));
    await reconnect;
    await tick();
    expect(m.bodies).toHaveLength(1);
    expect(m.bodies[0]?.sharedDraft).toMatchObject({ base: 7 });
  });

  test('a single send behind a preloaded entry carries its clear too', async () => {
    const bodies: { message: string; sharedDraft?: unknown }[] = [];
    const answers: (() => void)[] = [];
    const sender: OutboxSender = {
      send: (_ferret, body) =>
        new Promise(resolve => {
          bodies.push(body as { message: string; sharedDraft?: unknown });
          answers.push(() => resolve({ disposition: 'queued' }));
        }),
      upload: async () => 'att',
    };
    const backend = new MemoryOutboxBackend();
    await backend.put(stored('old', 'from last time', 1));
    const { outbox } = outboxOf(sender, backend);
    // The page reopens: the preloaded entry is on its way out when the person sends one more.
    const draining = outbox.drainAll();
    await tick();
    await tick();
    expect(bodies.map(body => body.message)).toEqual(['from last time']);
    let release: (clear: never) => void = () => undefined;
    const clear = new Promise<never>(resolve => {
      release = resolve;
    });
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you', sharedDraft: clear });
    // The older one is answered BEFORE the clear is known: the drain reaches the new entry and must hold it.
    answers[0]?.();
    await tick();
    await tick();
    expect(bodies.map(body => body.message)).toEqual(['from last time']);
    release(clearOf(9));
    await tick();
    await tick();
    answers[1]?.();
    await started.result;
    await draining;
    expect(bodies.map(body => body.message)).toEqual(['from last time', 'thank you']);
    expect(bodies[1]?.sharedDraft).toMatchObject({ base: 9 });
  });

  test('the snapshot shows the clear as soon as it arrives', async () => {
    const hung: OutboxSender = { send: () => new Promise(() => undefined), upload: async () => 'att' };
    const { outbox } = outboxOf(hung);
    let release: (clear: never) => void = () => undefined;
    const clear = new Promise<never>(resolve => {
      release = resolve;
    });
    outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you', sharedDraft: clear });
    release(clearOf(4));
    await tick();
    await tick();
    expect(outbox.snapshot().find(entry => entry.message === 'thank you')?.sharedDraft).toMatchObject({ base: 4 });
  });
});

describe('landed rows are let go on time', () => {
  test('a timer drops a landed row older than ten minutes with nothing else happening', async () => {
    const m = machine();
    const timers: { run: () => void; ms: number }[] = [];
    const { outbox, advance } = outboxOf(m.sender, new MemoryOutboxBackend(), {
      set: (run, ms) => {
        timers.push({ run, ms });
        return timers.length;
      },
    });
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await started.result;
    expect(outbox.shown()).toHaveLength(1);
    const pending = timers[timers.length - 1];
    expect(pending?.ms).toBeGreaterThanOrEqual(10 * 60_000);
    advance(10 * 60_000 + 5);
    pending?.run();
    expect(outbox.shown()).toEqual([]);
  });
});

describe('a second outbox over the same storage leaves an entry that is still preparing its clear alone', () => {
  test('a second tab (or a reload) does not send it before its clear is ready, and does once the preparer is gone', async () => {
    const backend = new MemoryOutboxBackend();
    const first = machine();
    const one = outboxOf(first.sender, backend);
    let release: (clear: never) => void = () => undefined;
    const clear = new Promise<never>(resolve => {
      release = resolve;
    });
    one.outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you', sharedDraft: clear });
    await tick();
    // Another tab opens on the same storage and drains.
    const second = machine();
    const two = outboxOf(second.sender, backend);
    await two.outbox.load();
    expect(two.outbox.snapshot().map(entry => entry.message)).toEqual(['thank you']);
    await two.outbox.drainAll();
    expect(second.bodies).toEqual([]);
    // The preparer carries on: the clear arrives and the send leaves with it, once.
    release(clearOf(3));
    await tick();
    await tick();
    expect(first.bodies.map(body => body.sharedDraft)).toEqual([expect.objectContaining({ base: 3 })]);
    // The stored copy no longer holds anything back.
    const stored = await backend.all();
    expect(stored.every(entry => entry.holdUntil === undefined)).toBe(true);
  });

  test('an entry whose preparer is gone is sent by the next outbox once the hold has passed', async () => {
    const backend = new MemoryOutboxBackend();
    const one = outboxOf(machine().sender, backend);
    one.outbox.start({
      daemonId: 'd',
      ferretId: 's',
      message: 'orphan',
      sharedDraft: new Promise<never>(() => undefined),
    });
    await tick();
    const second = machine();
    const two = outboxOf(second.sender, backend);
    await two.outbox.load();
    await two.outbox.drainAll();
    expect(second.bodies).toEqual([]);
    two.advance(3_100);
    await two.outbox.drainAll();
    expect(second.bodies.map(body => body.message)).toEqual(['orphan']);
  });
});

describe('a second outbox drains what the preparer left in storage, not the copy it loaded', () => {
  const offline: OutboxSender = {
    send: async () => {
      throw Object.assign(new Error('no carrier'), { name: 'RelayRequestNotSentError' });
    },
    upload: async () => 'att',
  };

  test('the preparer stored the clear but is offline: the second outbox sends WITH the clear', async () => {
    const backend = new MemoryOutboxBackend();
    const one = outboxOf(offline, backend);
    let release: (clear: never) => void = () => undefined;
    const clear = new Promise<never>(resolve => {
      release = resolve;
    });
    one.outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you', sharedDraft: clear });
    await tick();
    const second = machine();
    const two = outboxOf(second.sender, backend);
    await two.outbox.load();
    expect(two.outbox.snapshot()[0]?.sharedDraft).toBeUndefined();
    release(clearOf(5));
    await tick();
    await tick();
    two.advance(11_000);
    await two.outbox.drainAll();
    expect(second.bodies.map(body => body.message)).toEqual(['thank you']);
    expect(second.bodies[0]?.sharedDraft).toMatchObject({ base: 5 });
  });

  test('the preparer took the message back: the second outbox never sends its stale copy', async () => {
    const backend = new MemoryOutboxBackend();
    const one = outboxOf(offline, backend);
    const started = one.outbox.start({
      daemonId: 'd',
      ferretId: 's',
      message: 'changed my mind',
      sharedDraft: new Promise<never>(() => undefined),
    });
    await tick();
    const second = machine();
    const two = outboxOf(second.sender, backend);
    await two.outbox.load();
    expect(two.outbox.snapshot().map(entry => entry.message)).toEqual(['changed my mind']);
    await one.outbox.cancel(started.entry.id);
    two.advance(11_000);
    await two.outbox.drainAll();
    expect(second.bodies).toEqual([]);
    expect(two.outbox.snapshot()).toEqual([]);
  });
});

describe('what a page closed right after Enter left behind', () => {
  const passed = { generation: 'g', epoch: 4, texts: ['Hel', 'Hello', 'Hello you'], remove: ['photo'] };
  /** One page pressed Enter and went before its last edits were answered; the next page is `two`. */
  const reopened = async (
    draft: OutboxSender['draft'],
    more: { readonly timers?: (run: () => void, ms: number) => unknown } = {},
  ) => {
    const backend = new MemoryOutboxBackend();
    outboxOf(machine().sender, backend).outbox.start({
      daemonId: 'd',
      ferretId: 's',
      message: 'Hello you',
      sharedDraft: new Promise<never>(() => undefined),
      passed,
    });
    await tick();
    const m = machine();
    const sender: OutboxSender = { ...m.sender, ...(draft === undefined ? {} : { draft }) };
    const two = outboxOf(sender, backend, more.timers === undefined ? undefined : { set: more.timers });
    await two.outbox.load();
    return { ...two, bodies: m.bodies };
  };
  const stands = (text: string, change: object = {}) => ({ generation: 'g', epoch: 4, rev: 9, text, ...change });
  const left = async (draft: OutboxSender['draft']) => {
    const page = await reopened(draft);
    page.advance(3_100);
    await page.outbox.drainAll();
    expect(page.bodies.map(body => body.message)).toEqual(['Hello you']);
    return page.bodies[0]?.sharedDraft;
  };

  test('the piece of the sent words the draft still holds goes out with the message', async () => {
    const asked: unknown[] = [];
    const clear = await left(async (...args) => {
      asked.push(args);
      return stands('Hello');
    });
    expect(clear).toEqual({ generation: 'g', epoch: 4, base: 9, text: [-5], remove: ['photo'] } as never);
    expect(asked).toEqual([['s', undefined]]);
  });

  test('words somebody wrote since stay, here or on another device, and the message still goes', async () => {
    expect(await left(async () => stands('Hello, and one more thing'))).toBeUndefined();
    expect(await left(async () => stands('Hello', { epoch: 5 }))).toBeUndefined();
    expect(await left(async () => stands('Hello', { generation: 'after a restart' }))).toBeUndefined();
    expect(await left(async () => stands(''))).toBeUndefined();
  });

  test('a draft that cannot be read never holds the message back', async () => {
    expect(
      await left(async () => {
        throw new Error('no answer');
      }),
    ).toBeUndefined();
    expect(await left(undefined)).toBeUndefined();
  });

  test('the page that made the message never asks: its own box takes the words out', async () => {
    const asked: string[] = [];
    const m = machine();
    const { outbox } = outboxOf({
      ...m.sender,
      draft: async ferret => {
        asked.push(ferret);
        return stands('Hello');
      },
    });
    await outbox.start({
      daemonId: 'd',
      ferretId: 's',
      message: 'Hello you',
      sharedDraft: Promise.resolve(undefined),
      passed,
    }).result;
    expect(m.bodies.map(body => body.sharedDraft)).toEqual([undefined]);
    expect(asked).toEqual([]);
  });

  test('a clear that came in time is the one that goes, and nothing else is kept with it', async () => {
    const backend = new MemoryOutboxBackend();
    const { outbox } = outboxOf(
      { send: async () => await new Promise(() => undefined), upload: async () => 'x' },
      backend,
    );
    outbox.start({
      daemonId: 'd',
      ferretId: 's',
      message: 'Hello you',
      sharedDraft: Promise.resolve(clearOf(3)),
      passed,
    });
    await tick();
    await tick();
    const [row] = await backend.all();
    expect(row?.sharedDraft).toMatchObject({ base: 3 });
    expect(row?.passed).toBeUndefined();
  });

  test('the next page looks again right when the hold ends, not at a random moment after it', async () => {
    const waits: { run: () => void; ms: number }[] = [];
    const page = await reopened(undefined, { timers: (run, ms) => waits.push({ run, ms }) });
    page.advance(1_000);
    await page.outbox.drainAll();
    await tick();
    expect(page.bodies).toEqual([]);
    const last = waits.at(-1);
    expect(last?.ms).toBeGreaterThan(0);
    expect(last?.ms).toBeLessThanOrEqual(3_000);
    page.advance(last?.ms ?? 0);
    last?.run();
    await tick();
    await tick();
    expect(page.bodies.map(body => body.message)).toEqual(['Hello you']);
  });
});

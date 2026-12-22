import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { ChildHandle, Clock, FencedPath, FerretId } from '@ferretry/kernel/contract';
import { type Duration, instantFromEpochMs } from '@ferretry/std';
import {
  CodexAppServerLink,
  type CodexLinkLogEntry,
  type CodexLinkOptions,
} from '../../daemon/adapters/app-server-link.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { emptyView, reduceAll, threadView } from '../../daemon/lib/app-server/view.ts';
import { FakeAppServer, fakeProxy, type FakeProxyOptions } from '../support/fake-app-server.ts';

/**
 * The link against a fake `codex app-server` on a real unix socket, through a stand-in for the `proxy` child that is a
 * real byte pipe to it. Time is a manual clock: every deadline and every backoff is advanced by hand.
 */

const FERRET_THREAD = '01a28372-b5d6-70a2-9f4e-ba55f52e0ea0';
const SIDE_THREAD = '01a28372-0000-70a2-9f4e-ba55f52e0eaf';

class ManualClock implements Clock {
  #now = 1_800_000_000_000;
  #timers: { at: number; fn: () => void; live: boolean }[] = [];
  now = () => instantFromEpochMs(this.#now);
  nowMs = () => this.#now;
  after = (delay: Duration, fn: () => void) => {
    const timer = { at: this.#now + delay, fn, live: true };
    this.#timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  every = (): (() => void) => () => undefined;
  sleep = (delay: Duration): Promise<void> => new Promise(resolve => this.after(delay, resolve));
  /** Move time forward, running each due timer in order, letting I/O settle between them. */
  async advance(ms: number): Promise<void> {
    const target = this.#now + ms;
    for (;;) {
      const due = this.#timers.filter(timer => timer.live && timer.at <= target).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.live = false;
      this.#now = Math.max(this.#now, due.at);
      due.fn();
      await settle();
    }
    this.#now = target;
    await settle();
  }
  get pending(): number {
    return this.#timers.filter(timer => timer.live).length;
  }
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 2));

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1500; i += 1) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const counter = (): ((bytes: number) => Uint8Array) => {
  let n = 0;
  return bytes =>
    Uint8Array.from({ length: bytes }, () => {
      n += 7;
      return n % 256;
    });
};

interface World {
  readonly server: FakeAppServer;
  readonly clock: ManualClock;
  readonly proxy: ReturnType<typeof fakeProxy>;
  readonly link: CodexAppServerLink;
  readonly log: CodexLinkLogEntry[];
  /** Every event the link has put on its stream since the world began. */
  readonly seen: CodexEvent[];
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world(
  options: { link?: Partial<CodexLinkOptions>; proxy?: FakeProxyOptions; threads?: boolean; start?: boolean } = {},
): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'fyl-'));
  const server = await FakeAppServer.start(join(dir, 'app.sock'));
  if (options.threads !== false) {
    server.addThread(SIDE_THREAD, { side: true });
    server.addThread(FERRET_THREAD);
  }
  const clock = new ManualClock();
  const proxy = fakeProxy(server, options.proxy);
  const log: CodexLinkLogEntry[] = [];
  const link = new CodexAppServerLink({
    spawn: proxy.port,
    clock,
    binary: '/opt/codex/bin/codex',
    socketPath: server.path,
    threadId: FERRET_THREAD,
    clientName: 'ferretry',
    clientVersion: '5.0.0',
    log: entry => log.push(entry),
    random: counter(),
    backoff: { baseMs: 100, capMs: 300 },
    ...options.link,
  });
  const seen: CodexEvent[] = [];
  const events = link.events();
  void (async () => {
    for await (const event of events) seen.push(event);
  })();
  cleanups.push(async () => {
    await link.stop();
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  if (options.start !== false) link.start();
  return { server, clock, proxy, link, log, seen };
}

const ready = async (w: World): Promise<void> => until(() => w.link.state === 'ready', 'the link to be ready');

describe('the app-server link: connecting', () => {
  it('should spawn the proxy on the named socket, initialize with experimentalApi, then resume the named thread', async () => {
    // Arrange / Act
    const w = await world({
      link: { cwd: '/work' as FencedPath, env: { CODEX_HOME: '/h' }, forFerret: 'f1' as FerretId },
    });
    await ready(w);

    // Assert
    should(w.proxy.proxies).have.length(1);
    const proxy = w.proxy.proxies[0];
    if (proxy === undefined) throw new Error('no proxy was started');
    should(proxy.program).equal('/opt/codex/bin/codex');
    should(proxy.args).deepEqual(['app-server', 'proxy', '--sock', w.server.path]);
    should(proxy.options).deepEqual({ cwd: '/work', env: { CODEX_HOME: '/h' }, forFerret: 'f1' });
    should(w.server.methods()).deepEqual(['initialize', 'initialized', 'thread/resume']);
    should(w.server.handshakes[0]).deepEqual({
      clientInfo: { name: 'ferretry', title: 'ferretry', version: '5.0.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    should(w.server.resumed).deepEqual([FERRET_THREAD]);
    should(w.seen).deepEqual([{ type: 'thread-snapshot', threadId: FERRET_THREAD, status: 'idle', flags: [] }]);
  });

  it('should resume the thread the launch names, never the first one the server lists as loaded', async () => {
    // M14. The side thread is first in the server's loaded list (the TUI opened it beside the ferret's own).
    // Arrange / Act
    const w = await world();
    await ready(w);

    // Assert
    should([...w.server.threads.keys()][0]).equal(SIDE_THREAD);
    should(w.server.resumed).deepEqual([FERRET_THREAD]);
    should(w.server.methods()).not.containEql('thread/loaded/list');
  });

  it('should not start twice, and not at all after stop', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act
    w.link.start();
    await w.link.stop();
    w.link.start();
    await settle();

    // Assert
    should(w.proxy.proxies).have.length(1);
  });

  it('should keep retrying, doubling the wait up to the cap, while the server is not there', async () => {
    // Arrange: every proxy child exits at once.
    const w = await world({ proxy: { dead: () => true } });

    // Act
    for (const wait of [100, 200, 300, 300]) {
      await until(() => w.log.filter(entry => entry.event === 'retry').length > 0, 'a retry');
      const last = w.log.filter(entry => entry.event === 'retry').at(-1);
      should(last?.delayMs).equal(wait);
      await w.clock.advance(wait);
    }

    // Assert
    should(
      w.log
        .filter(entry => entry.event === 'retry')
        .slice(0, 4)
        .map(entry => [entry.attempt, entry.delayMs]),
    ).deepEqual([
      [1, 100],
      [2, 200],
      [3, 300],
      [4, 300],
    ]);
    should(w.link.state).not.equal('ready');
  });

  it('should retry when the thread cannot be resumed yet (a fresh thread has no rollout), and say ready once it can', async () => {
    // Arrange: the TUI has not started its first turn, so the server has no such thread.
    const w = await world({ threads: false });
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');
    should(w.link.state).equal('down');
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the thread could not be resumed');

    // Act
    w.server.addThread(FERRET_THREAD);
    await w.clock.advance(100);
    await ready(w);

    // Assert: the first ready is not a reconnect, so no gap is announced.
    should(w.seen.map(event => event.type)).deepEqual(['thread-snapshot']);
  });

  it('should retry when the server refuses initialize', async () => {
    // Arrange
    const w = await world();
    w.server.refusing.set('initialize', { code: -32603, message: 'busy' });
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');

    // Assert
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the handshake failed');
  });

  it('should treat a resume reply it cannot read as a wire error and retry, naming field paths only', async () => {
    // Arrange
    const w = await world();
    w.server.overrides.set('thread/resume', { thread: { id: 7 } });

    // Assert
    await until(() => w.log.some(entry => entry.event === 'wire-error'), 'a wire error');
    should(w.log.find(entry => entry.event === 'wire-error')).deepEqual({
      event: 'wire-error',
      method: 'thread/resume',
      fields: 'thread.id, thread.status, thread.turns',
    });
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');
    should(w.link.state).equal('down');
  });

  it('should give up one connection that does not finish opening, and try again', async () => {
    // Arrange: the server never answers initialize.
    const w = await world({ link: { connectTimeoutMs: 1000 } });
    w.server.silent.add('initialize');
    await until(() => w.server.methods().includes('initialize'), 'initialize');

    // Act
    await w.clock.advance(1000);

    // Assert
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the connection did not finish opening in time');
    should(w.proxy.proxies[0]?.signals).deepEqual(['SIGTERM']);
    await w.clock.advance(100);
    await until(() => w.proxy.proxies.length === 2, 'the next proxy');
  });

  it('should refuse a server that does not upgrade, and try again', async () => {
    // Arrange
    const w = await world({ start: false });
    w.server.upgrade = 'refuse';

    // Act
    w.link.start();
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');

    // Assert
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the upgrade was refused');
  });

  it('should collect an upgrade answer that arrives in pieces', async () => {
    // Arrange: a proxy that hands the answer over one byte at a time is a link that must wait for the rest.
    const w = await world({ start: false });
    const real = w.proxy.port.start.bind(w.proxy.port);
    const slow: typeof w.proxy.port = {
      ...w.proxy.port,
      start: (...args) => {
        const child = real(...args);
        const reader = child.stdout.getReader();
        let first = true;
        const stdout = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const next = await reader.read();
            if (next.done) return controller.close();
            if (first) {
              first = false;
              controller.enqueue(next.value.subarray(0, 5));
              controller.enqueue(next.value.subarray(5));
              return;
            }
            controller.enqueue(next.value);
          },
        });
        return { ...child, stdout };
      },
    };
    const link = new CodexAppServerLink({
      spawn: slow,
      clock: w.clock,
      binary: '/opt/codex/bin/codex',
      socketPath: w.server.path,
      threadId: FERRET_THREAD,
      clientName: 'ferretry',
      clientVersion: '5.0.0',
      random: counter(),
    });
    cleanups.push(() => link.stop());

    // Act
    link.start();

    // Assert
    await until(() => link.state === 'ready', 'the link to be ready');
  });
});

describe('the app-server link: events', () => {
  it('should put the ferret thread streaming reply on the stream, in order, and nothing from any other thread', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act: the side thread streams too; the server writes both to every client.
    w.server.streamReply(SIDE_THREAD, ['side ', 'words']);
    w.server.streamReply(FERRET_THREAD, ['Hel', 'lo']);
    await until(() => w.seen.some(event => event.type === 'turn-completed'), 'the turn to end');

    // Assert
    should(w.seen.map(event => event.type)).deepEqual([
      'thread-snapshot',
      'turn-started',
      'item-started',
      'agent-delta',
      'agent-delta',
      'item-completed',
      'turn-completed',
    ]);
    should(w.seen.every(event => event.threadId === FERRET_THREAD)).equal(true);
    // The view reads them as the draft ended by its completion.
    const thread = threadView(reduceAll(emptyView, w.seen), FERRET_THREAD);
    should(thread?.lastEnded?.text).equal('Hello');
  });

  it('should pass account-level events, which belong to no thread', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act
    w.server.notify('account/rateLimits/updated', {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1 },
        secondary: null,
        planType: null,
        rateLimitReachedType: null,
      },
    });
    await until(() => w.seen.some(event => event.type === 'rate-limits'), 'rate limits');

    // Assert
    should(w.seen.at(-1)?.threadId).equal(null);
  });

  it('should say reconnected, then re-state the thread, after the proxy died and came back', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.streamReply(FERRET_THREAD, ['ab']);
    await until(() => w.seen.some(event => event.type === 'turn-completed'), 'a turn');
    w.seen.length = 0;

    // Act
    w.proxy.proxies[0]?.die();
    await until(() => w.link.state === 'down', 'down');
    await w.clock.advance(100);
    await ready(w);

    // Assert
    should(w.seen.map(event => event.type)).deepEqual(['reconnected', 'thread-snapshot']);
    should(w.server.resumed).deepEqual([FERRET_THREAD, FERRET_THREAD]);
    should(w.server.handshakes).have.length(2);
  });

  it('should tell a reader that fell behind that it lost events, instead of growing without bound', async () => {
    // Arrange: a reader that does not read.
    const w = await world({ link: { maxQueuedEvents: 3 } });
    const slow = w.link.events()[Symbol.asyncIterator]();
    await ready(w);

    // Act
    w.server.streamReply(FERRET_THREAD, ['a', 'b', 'c', 'd']);
    await until(() => w.server.resumed.length >= 2, 'the fresh snapshot');
    await until(
      () => w.seen.some(event => event.type === 'thread-snapshot' && event.status === 'idle'),
      'snapshot delivery',
    );

    // Assert: it reads the marker first, then a FRESH snapshot (asked of the server again), then only what came after.
    const got: CodexEvent[] = [];
    for (let i = 0; i < 2; i += 1) {
      const next = await slow.next();
      if (!next.done) got.push(next.value);
    }
    should(got.map(event => event.type).slice(0, 2)).deepEqual(['reconnected', 'thread-snapshot']);
    should(w.server.resumed.length).be.aboveOrEqual(2);
    should(w.log.some(entry => entry.event === 'overflow')).equal(true);
    await slow.return?.();
  });

  it('should put every gap marker straight before its own fresh snapshot, and the events heard meanwhile after it, in order', async () => {
    // Arrange: the server holds its answer to the second resume.
    const w = await world({ link: { maxQueuedEvents: 3 } });
    const slow = w.link.events()[Symbol.asyncIterator]();
    await ready(w);
    const log = w.server.methods().length;

    // Act
    w.server.streamReply(FERRET_THREAD, ['a', 'b', 'c', 'd', 'e', 'f']);
    await until(() => w.server.resumed.length >= 2, 'the fresh snapshot');

    // Assert
    const types: string[] = [];
    for (;;) {
      const next = await slow.next();
      if (next.done) break;
      types.push(next.value.type);
      if (next.value.type === 'thread-snapshot') break;
    }
    should(types.slice(0, 2)).deepEqual(['reconnected', 'thread-snapshot']);
    types.forEach((type, at) => {
      if (type === 'reconnected') should(types[at + 1]).equal('thread-snapshot');
    });
    // A fresh resume for every gap marker the reader has seen (more may be on their way behind it).
    const resumes = w.server
      .methods()
      .slice(log)
      .filter(method => method === 'thread/resume').length;
    should(resumes).be.aboveOrEqual(types.filter(type => type === 'reconnected').length);
    await slow.return?.();
  });

  it('should drop a connection whose overflow snapshot cannot be read', async () => {
    // Arrange
    const w = await world({ link: { maxQueuedEvents: 3 } });
    const slow = w.link.events()[Symbol.asyncIterator]();
    await ready(w);
    w.server.overrides.set('thread/resume', { thread: { id: 7 } });

    // Act
    w.server.streamReply(FERRET_THREAD, ['a', 'b', 'c', 'd']);

    // Assert
    await until(() => w.link.state === 'down', 'invalid snapshot to drop the connection');
    should(w.log.some(entry => entry.event === 'wire-error' && entry.method === 'thread/resume')).equal(true);
    await slow.return?.();
  });

  it("should drop and back off when a reader's fresh snapshot is refused", async () => {
    // Arrange
    const w = await world({ link: { maxQueuedEvents: 3 } });
    const slow = w.link.events()[Symbol.asyncIterator]();
    await ready(w);
    w.server.refusing.set('thread/resume', { code: -32600, message: 'busy' });

    // Act
    w.server.streamReply(FERRET_THREAD, ['a', 'b', 'c', 'd']);

    // Assert: never remain ready with a gap and no snapshot.
    await until(() => w.link.state === 'down', 'refused snapshot to drop the connection');
    should(w.log.at(-1)).containEql({ event: 'retry', delayMs: 100 });
    w.server.refusing.clear();
    await w.clock.advance(100);
    await ready(w);
    await slow.return?.();
  });

  it('should bound the backlog while an overflow snapshot is pending and request a fresh snapshot after more loss', async () => {
    const w = await world({ link: { maxQueuedEvents: 3 } });
    const slow = w.link.events()[Symbol.asyncIterator]();
    await ready(w);
    w.server.silent.add('thread/resume');
    w.server.streamReply(
      FERRET_THREAD,
      Array.from({ length: 200 }, () => 'x'),
    );
    await until(
      () => w.server.received.filter(entry => entry.method === 'thread/resume').length >= 2,
      'the pending snapshot',
    );
    const pending = w.server.received.filter(entry => entry.method === 'thread/resume').slice(1);
    w.server.silent.delete('thread/resume');
    for (const entry of pending)
      w.server.reply(entry.id as number, { thread: { id: FERRET_THREAD, status: { type: 'idle' }, turns: [] } });
    await until(() => w.server.resumed.length >= 2, 'a fresh snapshot after the pending backlog overflowed');
    const first = await slow.next();
    const second = await slow.next();
    should(first.value.type).equal('reconnected');
    should(second.value.type).equal('thread-snapshot');
    // All 200 deltas before the fresh snapshot were replaced by it.
    w.server.notify('account/rateLimits/updated', {
      rateLimits: {
        limitId: 'codex',
        primary: null,
        secondary: null,
        credits: null,
        planType: null,
        rateLimitReachedType: null,
      },
    });
    const third = await slow.next();
    should(third.value.type).equal('rate-limits');
    await slow.return?.();
  });

  it('should drop and back off when the overflow snapshot times out', async () => {
    const w = await world({ link: { maxQueuedEvents: 3, requestTimeoutMs: 50 } });
    const slow = w.link.events()[Symbol.asyncIterator]();
    await ready(w);
    w.server.silent.add('thread/resume');
    w.server.streamReply(FERRET_THREAD, ['a', 'b', 'c', 'd']);
    await until(
      () => w.server.received.filter(entry => entry.method === 'thread/resume').length >= 2,
      'the pending snapshot',
    );
    await w.clock.advance(50);
    should(w.link.state).equal('down');
    should(w.log.at(-1)).containEql({ event: 'retry', delayMs: 100 });
    await slow.return?.();
  });

  it('should end a stream when the reader stops reading it, and when the link stops', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    const early = w.link.events()[Symbol.asyncIterator]();
    const late = w.link.events()[Symbol.asyncIterator]();

    // Act
    const returned = await early.return?.();
    const pending = late.next();
    await w.link.stop();

    // Assert
    should(returned).deepEqual({ done: true, value: undefined });
    should(await pending).deepEqual({ done: true, value: undefined });
    should(await w.link.events()[Symbol.asyncIterator]().next()).deepEqual({ done: true, value: undefined });
  });
});

describe('the app-server link: requests', () => {
  it("should answer a request with the server's result", async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act
    const queued = await w.link.request('thread/queue/add', { threadId: FERRET_THREAD });

    // Assert: it works because the handshake declared experimentalApi.
    should(queued).deepEqual({
      ok: true,
      result: { queuedSubmission: { id: 'queued-1', clientUserMessageId: 'user-msg-1' } },
    });
  });

  it("should hand a refusal back as that request's failure, with the server's code", async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.refusing.set('turn/start', { code: -32600, message: 'thread is busy' });

    // Act
    const result = await w.link.request('turn/start', { threadId: FERRET_THREAD });

    // Assert
    should(result).deepEqual({
      ok: false,
      reason: 'refused',
      method: 'turn/start',
      code: -32600,
      message: 'thread is busy',
    });
    should(w.link.state).equal('ready');
  });

  it('should fail a request that has no reply by its deadline, that request only', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.silent.add('turn/interrupt');

    // Act
    const slow = w.link.request('turn/interrupt', {}, { timeoutMs: 1000 });
    const other = w.link.request('turn/start', { threadId: FERRET_THREAD });
    await settle();
    await w.clock.advance(1000);

    // Assert
    should(await slow).deepEqual({ ok: false, reason: 'timeout', method: 'turn/interrupt' });
    should((await other).ok).equal(true);
    should(w.link.state).equal('ready');
    should(w.proxy.proxies).have.length(1);
  });

  it('should fail a request by its OWN timer, whatever the clock reads when it fires', async () => {
    // Arrange: a wall clock that stepped back and reads the same instant for ever.
    const w = await world();
    await ready(w);
    w.server.silent.add('turn/interrupt');
    const frozen = w.clock.nowMs();
    w.clock.nowMs = () => frozen - 60_000;
    const slow = w.link.request('turn/interrupt', {}, { timeoutMs: 1000 });
    const other = w.link.request('turn/start', { threadId: FERRET_THREAD }, { timeoutMs: 50_000 });
    await settle();

    // Act
    await w.clock.advance(1000);

    // Assert
    should(await slow).deepEqual({ ok: false, reason: 'timeout', method: 'turn/interrupt' });
    should((await other).ok).equal(true);
  });

  it('should drop a reply that comes after its request timed out, and never let it answer another request', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.silent.add('turn/interrupt');
    const slow = w.link.request('turn/interrupt', {}, { timeoutMs: 500 });
    await settle();
    const lateId = w.server.received.at(-1)?.id as number;
    await w.clock.advance(500);
    await slow;
    w.server.silent.delete('turn/interrupt');

    // Act: the old answer arrives, then a new request goes out.
    w.server.reply(lateId, { stale: true });
    await until(() => w.log.some(entry => entry.event === 'late-reply'), 'the late reply');
    const next = await w.link.request('turn/interrupt', {});

    // Assert
    should(w.log.find(entry => entry.event === 'late-reply')).deepEqual({ event: 'late-reply', id: lateId });
    should(next).deepEqual({ ok: true, result: {} });
  });

  it('should fail at once, with link-down, a request made while the link is not ready', async () => {
    // Arrange
    const w = await world({ start: false });

    // Act / Assert
    should(await w.link.request('turn/start', {})).deepEqual({
      ok: false,
      reason: 'link-down',
      method: 'turn/start',
    });
  });

  it('should fail every request that was waiting when the connection dropped, with link-down', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.silent.add('turn/start');
    const waiting = w.link.request('turn/start', {});
    await settle();

    // Act
    w.proxy.proxies[0]?.die();

    // Assert
    should(await waiting).deepEqual({ ok: false, reason: 'link-down', method: 'turn/start' });
    await until(() => w.link.state === 'down', 'down');
  });

  it('should refuse params it cannot write as JSON without disturbing the requests already waiting', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.silent.add('turn/interrupt');
    const waiting = w.link.request('turn/interrupt', {}, { timeoutMs: 1000 });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    // Act
    const bad = await w.link.request('turn/start', circular);
    await w.clock.advance(1000);

    // Assert
    should(bad).deepEqual({
      ok: false,
      reason: 'refused',
      method: 'turn/start',
      message: 'the request cannot be written as JSON',
    });
    should(await waiting).deepEqual({ ok: false, reason: 'timeout', method: 'turn/interrupt' });
  });

  it('should use the link-wide request timeout when a request names none', async () => {
    // Arrange
    const w = await world({ link: { requestTimeoutMs: 750 } });
    await ready(w);
    w.server.silent.add('turn/start');

    // Act
    const waiting = w.link.request('turn/start', {});
    await settle();
    await w.clock.advance(750);

    // Assert
    should(await waiting).deepEqual({ ok: false, reason: 'timeout', method: 'turn/start' });
  });
});

describe('the app-server link: server requests are never answered', () => {
  it('should leave an approval for the TUI to answer, but still show it as an event', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    const sent = w.server.received.length;

    // Act
    const id = w.server.ask('item/commandExecution/requestApproval', {
      threadId: FERRET_THREAD,
      turnId: 'turn-1',
      itemId: 'item-1',
      command: 'ls',
    });
    await until(() => w.seen.some(event => event.type === 'approval-requested'), 'the approval');
    await settle();

    // Assert: nothing at all went back, not even a refusal.
    should(w.seen.at(-1)).containEql({ type: 'approval-requested', rpcId: id, approval: 'command' });
    should(w.server.received.slice(sent)).deepEqual([]);
  });

  it('should leave a request it does not read unanswered too, saying only its method and id', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    const sent = w.server.received.length;

    // Act
    const id = w.server.ask('item/tool/somethingNew', { threadId: FERRET_THREAD, secret: 'SECRET-PARAMS' });
    await until(() => w.log.some(entry => entry.event === 'ignored'), 'the ignore');
    await settle();

    // Assert: no -32601, no answer of any kind.
    should(w.server.received.slice(sent)).deepEqual([]);
    should(w.log.find(entry => entry.event === 'ignored')).deepEqual({
      event: 'ignored',
      method: 'item/tool/somethingNew',
      id,
      request: true,
    });
  });

  it('should log an ignored notification without marking it a request', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act
    w.server.notify('configWarning', { summary: 'SECRET-WARNING' });
    await until(() => w.log.some(entry => entry.event === 'ignored'), 'the ignore');

    // Assert
    should(w.log.find(entry => entry.event === 'ignored')).deepEqual({ event: 'ignored', method: 'configWarning' });
  });
});

describe('the app-server link: a lost connection', () => {
  it('should reconnect when the server closes the socket, answering its close frame', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act
    w.server.frame(0x8, Buffer.from([0x03, 0xe9]));
    await until(() => w.link.state === 'down', 'down');

    // Assert: the link writes its close reply and goes down in the same turn, but the reply travels child -> proxy -> server socket,
    // so the server counts it a moment AFTER the state flips. Wait for the frame; reading the count at once was a race in the test.
    await until(() => w.server.closes === 1, 'the answering close frame');
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the server closed the socket (1001)');
    await w.clock.advance(100);
    await ready(w);
  });

  it('should close with the protocol error code when the server breaks the protocol, then reconnect', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act: a frame with a reserved bit set.
    w.server.raw(Buffer.from([0xf1, 0x00]));
    await until(() => w.link.state === 'down', 'down');

    // Assert: the close code frame reaches the server after the state flips (see the test above).
    await until(() => w.server.closes === 1, 'the protocol-error close frame');
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the server broke the WebSocket protocol (1002)');
  });

  it('should ping a quiet server, and keep the connection while it answers', async () => {
    // Arrange
    const w = await world({ link: { heartbeat: { intervalMs: 1000, missedLimit: 2 } } });
    await ready(w);

    // Act: a long silence on a server that is alive.
    for (let i = 0; i < 6; i += 1) await w.clock.advance(1000);

    // Assert
    should(w.server.pings).equal(6);
    should(w.link.state).equal('ready');
    should(w.proxy.proxies).have.length(1);
  });

  it('should treat a server that has gone silent as gone: the proxy stays open, so only its silence says so', async () => {
    // Arrange: M12, a server killed behind a proxy that does not close its output.
    const w = await world({ link: { heartbeat: { intervalMs: 1000, missedLimit: 2 } } });
    await ready(w);
    w.server.mute = true;

    // Act
    await w.clock.advance(1000);
    await w.clock.advance(1000);
    should(w.link.state).equal('ready');
    await w.clock.advance(1000);

    // Assert: lost, replaced after the backoff, and the stream says what it lost.
    should(w.link.state).equal('down');
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the server went silent');
    w.server.mute = false;
    await w.clock.advance(100);
    await ready(w);
    should(w.seen.map(event => event.type)).deepEqual(['thread-snapshot', 'reconnected', 'thread-snapshot']);
  });

  it('should fail a request that was waiting when the server went silent, with link-down', async () => {
    // Arrange
    const w = await world({ link: { heartbeat: { intervalMs: 1000, missedLimit: 2 } } });
    await ready(w);
    w.server.silent.add('turn/start');
    const waiting = w.link.request('turn/start', {}, { timeoutMs: 60_000 });
    await settle();
    w.server.mute = true;

    // Act
    for (let i = 0; i < 3; i += 1) await w.clock.advance(1000);

    // Assert
    should(await waiting).deepEqual({ ok: false, reason: 'link-down', method: 'turn/start' });
  });

  it('should answer a ping with a pong, ignore a pong, and note a binary frame without acting on it', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act
    w.server.frame(0x9, Buffer.from('hi'));
    w.server.frame(0xa);
    w.server.frame(0x2, Buffer.from([1, 2, 3]));
    await until(() => w.server.pongs === 1 && w.log.some(entry => entry.event === 'binary-frame'), 'the pong');

    // Assert
    should(w.link.state).equal('ready');
  });

  it('should reconnect when writing to the proxy fails', async () => {
    // Arrange
    let broken = false;
    const w = await world({ proxy: { brokenStdin: () => broken } });
    await ready(w);

    // Act
    broken = true;
    const result = await w.link.request('turn/start', {});
    broken = false;

    // Assert
    should(result).deepEqual({ ok: false, reason: 'link-down', method: 'turn/start' });
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the proxy could not be written to');
  });

  it('should escalate to SIGKILL for a proxy that ignores SIGTERM, and still reconnect', async () => {
    // Arrange
    const w = await world({ proxy: { stubborn: true } });
    await ready(w);

    // Act: the server hangs up while the proxy lingers.
    w.server.frame(0x8, Buffer.from([0x03, 0xe8]));
    await until(() => w.link.state === 'down', 'down');
    await w.clock.advance(250);

    // Assert
    should(w.proxy.proxies[0]?.signals).deepEqual(['SIGTERM', 'SIGKILL']);
    should(w.proxy.proxies).have.length(2);

    // The test's own clock is manual, so the stop that ends the test needs time to pass for the second stubborn proxy.
    const stopping = w.link.stop();
    await w.clock.advance(300);
    await stopping;
    should(w.proxy.proxies[1]?.signals).deepEqual(['SIGTERM', 'SIGKILL']);
  });
});

describe('the app-server link: stop', () => {
  it('should close its own end only: a close frame and the proxy, never the server or the thread', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    const before = w.server.methods();

    // Act
    await w.link.stop();

    // Assert: the server saw a clean close and not one more request (no unsubscribe, no interrupt).
    await until(() => w.server.closes === 1, 'the close frame');
    should(w.server.methods()).deepEqual(before);
    should(w.proxy.proxies[0]?.signals).deepEqual(['SIGTERM']);
    should(w.link.state).equal('stopped');
    // The server is untouched: a new link joins it and finds the thread as it was.
    const again = new CodexAppServerLink({
      spawn: w.proxy.port,
      clock: w.clock,
      binary: '/opt/codex/bin/codex',
      socketPath: w.server.path,
      threadId: FERRET_THREAD,
      clientName: 'ferretry',
      clientVersion: '5.0.0',
      random: counter(),
    });
    cleanups.push(() => again.stop());
    again.start();
    await until(() => again.state === 'ready', 'a second link to join');
  });

  it('should fail what was waiting with stopped, refuse new requests, and cancel a reconnect that was due', async () => {
    // Arrange
    const w = await world();
    await ready(w);
    w.server.silent.add('turn/start');
    const waiting = w.link.request('turn/start', {});
    await settle();

    // Act
    await w.link.stop();

    // Assert
    should(await waiting).deepEqual({ ok: false, reason: 'stopped', method: 'turn/start' });
    should(await w.link.request('turn/start', {})).deepEqual({ ok: false, reason: 'stopped', method: 'turn/start' });
    await w.link.stop();
    should(w.log.filter(entry => entry.event === 'stopped')).have.length(1);
  });

  it('should not reconnect after a stop that came while it waited to retry', async () => {
    // Arrange
    const w = await world({ proxy: { dead: () => true } });
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');
    const spawned = w.proxy.proxies.length;

    // Act
    await w.link.stop();
    await w.clock.advance(10_000);

    // Assert
    should(w.proxy.proxies).have.length(spawned);
    should(w.clock.pending).equal(0);
  });

  it('should stop a link that never started', async () => {
    // Arrange
    const w = await world({ start: false });

    // Act
    await w.link.stop();

    // Assert
    should(w.link.state).equal('stopped');
    should(w.proxy.proxies).have.length(0);
  });

  it('should end a connection that was still opening, and its late handshake must not make the link ready', async () => {
    // Arrange
    const w = await world();
    w.server.silent.add('thread/resume');
    await until(() => w.server.methods().includes('thread/resume'), 'the resume request');

    // Act
    await w.link.stop();
    w.server.reply(3, { thread: { id: FERRET_THREAD, status: { type: 'idle' }, turns: [] } });
    await settle();

    // Assert
    should(w.link.state).equal('stopped');
  });
});

describe('the app-server link: what it logs', () => {
  it('should log method names, ids, counts and field paths, and never a word the server or the thread said', async () => {
    // Arrange
    const w = await world();
    await ready(w);

    // Act: every kind of message that carries a secret in the wild.
    w.server.streamReply(FERRET_THREAD, ['SECRET-DELTA']);
    w.server.ask('item/commandExecution/requestApproval', {
      threadId: FERRET_THREAD,
      turnId: 't',
      itemId: 'i',
      command: 'cat SECRET-COMMAND',
      reason: 'SECRET-REASON',
    });
    w.server.ask('item/tool/somethingNew', { text: 'SECRET-PARAMS' });
    w.server.notify('turn/started', { threadId: FERRET_THREAD, turn: { id: 9, status: 'SECRET-STATUS' } });
    w.server.notify('error', {
      threadId: FERRET_THREAD,
      turnId: 't',
      willRetry: false,
      error: { message: 'SECRET-ERROR' },
    });
    w.server.refusing.set('turn/start', { code: -32600, message: 'SECRET-REFUSAL' });
    await w.link.request('turn/start', { input: 'SECRET-INPUT' });
    w.server.frame(0x8, Buffer.from([0x03, 0xe8, ...Buffer.from('SECRET-CLOSE')]));
    await until(() => w.log.some(entry => entry.event === 'lost'), 'a loss');

    // Assert
    const logged = JSON.stringify(w.log);
    should(logged).not.containEql('SECRET');
    should(w.log.find(entry => entry.event === 'wire-error')).containEql({
      method: 'turn/started',
      fields: 'turn.id, turn.status',
    });
    should(w.log.map(entry => entry.event)).containEql('lost');
  });
});

describe('the app-server link: a proxy that fails in ways a pipe can', () => {
  /** The proxy world, with the child's streams and signals replaced by what a platform can do to them. */
  async function faulty(patch: (child: ChildHandle) => ChildHandle): Promise<World> {
    const w = await world({ start: false });
    const real = w.proxy.port.start.bind(w.proxy.port);
    const link = new CodexAppServerLink({
      spawn: { ...w.proxy.port, start: (...args) => patch(real(...args)) },
      clock: w.clock,
      binary: '/opt/codex/bin/codex',
      socketPath: w.server.path,
      threadId: FERRET_THREAD,
      clientName: 'ferretry',
      clientVersion: '5.0.0',
      log: entry => w.log.push(entry),
      random: counter(),
      backoff: { baseMs: 100, capMs: 300 },
    });
    cleanups.push(() => link.stop());
    link.start();
    return { ...w, link };
  }

  it('should treat an exit report that fails as the proxy having exited', async () => {
    // Arrange / Act
    const w = await faulty(child => ({ ...child, exited: Promise.reject(new Error('the exit report failed')) }));

    // Assert
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the proxy exited');
  });

  it('should treat an output pipe that errors as the connection being over', async () => {
    // Arrange / Act
    const w = await faulty(child => ({
      ...child,
      stdout: new ReadableStream<Uint8Array>({
        start: controller => controller.error(new Error('the pipe broke')),
      }),
    }));

    // Assert
    await until(() => w.log.some(entry => entry.event === 'retry'), 'a retry');
    should(w.log.find(entry => entry.event === 'lost')?.why).equal('the proxy closed its output');
  });

  it('should carry on when reading the proxy error stream fails', async () => {
    // Arrange / Act
    const w = await faulty(child => ({
      ...child,
      stderr: new ReadableStream<Uint8Array>({
        start: controller => controller.error(new Error('the error pipe broke')),
      }),
    }));

    // Assert
    await until(() => w.link.state === 'ready', 'ready');
  });

  it('should release a retired error reader even when its cancellation rejects', async () => {
    let cancellations = 0;
    const stderr = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancellations += 1;
        throw new Error('the retired pipe could not be cancelled');
      },
    });
    const w = await faulty(child => ({ ...child, stderr, exited: Promise.resolve(0) }));
    await until(() => w.log.some(entry => entry.event === 'retry'), 'the proxy exit');
    await w.link.stop();
    should(stderr.locked).equal(true);
    await w.clock.advance(250);
    should(cancellations).equal(1);
    should(stderr.locked).equal(false);
  });

  it('should carry on when signalling the proxy throws', async () => {
    // Arrange: the child is already gone when the signal arrives.
    const w = await faulty(child => ({
      ...child,
      kill: () => {
        throw new Error('ESRCH');
      },
    }));
    await until(() => w.link.state === 'ready', 'ready');

    // Act
    w.server.frame(0x8, Buffer.from([0x03, 0xe8]));
    await until(() => w.link.state === 'down', 'down');

    // Assert
    should(w.log.find(entry => entry.event === 'retry')).containEql({ attempt: 1, delayMs: 100 });
    await w.link.stop();
  });
});

describe('the app-server link: defaults', () => {
  it('should draw its masking and upgrade keys from the system when none are injected', async () => {
    // Arrange
    const w = await world({ start: false });
    const link = new CodexAppServerLink({
      spawn: w.proxy.port,
      clock: w.clock,
      binary: '/opt/codex/bin/codex',
      socketPath: w.server.path,
      threadId: FERRET_THREAD,
      clientName: 'ferretry',
      clientVersion: '5.0.0',
    });
    cleanups.push(() => link.stop());

    // Act
    link.start();

    // Assert: the fake server checks the accept key against the key the link sent, so a ready link used a real one.
    await until(() => link.state === 'ready', 'ready');
  });
});

describe('the app-server link: ordering at the start', () => {
  it('should apply the reconnect gap before a new-socket item start on either side of the snapshot', async () => {
    // Arrange: a new item begins before resume answers, and its first delta follows the reply in the same read.
    const w = await world();
    await ready(w);
    const thread = w.server.threads.get(FERRET_THREAD)!;
    thread.status = 'active';
    thread.turns = [{ id: 'active-turn', status: 'inProgress' }];
    w.server.beforeReplies.set('thread/resume', () =>
      w.server.notify('item/started', {
        threadId: FERRET_THREAD,
        turnId: 'active-turn',
        item: { type: 'agentMessage', id: 'new-item', text: '' },
      }),
    );
    w.server.followUps.set('thread/resume', () =>
      w.server.notify('item/agentMessage/delta', {
        threadId: FERRET_THREAD,
        turnId: 'active-turn',
        itemId: 'new-item',
        delta: 'fresh words',
      }),
    );

    // Act
    w.server.dropClients();
    await until(() => w.link.state === 'down', 'the old socket to close');
    await w.clock.advance(100);
    await until(() => w.seen.some(event => event.type === 'agent-delta'), 'the new-socket delta');

    // Assert: the snapshot stays between the start and delta, and the gap never erases that fresh item.
    should(w.seen.map(event => event.type)).deepEqual([
      'thread-snapshot',
      'reconnected',
      'item-started',
      'thread-snapshot',
      'agent-delta',
    ]);
    const actual = threadView(reduceAll(emptyView, w.seen), FERRET_THREAD);
    should(actual?.drafts.map(draft => ({ id: draft.itemId, text: draft.text }))).deepEqual([
      { id: 'new-item', text: 'fresh words' },
    ]);
    should(actual?.missedDeltas).equal(0);
  });

  it('should let the authoritative resume snapshot replace older status and turn notifications', async () => {
    const w = await world({ start: false });
    w.server.beforeReplies.set('thread/resume', () => {
      w.server.notify('thread/status/changed', {
        threadId: FERRET_THREAD,
        status: { type: 'active', activeFlags: [] },
      });
      w.server.notify('turn/started', {
        threadId: FERRET_THREAD,
        turn: { id: 'old-turn', status: 'inProgress', items: [], error: null },
      });
    });
    w.link.start();
    await until(() => w.seen.some(event => event.type === 'thread-snapshot'), 'the authoritative snapshot');
    should(w.seen.map(event => event.type)).deepEqual(['thread-status', 'turn-started', 'thread-snapshot']);
    const thread = threadView(reduceAll(emptyView, w.seen), FERRET_THREAD);
    should(thread?.status).equal('idle');
    should(thread?.activeTurnId).equal(undefined);
  });

  it('should keep notifications newer than the snapshot after it, even in the same socket read', async () => {
    const w = await world({ start: false });
    w.server.beforeReplies.set('thread/resume', () =>
      w.server.notify('thread/status/changed', {
        threadId: FERRET_THREAD,
        status: { type: 'active', activeFlags: [] },
      }),
    );
    w.server.followUps.set('thread/resume', () => {
      w.server.notify('turn/started', {
        threadId: FERRET_THREAD,
        turn: { id: 'new-turn', status: 'inProgress', items: [], error: null },
      });
      w.server.notify('thread/status/changed', {
        threadId: FERRET_THREAD,
        status: { type: 'active', activeFlags: [] },
      });
    });
    w.link.start();
    await until(() => w.seen.length === 4, 'both sides of the snapshot boundary');
    should(w.seen.map(event => event.type)).deepEqual([
      'thread-status',
      'thread-snapshot',
      'turn-started',
      'thread-status',
    ]);
    const thread = threadView(reduceAll(emptyView, w.seen), FERRET_THREAD);
    should(thread?.status).equal('active');
    should(thread?.activeTurnId).equal('new-turn');
  });

  it('should put the snapshot before an event that arrived in the same read as the resume reply', async () => {
    // Arrange: the server writes the resume reply and the first delta in ONE socket write.
    const w = await world({ start: false });
    w.server.followUps.set('thread/resume', () =>
      w.server.notify('item/agentMessage/delta', {
        threadId: FERRET_THREAD,
        turnId: 't1',
        itemId: 'i1',
        delta: 'Hi',
      }),
    );

    // Act
    w.link.start();
    await until(() => w.seen.some(event => event.type === 'agent-delta'), 'the delta');

    // Assert
    should(w.seen.map(event => event.type)).deepEqual(['thread-snapshot', 'agent-delta']);
  });
});

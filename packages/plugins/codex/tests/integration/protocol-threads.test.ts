import { afterEach, describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import type { CodexLink, CodexLinkState } from '../../contract/link.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { CodexProtocolConnections } from '../../daemon/adapters/protocol-threads.ts';

const F = 'f1' as FerretId;
const binding = { threadId: 'thread-1', home: '/private/f1', binary: '/fake-codex' };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

class Link implements CodexLink<CodexEvent> {
  state: CodexLinkState = 'ready';
  starts = 0;
  stops = 0;
  fail = false;
  snapshot = true;
  #queue: { event: CodexEvent; done: () => void }[] = [];
  #wake: (() => void) | undefined;
  start() {
    this.starts += 1;
    if (this.snapshot)
      void this.emit({ type: 'thread-snapshot', threadId: binding.threadId, status: 'idle', flags: [] });
  }
  async request() {
    return { ok: true as const, result: {} };
  }
  async *events(): AsyncIterable<CodexEvent> {
    while (this.state !== 'stopped') {
      if (this.fail) throw new Error('stream failed');
      const next = this.#queue.shift();
      if (next === undefined)
        await new Promise<void>(resolve => {
          this.#wake = resolve;
        });
      else {
        yield next.event;
        next.done();
      }
    }
  }
  emit(event: CodexEvent): Promise<void> {
    return new Promise(resolve => {
      this.#queue.push({ event, done: resolve });
      this.#wake?.();
    });
  }
  break() {
    this.fail = true;
    this.#wake?.();
  }
  async stop() {
    if (this.state === 'stopped') return;
    this.stops += 1;
    this.state = 'stopped';
    this.#wake?.();
  }
}

function subject(resolve: () => Promise<typeof binding | undefined> = async () => binding) {
  const links: Link[] = [];
  let generation: string | undefined = 'launch-1';
  let generationFails = false;
  const subject = new CodexProtocolConnections({
    generation: async () => {
      if (generationFails) throw new Error('launch state unavailable');
      return generation;
    },
    resolve,
    open: () => {
      const link = new Link();
      links.push(link);
      return link;
    },
  });
  cleanups.push(() => subject.close());
  return {
    subject,
    links,
    resume: () => {
      generation = 'launch-2';
    },
    generation: (value: string | undefined) => {
      generation = value;
    },
    failGeneration: (value: boolean) => {
      generationFails = value;
    },
  };
}

describe('shared Codex protocol threads', () => {
  test('aborting a waiting reader settles it without cancelling another reader or the shared link', async () => {
    const started = Promise.withResolvers<void>();
    const link = new Link();
    link.snapshot = false;
    const manager = new CodexProtocolConnections({
      generation: async () => 'launch-1',
      resolve: async () => binding,
      open: () => Object.assign(link, { start: () => started.resolve() }),
    });
    cleanups.push(() => manager.close());
    const controller = new AbortController();
    const first = manager.thread(F, controller.signal);
    const second = manager.thread(F, new AbortController().signal);
    await started.promise;
    controller.abort();
    expect(await Promise.race([first, Bun.sleep(100).then(() => 'still pending')])).toBeUndefined();
    expect(link.stops).toBe(0);
    await link.emit({ type: 'thread-snapshot', threadId: binding.threadId, status: 'idle', flags: [] });
    expect(await second).toBeDefined();
    expect(await manager.thread(F, new AbortController().signal)).toBe(await second);
  });

  test('concurrent readers share one proxy and one immutable, thread-filtered view', async () => {
    const { subject: manager, links } = subject();
    const signal = new AbortController().signal;
    const [first, second] = await Promise.all([manager.thread(F, signal), manager.thread(F, signal)]);
    expect(first).toBe(second);
    expect(first?.threadId).toBe(binding.threadId);
    expect(links).toHaveLength(1);
    expect(links[0]?.starts).toBe(1);
    const before = first!.view();
    expect(before.threads.get(binding.threadId)?.status).toBe('idle');
    await links[0]!.emit({ type: 'thread-status', threadId: binding.threadId, status: 'active', flags: [] });
    await links[0]!.emit({ type: 'thread-status', threadId: 'side-thread', status: 'active', flags: [] });
    await links[0]!.emit({ type: 'rate-limits', threadId: null, rateLimits: {} });
    expect(first!.view().threads.get(binding.threadId)?.status).toBe('active');
    expect(first!.view().threads.has('side-thread')).toBe(false);
    expect(before.threads.get(binding.threadId)?.status).toBe('idle');
  });

  test('typed/unproved bindings, failed resolution, and aborted readers open no link and can retry', async () => {
    let mode = 'none';
    const { subject: manager, links } = subject(async () => {
      if (mode === 'fail') throw new Error('cannot prove');
      return mode === 'bound' ? binding : undefined;
    });
    const signal = new AbortController().signal;
    expect(await manager.thread(F, AbortSignal.abort())).toBeUndefined();
    expect(await manager.thread(F, signal)).toBeUndefined();
    mode = 'fail';
    expect(await manager.thread(F, signal)).toBeUndefined();
    expect(links).toHaveLength(0);
    mode = 'bound';
    expect(await manager.thread(F, signal)).toBeDefined();
    expect(links).toHaveLength(1);
    expect(await manager.thread(F, AbortSignal.abort())).toBeUndefined();
  });

  test('release during resolution prevents a late link; one reader aborting does not cancel another', async () => {
    let finish!: (value: typeof binding) => void;
    const resolving = Promise.withResolvers<void>();
    const { subject: manager, links } = subject(
      () =>
        new Promise(resolve => {
          finish = resolve;
          resolving.resolve();
        }),
    );
    const signal = new AbortController();
    const first = manager.thread(F, signal.signal);
    const second = manager.thread(F, new AbortController().signal);
    signal.abort();
    await resolving.promise;
    finish(binding);
    expect(await first).toBeUndefined();
    expect(await second).toBeDefined();
    await manager.release(F);
    expect(links[0]?.stops).toBe(1);
    const late = manager.thread(F, new AbortController().signal);
    const released = manager.release(F);
    finish(binding);
    expect(await late).toBeUndefined();
    await released;
    expect(links).toHaveLength(1);
    await manager.release(F);
  });

  test('release ends a proxy, a new launch gets a new view, close is final and idempotent', async () => {
    const { subject: manager, links, resume } = subject();
    const signal = new AbortController().signal;
    const old = await manager.thread(F, signal);
    await manager.release(F);
    expect(await manager.thread(F, signal)).toBeUndefined();
    resume();
    const fresh = await manager.thread(F, signal);
    expect(fresh).not.toBe(old);
    expect(links[0]?.stops).toBe(1);
    await manager.thread('f2' as FerretId, signal);
    await manager.close();
    await manager.close();
    expect(links.map(link => link.stops)).toEqual([1, 1, 1]);
    expect(await manager.thread(F, signal)).toBeUndefined();
  });

  test('release fences a launch even before its first reader and throughout in-flight resolution', async () => {
    let finish!: (value: typeof binding) => void;
    let resolving = Promise.withResolvers<void>();
    const {
      subject: manager,
      links,
      resume,
    } = subject(
      () =>
        new Promise(resolve => {
          finish = resolve;
          resolving.resolve();
        }),
    );
    const signal = new AbortController().signal;
    const reading = manager.thread(F, signal);
    await resolving.promise;
    const released = manager.release(F);
    const late = manager.thread(F, signal);
    finish(binding);
    expect(await reading).toBeUndefined();
    await released;
    expect(await late).toBeUndefined();
    expect(await manager.thread(F, signal)).toBeUndefined();
    expect(links).toHaveLength(0);
    resume();
    resolving = Promise.withResolvers<void>();
    const resumed = manager.thread(F, signal);
    await resolving.promise;
    finish(binding);
    expect(await resumed).toBeDefined();
    expect(links).toHaveLength(1);
  });

  test('release before any read leaves no eligible connection for that generation', async () => {
    const { subject: manager, links, resume } = subject();
    await manager.release(F);
    expect(await manager.thread(F, new AbortController().signal)).toBeUndefined();
    expect(links).toHaveLength(0);
    resume();
    expect(await manager.thread(F, new AbortController().signal)).toBeDefined();
  });

  test('unreadable launch state fails closed on release, and a next explicit launch can recover', async () => {
    const s = subject();
    s.generation(undefined);
    const signal = new AbortController().signal;
    expect(await s.subject.thread(F, signal)).toBeUndefined();
    s.failGeneration(true);
    expect(await s.subject.thread(F, signal)).toBeUndefined();
    await s.subject.release(F);
    s.failGeneration(false);
    s.generation('launch-1');
    expect(await s.subject.thread(F, signal)).toBeUndefined();
    expect(s.links).toHaveLength(0);
    await s.subject.release(F);
    s.resume();
    expect(await s.subject.thread(F, signal)).toBeDefined();
  });

  test('a generation changing while its thread is proved never opens a stale proxy', async () => {
    const s = subject(async () => {
      s.resume();
      return binding;
    });
    expect(await s.subject.thread(F, new AbortController().signal)).toBeUndefined();
    expect(s.links).toHaveLength(0);
  });

  test('a link that refuses to start is stopped and can be retried', async () => {
    const link = new Link();
    const manager = new CodexProtocolConnections({
      generation: async () => 'launch-1',
      resolve: async () => binding,
      open: () =>
        Object.assign(link, {
          start() {
            throw new Error('start failed');
          },
        }),
    });
    cleanups.push(() => manager.close());
    expect(await manager.thread(F, new AbortController().signal)).toBeUndefined();
    expect(link.state).toBe('stopped');
  });

  test('release stops a link still waiting for its first snapshot, without waiting for a reconnect', async () => {
    const started = Promise.withResolvers<void>();
    const link = new Link();
    link.snapshot = false;
    const manager = new CodexProtocolConnections({
      generation: async () => 'launch-1',
      resolve: async () => binding,
      open: () =>
        Object.assign(link, {
          start() {
            started.resolve();
          },
        }),
    });
    cleanups.push(() => manager.close());
    const reading = manager.thread(F, new AbortController().signal);
    await started.promise;
    await manager.release(F);
    expect(await reading).toBeUndefined();
    expect(link.state).toBe('stopped');
    expect(await manager.thread(F, new AbortController().signal)).toBeUndefined();
  });

  test('an ended or failed stream cannot keep an old working view alive', async () => {
    const { subject: manager, links } = subject();
    const thread = await manager.thread(F, new AbortController().signal);
    await links[0]!.emit({ type: 'thread-status', threadId: binding.threadId, status: 'active', flags: [] });
    links[0]!.break();
    // The queued microtasks are the stream's notification, not elapsed wall time.
    await Promise.resolve();
    await Promise.resolve();
    expect(thread!.view().threads.get(binding.threadId)?.status).toBe('unknown');
    expect(links[0]?.state).toBe('stopped');
  });
});

import { expect, test } from 'bun:test';
import type { JsonValue } from '@ferretry/std';
import { type HeldObject, MemorySyncCache, type SyncCache } from '../../../src/sync/cache.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { FakeTransport, type FakeLink, ManualTimers, ManualWake } from './support.ts';

/** A cache shared by two tabs, with explicit gates rather than sleeps for slow I/O. */
class SharedCache implements SyncCache {
  readonly backing = new MemorySyncCache();
  readonly seen = new Set<string>();
  readonly waits: (() => void)[] = [];
  slowRead = false;
  failRead = false;
  slowWrite = false;
  failWrite = false;

  async load(daemon: string): Promise<readonly HeldObject[]> {
    const slow = this.slowRead;
    const fail = this.failRead;
    this.slowRead = this.failRead = false;
    const rows = structuredClone(await this.backing.load(daemon));
    if (slow) this.seen.add('slow read');
    if (slow)
      await new Promise<void>(resolve => {
        this.waits.push(resolve);
      });
    if (fail) {
      this.seen.add('failed read');
      throw new Error('invented cache read failure');
    }
    return rows;
  }

  async commit(
    daemon: string,
    rows: readonly HeldObject[],
    drop: readonly string[],
    keep?: ReadonlySet<string>,
  ): Promise<void> {
    const slow = this.slowWrite;
    const fail = this.failWrite;
    this.slowWrite = this.failWrite = false;
    if (slow) this.seen.add('slow write');
    if (slow)
      await new Promise<void>(resolve => {
        this.waits.push(resolve);
      });
    if (fail) {
      this.seen.add('failed write');
      throw new Error('invented cache write failure');
    }
    await this.backing.commit(daemon, rows, drop, keep);
  }

  wipe(daemon: string): Promise<void> {
    return this.backing.wipe(daemon);
  }

  release(): void {
    for (const finish of this.waits.splice(0)) finish();
  }
}

interface Document {
  generation: number;
  count: number;
}
const object = 'doc:shared';
const readable = (value: JsonValue): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  typeof value.generation === 'number' &&
  typeof value.count === 'number';
const ticks = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

async function exercise(seed: number): Promise<ReadonlySet<string>> {
  let state = seed >>> 0;
  const random = (max: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x1_0000_0000) * max);
  };
  const cache = new SharedCache();
  const daemon = { version: { epoch: 1, seq: 1 }, value: { generation: 0, count: 0 } as Document };
  let newestEpoch = 1;
  let rolledBack = false;
  const history = new Map<string, Document>([['1:1', { ...daemon.value }]]);
  const remember = (): void => {
    history.set(`${daemon.version.epoch}:${daemon.version.seq}`, { ...daemon.value });
  };
  const rebuild = (): void => {
    newestEpoch += 1;
    daemon.version = { epoch: newestEpoch, seq: 1 };
    rolledBack = false;
  };
  const errors: unknown[] = [];
  const jobs: Promise<void>[] = [];
  const observe = (job: Promise<void>): void => {
    jobs.push(
      job.catch(error => {
        errors.push(error);
      }),
    );
  };
  const unhandled = (error: unknown): void => {
    errors.push(error);
  };
  process.on('unhandledRejection', unhandled);
  const tabs = Array.from({ length: 2 }, () => {
    const wire = new FakeTransport();
    const timers = new ManualTimers();
    const wake = new ManualWake();
    const wipes = new Set<() => void>();
    const faults = { dial: '', send: false, close: false };
    const store = new SyncStore({
      daemonId: 'machine',
      cache,
      timers,
      wake,
      now: () => timers.now,
      random: () => 0.75,
      kinds: { doc: { requestIds: () => [], validate: readable } },
      wiped: listener => {
        wipes.add(listener);
        return () => {
          wipes.delete(listener);
        };
      },
      transport: {
        socket: (path, listeners) => {
          const dial = faults.dial;
          faults.dial = '';
          if (dial === 'throw') {
            cache.seen.add('throwing dial');
            throw new Error('invented dial failure');
          }
          const socket = wire.socket(path, listeners);
          if (dial === 'close') {
            cache.seen.add('early close');
            wire.last.drop('invented early close');
          }
          return {
            send: frame => {
              if (faults.send) {
                cache.seen.add('throwing send');
                faults.send = false;
                throw new Error('invented send failure');
              }
              socket.send(frame);
            },
            close: (code, reason) => {
              socket.close(code, reason);
              if (faults.close) {
                cache.seen.add('throwing close');
                faults.close = false;
                throw new Error('invented close failure');
              }
            },
          };
        },
      },
    });
    store.follow(object);
    return {
      store,
      wire,
      timers,
      wake,
      wipes,
      faults,
      running: true,
      opened: new Set<FakeLink>(),
      cursor: new Map<FakeLink, number>(),
      followed: new Set<FakeLink>(),
      inbox: [] as { link: FakeLink; frame: unknown }[],
    };
  });
  type Tab = (typeof tabs)[number];
  const snapshot = (): unknown => ({
    t: 'sync-reset',
    object,
    version: { ...daemon.version },
    snapshot: { ...daemon.value },
    more: false,
  });
  const collect = (tab: Tab): void => {
    for (const link of tab.wire.links) {
      if (link.closed.length > 0) continue;
      if (!tab.opened.has(link)) {
        tab.opened.add(link);
        link.open();
      }
      const cursor = tab.cursor.get(link) ?? 0;
      for (const text of link.sent.slice(cursor)) {
        const request = JSON.parse(text) as {
          t: string;
          objects: { id: string; from: 'none' | { epoch: number; seq: number } }[];
        };
        if (request.t === 'sync-unsubscribe') {
          tab.followed.delete(link);
          continue;
        }
        tab.followed.add(link);
        for (const asked of request.objects) {
          const idle =
            asked.from !== 'none' && asked.from.epoch === daemon.version.epoch && asked.from.seq === daemon.version.seq;
          tab.inbox.push({
            link,
            frame: idle ? { t: 'sync-idle', object, version: { ...daemon.version } } : snapshot(),
          });
        }
      }
      tab.cursor.set(link, link.sent.length);
    }
  };
  const deliver = (tab: Tab): void => {
    const next = tab.inbox.shift();
    if (next !== undefined) next.link.frame(next.frame);
  };
  const broadcast = (frame: unknown): void => {
    for (const tab of tabs)
      for (const link of tab.followed) if (link.closed.length === 0) tab.inbox.push({ link, frame });
  };
  const drop = (tab: Tab): void => {
    tab.wire.links.at(-1)?.drop('invented drop');
  };
  const mutate = (): void => {
    // A version names one immutable document. A divergent history after a rollback gets a fresh epoch.
    if (rolledBack) rebuild();
    daemon.version.seq += 1;
    daemon.value = { ...daemon.value, count: daemon.value.count + 1 };
    remember();
    broadcast({
      t: 'sync-change',
      object,
      version: { ...daemon.version },
      change: { op: 'patch', patch: [{ op: 'replace', path: '/count', value: daemon.value.count }] },
    });
  };
  const flush = (): void => {
    for (const tab of tabs) observe(tab.store.flush());
  };
  const settle = async (): Promise<void> => {
    cache.slowRead = cache.slowWrite = cache.failRead = cache.failWrite = false;
    cache.release();
    for (const tab of tabs) {
      tab.faults.dial = '';
      tab.faults.send = tab.faults.close = false;
      // Recovery establishes a fresh connection, so deliberately unreadable packets queued on the old one expire.
      drop(tab);
      if (!tab.running) {
        tab.running = true;
        observe(tab.store.start());
      }
      tab.store.retry();
      tab.wake.fire();
    }
    for (let round = 0; round < 20; round += 1) {
      cache.release();
      await ticks();
      for (const tab of tabs) {
        collect(tab);
        while (tab.inbox.length > 0) {
          deliver(tab);
          collect(tab);
        }
        tab.timers.advance(300);
      }
      flush();
    }
    cache.release();
    await Promise.all(jobs);
    const beforeIdle = await cache.backing.load('machine');
    if (beforeIdle.length > 0) expect(beforeIdle[0]).toMatchObject({ value: daemon.value, version: daemon.version });
    // Confirm the settled source once more: an idle refreshes a cache whose prior write failed.
    for (const tab of tabs) {
      tab.wake.fire();
      collect(tab);
      while (tab.inbox.length > 0) deliver(tab);
    }
    await ticks();
    for (const tab of tabs) await tab.store.flush();
    for (const tab of tabs) {
      expect(tab.store.get(object)).toMatchObject({ status: 'live', value: daemon.value, version: daemon.version });
      expect(tab.timers.pending).toBe(0);
    }
    const held = await cache.backing.load('machine');
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ value: daemon.value, version: daemon.version });
    expect(cache.waits).toHaveLength(0);
    expect(errors).toEqual([]);
  };
  try {
    // Only the read of the first start brings the copy into memory, so that is the one to be slow, and the one to fail.
    for (const [at, tab] of tabs.entries()) {
      cache.slowRead = at === 0;
      cache.failRead = at === 1;
      observe(tab.store.start());
    }
    await settle();
    for (let step = 0; step < 120; step += 1) {
      const tab = tabs[random(2)]!;
      const event = step < 15 ? step : random(15);
      switch (event) {
        case 0:
          mutate();
          break;
        case 1:
          drop(tab);
          break;
        case 2:
          rebuild();
          daemon.value = { ...daemon.value, count: random(100) };
          remember();
          broadcast(snapshot());
          break;
        case 3:
          for (const current of tabs) drop(current);
          daemon.version.seq = Math.max(0, daemon.version.seq - 2);
          daemon.value = {
            ...(history.get(`${daemon.version.epoch}:${daemon.version.seq}`) ?? {
              generation: daemon.value.generation,
              count: 0,
            }),
          };
          rolledBack = true;
          break;
        case 4:
          rebuild();
          daemon.value = { generation: daemon.value.generation + 1, count: 0 };
          remember();
          await cache.wipe('machine');
          for (const current of tabs) {
            for (const wipe of [...current.wipes]) wipe();
            expect(current.store.get(object)?.value).toBeUndefined();
            expect(current.store.echo.entries()).toEqual([]);
          }
          break;
        case 5:
          tab.running = false;
          observe(tab.store.stop());
          break;
        case 6:
          tab.running = true;
          observe(tab.store.start());
          break;
        case 7:
          observe(tab.store.stop());
          cache.slowRead = true;
          tab.running = true;
          observe(tab.store.start());
          break;
        case 8:
          observe(tab.store.stop());
          cache.failRead = true;
          tab.running = true;
          observe(tab.store.start());
          break;
        case 9:
          cache.slowWrite = true;
          mutate();
          flush();
          break;
        case 10:
          cache.failWrite = true;
          mutate();
          flush();
          break;
        case 11:
          tab.faults.dial = random(2) === 0 ? 'throw' : 'close';
          drop(tab);
          tab.wake.fire();
          break;
        case 12:
          broadcast({
            t: 'sync-reset',
            object,
            version: { ...daemon.version },
            snapshot: { futureShape: true },
            more: false,
          });
          break;
        case 13:
          tab.faults.send = true;
          tab.faults.close = true;
          tab.wake.fire();
          break;
        case 14:
          tab.store.echo.begin(`seed-${seed}-${step}`, 'send', object, 'invented pending text');
          cache.release();
          break;
      }
      await ticks();
      for (const current of tabs) collect(current);
      deliver(tabs[random(2)]!);
      tab.timers.advance(random(1200));
      if (random(4) === 0) cache.release();
      if (step % 30 === 29) await settle();
    }
    await settle();
  } finally {
    cache.release();
    for (const tab of tabs) {
      tab.faults.close = false;
      await tab.store.forget();
      expect(tab.timers.pending).toBe(0);
      expect(tab.wake.listeners.size).toBe(0);
    }
    await ticks();
    expect(errors).toEqual([]);
    process.removeListener('unhandledRejection', unhandled);
  }
  return cache.seen;
}

const seeds = [17, 100001, 90210, 0x12345678, 0xfedcba98];
const totalSeeds = Number(process.env.FY_SYNC_RANDOM_SEEDS ?? seeds.length);
test('two real stores converge through seeded transport and cache faults', async () => {
  const seen = new Set<string>();
  for (const seed of [
    ...seeds,
    ...Array.from({ length: Math.max(0, totalSeeds - seeds.length) }, (_, index) => index + 200000),
  ]) {
    try {
      for (const fault of await exercise(seed)) seen.add(fault);
    } catch (error) {
      throw new Error(`sync model seed ${seed}`, { cause: error });
    }
  }
  for (const fault of [
    'slow read',
    'failed read',
    'slow write',
    'failed write',
    'throwing dial',
    'early close',
    'throwing send',
    'throwing close',
  ])
    expect(seen).toContain(fault);
}, 120_000);

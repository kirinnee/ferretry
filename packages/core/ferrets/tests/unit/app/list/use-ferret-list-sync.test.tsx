/**
 * THE LIST FOLLOWS DEVICE SYNC: it opens from the copy this device holds, with its "as of" time, and follows every change
 * with no request; a document it cannot read keeps the rows and drops the link; a machine that says the object is gone,
 * or runs more ferrets than the window holds, is asked the way it always was.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { WithAppHooks } from '@ferretry/app/testing';
import { OVERFLOW_CALM_MS, SYNC_SLOW_MS, useFerretList } from '../../../../app/features/list/use-ferret-list.ts';
import { MAX_EXTRA } from '../../../../app/features/list/use-fleet-rows.ts';
import type { Timers } from '../../../../app/features/list/use-timed.ts';
import { RouterProvider, WithViewPlace } from '@ferretry/app/testing';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { type FakeSync, fakeSync, fleetDocument } from './fake-sync.ts';
import { type ListDaemon, listDaemon, summary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

/** A clock the test turns by hand. */
class Clock implements Timers {
  #next = 0;
  readonly #due = new Map<number, { at: number; run: () => void }>();
  #now = 0;
  after(ms: number, run: () => void): () => void {
    this.#next += 1;
    const key = this.#next;
    this.#due.set(key, { at: this.#now + ms, run });
    return () => this.#due.delete(key);
  }
  async advance(ms: number): Promise<void> {
    this.#now += ms;
    await interact(async () => {
      for (const [key, timer] of [...this.#due]) {
        if (timer.at > this.#now) continue;
        this.#due.delete(key);
        timer.run();
      }
    });
    await settle();
  }
}

type Read = ReturnType<typeof useFerretList>;
let latest: Read | undefined;
let renders = 0;

function Probe({
  daemon,
  wanted,
  clock,
}: {
  readonly daemon: ListDaemon;
  readonly wanted: readonly string[];
  readonly clock: Clock;
}) {
  const result = useFerretList(daemon.client, wanted, clock);
  latest = result;
  renders += 1;
  return <p data-kind={result.read.kind} />;
}

const ago = (n: number) => new Date(Date.parse('2026-10-16T12:00:00.000Z') - n * 1000).toISOString();
const F = (id: string, over: Record<string, unknown> = {}) =>
  summary(id, { state: 'working', stateAt: ago(10), ...over });

async function open(
  fake: FakeSync | undefined,
  daemon: ListDaemon,
  wanted: readonly string[] = [],
  clock = new Clock(),
): Promise<Clock> {
  window.history.pushState(null, '', '/d/alpha/ferrets');
  latest = undefined;
  renders = 0;
  mounted = await mount(
    <WithAppHooks provided={{}} sync={fake === undefined ? undefined : () => fake.sync}>
      <RouterProvider screens={[]}>
        <WithViewPlace place={{ daemon: 'alpha', machine: 'Laptop' } as never}>
          <Probe clock={clock} daemon={daemon} wanted={wanted} />
        </WithViewPlace>
      </RouterProvider>
    </WithAppHooks>,
  );
  await settle();
  return clock;
}

const rowsOf = (): readonly string[] =>
  latest?.read.kind === 'ready' ? latest.read.ferrets.map(ferret => ferret.id) : [];

describe('the list from Device Sync', () => {
  it('opens from the copy with its time, asks for nothing, and follows a change with no request', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1'), F('b-1')], { status: 'stale', asOf: 5000 });
    const daemon = listDaemon([]);
    await open(fake, daemon);
    expect(rowsOf()).toEqual(['a-1', 'b-1']);
    expect(latest?.read.kind === 'ready' && latest.read.heldAt).toBe(5000);
    expect(latest?.read.kind === 'ready' && latest.read.via).toBe('sync');
    expect(fake.acquired.count).toBe(1);
    expect(fake.followed).toEqual(['fleet:rows']);
    await interact(() => fake.setFleet([F('a-1'), F('b-1'), F('c-1')]));
    expect(rowsOf()).toEqual(['a-1', 'b-1', 'c-1']);
    expect(latest?.read.kind === 'ready' && latest.read.heldAt).toBeUndefined();
    expect(daemon.reads).toBe(0);
  });

  it('draws a skipped bad row out and keeps the others', async () => {
    const fake = fakeSync();
    fake.put('fleet:rows', { value: { ...fleetDocument([F('a-1')]), 'b-1': { nonsense: true } } as never });
    await open(fake, listDaemon([]));
    expect(rowsOf()).toEqual(['a-1']);
  });

  it('registers what it can read before it follows, and keeps the rows while the store asks again for a document it could not read', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')]);
    await open(fake, listDaemon([]));
    expect(fake.registered).toEqual(['fleet', 'ferret']);
    // The store keeps the last readable value as a copy, and asks for the document again from nothing.
    await interact(() => fake.put('fleet:rows', { status: 'unreadable', value: fleetDocument([F('a-1')]) as never }));
    expect(rowsOf()).toEqual(['a-1']);
    expect(fake.calls.fallBack).toBe(0);
  });

  it('reads the old way for this connection once the store says the list is unsupported, rows on screen until it answers', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')]);
    const daemon = listDaemon([F('old-1')]);
    await open(fake, daemon);
    await interact(() => fake.put('fleet:rows', { status: 'unsupported', value: fleetDocument([F('a-1')]) as never }));
    await settle();
    expect(fake.calls.fallBack).toBe(1);
    expect(rowsOf()).toEqual(['old-1']);
  });

  it('draws nothing of before once a wipe moves the generation or the store holds no value, and not for another store', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')], { generation: 0 });
    await open(fake, listDaemon([]));
    expect(rowsOf()).toEqual(['a-1']);
    await interact(() => fake.put('fleet:rows', { generation: 1, status: 'loading', value: undefined }));
    expect(latest?.read.kind).toBe('loading');
    // A late value of the old generation brings nothing back; the new one draws.
    await interact(() => fake.setFleet([F('b-1')], { generation: 1 }));
    expect(rowsOf()).toEqual(['b-1']);
    await interact(() => fake.setFleet([F('c-1')], { generation: 2 }));
    expect(rowsOf()).toEqual(['c-1']);
  });

  it('says the link is lost, or locked, beside the rows it still draws', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')], { status: 'stale', asOf: 5000 });
    await open(fake, listDaemon([]));
    for (const [link, expected] of [
      ['waiting', 'lost'],
      ['refused', 'lost'],
      ['locked', 'locked'],
      ['open', 'live'],
      ['connecting', 'live'],
    ] as const) {
      await interact(() => fake.setLink(link));
      expect(latest?.read.kind === 'ready' && latest.read.link).toBe(expected);
    }
    latest?.retry();
    latest?.press();
    expect(fake.calls.retry).toBe(2);
    latest?.unlock();
    expect(fake.calls.unlock).toBe(1);
  });

  it('shows nothing but a wait before the first document, and says so when it never comes (the old way is asked)', async () => {
    const fake = fakeSync();
    const daemon = listDaemon([F('old-1')]);
    const clock = await open(fake, daemon);
    expect(latest?.read.kind).toBe('loading');
    expect(daemon.reads).toBe(0);
    await clock.advance(SYNC_SLOW_MS);
    expect(daemon.reads).toBe(1);
    expect(rowsOf()).toEqual(['old-1']);
    expect(latest?.read.kind === 'ready' && latest.read.via).toBe('polled');
    await interact(() => fake.setFleet([F('new-1')]));
    expect(rowsOf()).toEqual(['new-1']);
  });

  it('asks the old way from the first render when there is no Device Sync, or its mode is polled', async () => {
    const daemon = listDaemon([F('old-1')]);
    await open(undefined, daemon);
    expect(rowsOf()).toEqual(['old-1']);
    expect(daemon.reads).toBe(1);
    const fake = fakeSync();
    fake.setMode('polled');
    fake.setFleet([F('sync-1')]);
    const other = listDaemon([F('old-2')]);
    await open(fake, other);
    expect(rowsOf()).toEqual(['old-2']);
    expect(fake.acquired.count).toBe(0);
    latest?.retry();
    await settle();
    expect(other.reads).toBe(2);
    latest?.reread();
    await settle();
    expect(other.reads).toBe(3);
  });

  it('asks the old way once the machine says the object is gone', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')]);
    const daemon = listDaemon([F('old-1')]);
    await open(fake, daemon);
    await interact(() => fake.put('fleet:rows', { status: 'gone', value: undefined }));
    await settle();
    expect(fake.calls.fallBack).toBe(1);
    expect(rowsOf()).toEqual(['old-1']);
  });

  it('a pin does not read again while the stream carries the change', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')]);
    const daemon = listDaemon([]);
    await open(fake, daemon);
    latest?.reread();
    await settle();
    expect(daemon.reads).toBe(0);
  });
});

describe('a window that leaves ferrets out', () => {
  const live = (n: number) => Array.from({ length: n }, (_, at) => F(`live-${at}`));

  it('follows a ferret it must show that the window left out, at most eight', async () => {
    const fake = fakeSync();
    fake.setFleet([...live(2), F('s-1', { state: 'stopped' })], { more: true });
    const ids = Array.from({ length: MAX_EXTRA + 3 }, (_, at) => `far-${at}`);
    await open(fake, listDaemon([]), ['live-0', ...ids]);
    expect(fake.followed.filter(id => id.startsWith('ferret:'))).toEqual(
      ids.slice(0, MAX_EXTRA).map(id => `ferret:${id}`),
    );
    await interact(() => fake.put('ferret:far-0', { value: F('far-0', { state: 'stopped' }) as never }));
    await interact(() => fake.put('ferret:far-1', { value: { nonsense: true } as never }));
    expect(rowsOf()).toEqual(['live-0', 'live-1', 's-1', 'far-0']);
  });

  it('follows none of them when the window is whole', async () => {
    const fake = fakeSync();
    fake.setFleet(live(2));
    await open(fake, listDaemon([]), ['far-0']);
    expect(fake.followed).toEqual(['fleet:rows']);
  });

  it('asks the old way when running ferrets may be missing, and trusts the window again only after a quiet minute', async () => {
    const fake = fakeSync();
    fake.setFleet(live(120), { more: true });
    const daemon = listDaemon(live(130));
    const clock = await open(fake, daemon);
    expect(latest?.read.kind === 'ready' && latest.read.via).toBe('polled');
    expect(rowsOf()).toHaveLength(130);
    expect(daemon.reads).toBe(1);
    await interact(() => fake.setFleet([...live(50), F('s-1', { state: 'stopped' })], { more: true }));
    await clock.advance(OVERFLOW_CALM_MS - 1);
    expect(latest?.read.kind === 'ready' && latest.read.via).toBe('polled');
    await clock.advance(1);
    expect(latest?.read.kind === 'ready' && latest.read.via).toBe('sync');
    expect(rowsOf()).toHaveLength(51);
    // A flap in the minute starts it over.
    await interact(() => fake.setFleet(live(120), { more: true }));
    await clock.advance(1);
    expect(latest?.read.kind === 'ready' && latest.read.via).toBe('polled');
  });

  it('keeps the rows on screen while the full list is read (never a wait in their place)', async () => {
    const fake = fakeSync();
    fake.setFleet(live(10));
    const daemon = listDaemon(live(130));
    let release: () => void = () => undefined;
    daemon.hold = new Promise<void>(resolve => {
      release = resolve;
    });
    await open(fake, daemon);
    expect(rowsOf()).toHaveLength(10);
    await interact(() => fake.setFleet(live(120), { more: true }));
    // The window no longer holds every running ferret: the full read has begun and has not answered, and the window's own rows
    // are drawn meanwhile (no wait, no list of ten that is older than the window).
    expect(latest?.read.kind).toBe('ready');
    expect(rowsOf()).toHaveLength(120);
    release();
    await settle();
    expect(rowsOf()).toHaveLength(130);
  });
});

describe('Retry goes to the source whose failure is on screen', () => {
  it('a list read from the stream retries the stream; a list read the old way retries that read', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')]);
    const daemon = listDaemon([F('b-1')]);
    await open(fake, daemon);
    latest?.press();
    expect(fake.calls.retry).toBe(1);
    expect(daemon.reads).toBe(0);
    // The stream was refused for good: the old read is the one on screen, and Retry reaches both it and the stream.
    await interact(() => fake.setMode('polled'));
    await settle();
    const reads = daemon.reads;
    latest?.press();
    await settle();
    expect(daemon.reads).toBe(reads + 1);
    expect(fake.calls.retry).toBe(2);
    latest?.retry();
    await settle();
    expect(daemon.reads).toBe(reads + 2);
    expect(fake.calls.retry).toBe(3);
  });

  it('a slow stream with nothing to draw retries the old read, not the stream', async () => {
    const fake = fakeSync();
    const daemon = listDaemon([F('old-1')]);
    daemon.failWith = new Error('the machine is away');
    const clock = await open(fake, daemon);
    await clock.advance(SYNC_SLOW_MS);
    expect(latest?.read.kind).toBe('failed');
    daemon.failWith = undefined;
    latest?.press();
    await settle();
    expect(fake.calls.retry).toBe(0);
    expect(rowsOf()).toEqual(['old-1']);
  });
});

describe('the old read after a sleep', () => {
  it('reads once when the page is back on screen or online, and not while it is hidden', async () => {
    const daemon = listDaemon([F('a-1')]);
    await open(undefined, daemon);
    const reads = daemon.reads;
    const hidden = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(daemon.reads).toBe(reads);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(daemon.reads).toBe(reads + 1);
    await interact(() => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(daemon.reads).toBe(reads + 2);
    if (hidden === undefined) delete (document as { visibilityState?: unknown }).visibilityState;
    else Object.defineProperty(document, 'visibilityState', hidden);
  });
});

describe('a screen of 300 ferrets', () => {
  it('draws once per change, and asks for nothing', async () => {
    const fake = fakeSync();
    const many = Array.from({ length: 300 }, (_, at) => F(`f-${at}`, { stateAt: ago(at + 10) }));
    fake.setFleet(many);
    const daemon = listDaemon([]);
    await open(fake, daemon);
    // The first change after mounting also settles the mount's own effects; every change after it is one render.
    await interact(() => fake.setFleet(many));
    const before = renders;
    for (let second = 1; second <= 5; second += 1) {
      const changed = many.map((ferret, at) =>
        at === second ? F(ferret.id, { state: 'idle', stateAt: ago(1) }) : ferret,
      );
      await interact(() => fake.setFleet(changed));
    }
    expect(renders - before).toBeLessThanOrEqual(5);
    expect(rowsOf()).toHaveLength(300);
    expect(daemon.reads).toBe(0);
  });
});

/** ONE THING READ AND KEPT TRUE: what the event stream could not say, because it was not open, is read when it opens. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { EventDef } from '@ferretry/kernel/contract';
import { useState } from 'react';
import { DaemonCallError } from '../../../src/client/transport.ts';
import { useLiveRead } from '../../../src/shared/use-live-read.ts';
import { ensureDom, interact, type Mounted, mount } from '../../../src/testing/index.ts';

ensureDom();

/** The waits before a read is asked again: they are run by hand. */
const AGAIN = [2_000, 5_000, 10_000, 30_000];
const waits = new Map<number, { readonly run: () => void; readonly ms: number }>();
const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
let mounted: Mounted | null = null;
let number = 0;
beforeEach(() => {
  waits.clear();
  globalThis.setTimeout = ((run: () => void, ms = 0, ...rest: never[]) => {
    if (!AGAIN.includes(ms)) return real.set(run, ms, ...rest);
    number += 1;
    waits.set(-number, { run, ms });
    return -number;
  }) as never;
  globalThis.clearTimeout = ((id: number) => void (waits.delete(id) || real.clear(id))) as never;
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.setTimeout = real.set;
  globalThis.clearTimeout = real.clear;
});
/** Runs what waits, and says how long each had to wait. */
const runWaits = async (): Promise<readonly number[]> => {
  const due = [...waits.values()];
  waits.clear();
  await interact(() => {
    for (const each of due) each.run();
  });
  return due.map(each => each.ms);
};

const EVENT = { name: 'made.up' } as unknown as EventDef;
/** A machine whose thing changes, and whose event stream opens and closes. */
const machine = (live: boolean) => {
  const world = { live, value: 'one', refuse: [] as unknown[], asked: 0 };
  const hears = new Set<(live: boolean) => void>();
  const events = new Set<() => void>();
  const client = {
    subscribe: (_event: EventDef, listener: () => void) => {
      events.add(listener);
      return () => void events.delete(listener);
    },
    feed: {
      isLive: () => world.live,
      subscribeLive: (listener: (live: boolean) => void) => {
        hears.add(listener);
        return () => void hears.delete(listener);
      },
    },
  };
  const go = (next: boolean): Promise<void> =>
    interact(() => {
      world.live = next;
      for (const listener of [...hears]) listener(next);
    });
  const read = async (_client: object, id: string): Promise<string> => {
    world.asked += 1;
    if (world.refuse.length > 0) throw world.refuse.shift();
    return `${id} ${world.value}`;
  };
  const Thing = ({ id }: { readonly id: string }) => {
    const { state } = useLiveRead(client, id, read, EVENT);
    return <p>{state.kind === 'ready' ? state.value : state.kind}</p>;
  };
  return { world, go, Thing, hears, events };
};

const died = () => new DaemonCallError(0, 'carrier_outage', 'the session closed', undefined, true);
const refused = (status: number) => new DaemonCallError(status, 'made_up', 'no');
const shows = (): string => mounted?.container.textContent ?? '';

describe('an event stream that was not open', () => {
  it('opens for the first time: what changed since the page read is read, once', async () => {
    const { world, go, Thing } = machine(false);
    mounted = await mount(<Thing id="bean" />);
    world.value = 'two';
    await go(true);
    expect([shows(), world.asked]).toEqual(['bean two', 2]);
  });

  it('comes back after a cut: what changed meanwhile is read, at every return', async () => {
    const { world, go, Thing } = machine(true);
    mounted = await mount(<Thing id="bean" />);
    for (const value of ['two', 'three']) {
      await go(false);
      world.value = value;
      expect(shows()).not.toBe(`bean ${value}`);
      await go(true);
      expect(shows()).toBe(`bean ${value}`);
    }
    expect(world.asked).toBe(3);
  });

  it('a page drawn while it is open reads once', async () => {
    const { world, Thing } = machine(true);
    mounted = await mount(<Thing id="bean" />);
    expect([shows(), world.asked]).toEqual(['bean one', 1]);
  });

  it('a page that is left hears and asks nothing any more', async () => {
    const { world, go, Thing, hears, events } = machine(true);
    mounted = await mount(<Thing id="bean" />);
    await mounted.unmount();
    mounted = null;
    await go(false);
    await go(true);
    expect([hears.size, events.size, world.asked]).toEqual([0, 0, 1]);
  });
});

describe('a read with no real answer', () => {
  it('leaves what stands there and is asked again, more and more slowly, until one comes', async () => {
    const { world, go, Thing } = machine(true);
    mounted = await mount(<Thing id="bean" />);
    await go(false);
    world.value = 'two';
    world.refuse = [died(), refused(503), refused(429), died(), died()];
    await go(true);
    const waited: number[] = [];
    while (waits.size > 0) {
      expect(shows()).toBe('bean one');
      waited.push(...(await runWaits()));
    }
    expect(waited).toEqual([2_000, 5_000, 10_000, 30_000, 30_000]);
    expect(shows()).toBe('bean two');
  });

  it('starts over with the short wait once an answer came', async () => {
    const { world, go, Thing } = machine(true);
    mounted = await mount(<Thing id="bean" />);
    for (const at of [1, 2]) {
      world.value = String(at);
      world.refuse = [died()];
      await go(false);
      await go(true);
      expect(await runWaits()).toEqual([2_000]);
      expect(shows()).toBe(`bean ${at}`);
    }
  });

  it('is said when nothing stands there yet, and is still asked again', async () => {
    const { world, Thing } = machine(true);
    world.refuse = [died()];
    mounted = await mount(<Thing id="bean" />);
    expect(shows()).toBe('failed');
    await runWaits();
    expect(shows()).toBe('bean one');
  });

  it('never leaves the thing of another one there', async () => {
    const { world, Thing } = machine(true);
    let turn: (id: string) => void = () => undefined;
    const Page = () => {
      const [id, setId] = useState('bean');
      turn = setId;
      return <Thing id={id} />;
    };
    mounted = await mount(<Page />);
    world.refuse = [died()];
    await interact(() => turn('leaf'));
    expect(shows()).toBe('failed');
  });

  it('is not asked again once the page is left', async () => {
    const { world, Thing } = machine(true);
    world.refuse = [died()];
    mounted = await mount(<Thing id="bean" />);
    expect(waits.size).toBe(1);
    await mounted.unmount();
    mounted = null;
    expect([waits.size, world.asked]).toEqual([0, 1]);
  });
});

describe('a real refusal', () => {
  for (const [status, says] of [
    [401, 'failed'],
    [403, 'failed'],
    [404, 'gone'],
  ] as const)
    it(`${status} clears what stood there, and is not asked again by itself`, async () => {
      const { world, go, Thing } = machine(true);
      mounted = await mount(<Thing id="bean" />);
      world.refuse = [refused(status)];
      await go(false);
      await go(true);
      expect([shows(), waits.size]).toEqual([says, 0]);
    });
});

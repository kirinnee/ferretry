/**
 * `useReread` (cause 4 of "new runtimes show at once"): a screen that read its list once reads it again, in the background, when the
 * machine says it moved. One row for each rule. Every name is invented.
 */
import { describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { type EventDef, defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { type RereadClient, useReread, whenEvent } from '../../../src/hooks/use-reread.ts';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { interact, mount } from '../../support/dom.ts';

const Moved = defineEvent('test.moved', z.strictObject({ n: z.number() }));
const Other = defineEvent('test.other', z.strictObject({}));

/** A client with a feed we can speak into, and a count of the subscriptions held right now. */
const feed = () => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let subscribed = 0;
  const client: RereadClient = {
    subscribe: ((event: EventDef<string, unknown>, listener: (payload: unknown) => void) => {
      const set = listeners.get(event.name) ?? new Set();
      set.add(listener);
      listeners.set(event.name, set);
      subscribed += 1;
      return () => {
        set.delete(listener);
        subscribed -= 1;
      };
    }) as never,
  };
  return {
    client,
    say: (name: string, payload: unknown) => {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    },
    held: () => subscribed,
  };
};

const place = (online: boolean): ViewPlace => ({
  daemon: 'd1',
  machine: 'laptop',
  online,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: act => act(),
});

describe('useReread', () => {
  test('reads again on an event, in the background (quiet), and an event it keeps out reads nothing', async () => {
    const f = feed();
    const calls: unknown[] = [];
    function Screen() {
      useReread(f.client, [whenEvent(Moved, payload => payload.n > 0)], async call => void calls.push(call));
      return null;
    }
    const view = await mount(<Screen />);
    await interact(async () => f.say('test.moved', { n: 0 }));
    expect(calls).toEqual([]);
    await interact(async () => f.say('test.moved', { n: 1 }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ quiet: true });
    await view.unmount();
  });

  test('events that come while a read is on its way are ONE more read, never ten and never none', async () => {
    const f = feed();
    let release: () => void = () => undefined;
    let started = 0;
    function Screen() {
      useReread(f.client, [whenEvent(Moved)], () => {
        started += 1;
        return new Promise<void>(resolve => {
          release = resolve;
        });
      });
      return null;
    }
    const view = await mount(<Screen />);
    await interact(async () => f.say('test.moved', { n: 1 }));
    expect(started).toBe(1);
    await interact(async () => {
      for (let each = 0; each < 10; each += 1) f.say('test.moved', { n: each });
    });
    expect(started).toBe(1);
    await interact(async () => release());
    expect(started).toBe(2);
    await interact(async () => release());
    expect(started).toBe(2);
    await view.unmount();
  });

  test('a read that fails says nothing and leaves the screen as it is; the next event reads again', async () => {
    const f = feed();
    let reads = 0;
    function Screen() {
      useReread(f.client, [whenEvent(Moved)], async () => {
        reads += 1;
        throw new Error('no answer');
      });
      return null;
    }
    const view = await mount(<Screen />);
    await interact(async () => f.say('test.moved', { n: 1 }));
    await interact(async () => f.say('test.moved', { n: 2 }));
    expect(reads).toBe(2);
    await view.unmount();
  });

  test('ten renders with a new list of events every time are ONE subscription', async () => {
    const f = feed();
    let bump: () => void = () => undefined;
    function Screen() {
      const [, setN] = useState(0);
      bump = () => setN(n => n + 1);
      useReread(f.client, [whenEvent(Moved), whenEvent(Other)], async () => undefined);
      return null;
    }
    const view = await mount(<Screen />);
    for (let each = 0; each < 10; each += 1) await interact(async () => bump());
    expect(f.held()).toBe(2);
    await view.unmount();
    expect(f.held()).toBe(0);
  });

  test('reads again when the computer comes back: the feed has no memory of what moved while it was down', async () => {
    const f = feed();
    let reads = 0;
    let set: (online: boolean) => void = () => undefined;
    function Listener() {
      useReread(f.client, [whenEvent(Moved)], async () => {
        reads += 1;
      });
      return null;
    }
    function Place() {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={place(online)}>
          <Listener />
        </WithViewPlace>
      );
    }
    const view = await mount(<Place />);
    expect(reads).toBe(0);
    await interact(async () => set(false));
    expect(reads).toBe(0);
    await interact(async () => set(true));
    expect(reads).toBe(1);
    await view.unmount();
  });

  test('the read of a computer the screen has left is ended: its signal is aborted when the client changes or the screen closes', async () => {
    const first = feed();
    const second = feed();
    const signals: AbortSignal[] = [];
    let release: () => void = () => undefined;
    let swap: () => void = () => undefined;
    function Screen() {
      const [which, setWhich] = useState<'a' | 'b'>('a');
      swap = () => setWhich('b');
      useReread((which === 'a' ? first : second).client, [whenEvent(Moved)], call => {
        signals.push(call.signal);
        return new Promise<void>(resolve => {
          release = resolve;
        });
      });
      return null;
    }
    const view = await mount(<Screen />);
    await interact(async () => first.say('test.moved', { n: 1 }));
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    // The page goes to another computer while that read is still on its way.
    await interact(async () => swap());
    expect(signals[0]?.aborted).toBe(true);
    await interact(async () => release());
    // The new computer's read gets a signal of its own, alive.
    await interact(async () => second.say('test.moved', { n: 2 }));
    expect(signals.at(-1)?.aborted).toBe(false);
    await view.unmount();
    expect(signals.at(-1)?.aborted).toBe(true);
  });

  test('a client with no feed hears nothing and breaks nothing', async () => {
    let reads = 0;
    function Screen() {
      useReread({}, [whenEvent(Moved)], async () => {
        reads += 1;
      });
      return null;
    }
    const view = await mount(<Screen />);
    expect(reads).toBe(0);
    await view.unmount();
  });
});

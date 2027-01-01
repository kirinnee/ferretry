import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { DeviceSync, ObjectView } from '@ferretry/app';
import { ensureDom, installManualClock, interact, type Mounted, mount, RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { keepChatsReady, READY_CHATS, ReadyChatsHost } from '../../../../app/chat/ready-chats.ts';

/** Which chats of a machine are followed before they are opened, in which order, and when they are let go (`ready-chats.ts`). */

ensureDom();

type Status = ObjectView['status'];
let views: Map<string, { status: Status; value?: unknown }>;
let followed: string[];
let listeners: Set<() => void>;
let connection: 'connecting' | 'live' | 'offline';
let held: number;
let full: number;

beforeEach(() => {
  views = new Map();
  followed = [];
  listeners = new Set();
  connection = 'live';
  held = 0;
  full = 64;
});

const sync = {
  mode: () => 'sync',
  register: () => undefined,
  acquire: () => {
    held += 1;
    return () => {
      held -= 1;
    };
  },
  store: {
    get: (id: string) => views.get(id),
    connection: () => connection,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    follow: (id: string) => {
      if (followed.length >= full) throw new RangeError('a device follows at most so many objects at once');
      followed.push(id);
      if (!views.has(id)) views.set(id, { status: 'loading' });
      return () => {
        followed.splice(followed.indexOf(id), 1);
      };
    },
  },
} as unknown as DeviceSync;

const say = (id: string, status: Status, value?: unknown): void => {
  views.set(id, { status, value });
  for (const listener of [...listeners]) listener();
};
const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const row = (name: string, minute: number, more: object = {}) => ({
  name,
  state: 'idle',
  stateAt: at(minute),
  folder: '/work',
  mode: 'interactive',
  ...more,
});
const list = (rows: Record<string, object>): void => say('fleet:rows', 'live', rows);
const chats = (): string[] => followed.filter(id => id !== 'fleet:rows').map(id => id.slice('conversation:'.length));
/** The machine answers what was asked for, until nothing more is. */
const answerAll = (): void => {
  for (let loading = true; loading; ) {
    loading = false;
    for (const id of [...followed]) {
      if (views.get(id)?.status !== 'loading') continue;
      loading = true;
      say(id, 'live', []);
    }
  }
};
const many = (count: number): Record<string, object> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}`, row(`ferret${index}`, index)]));

describe('the chats kept ready', () => {
  it('are asked for one after the other, the one that moved last first', () => {
    keepChatsReady(sync);
    list({ old: row('ada', 1), new: row('bea', 9), mid: row('cid', 5) });
    expect(chats()).toEqual(['new']);
    say('conversation:new', 'live', []);
    expect(chats()).toEqual(['new', 'mid']);
    answerAll();
    expect(chats()).toEqual(['new', 'mid', 'old']);
  });

  it('are those of ferrets a person talks with that run: none that works by itself, none that ended', () => {
    keepChatsReady(sync);
    list({
      own: row('ada', 1),
      auto: row('bea', 9, { mode: 'auto' }),
      unsaid: row('cid', 8, { mode: undefined }),
      ended: row('dan', 7, { state: 'stopped' }),
    });
    answerAll();
    expect(chats()).toEqual(['own']);
  });

  it('are a few and no more, however many ferrets there are', () => {
    keepChatsReady(sync);
    list(many(40));
    answerAll();
    expect(chats()).toEqual(Array.from({ length: READY_CHATS }, (_, index) => `f${39 - index}`));
  });

  it('do not change places by turns: one is let go when it has ended, or when many are newer', () => {
    keepChatsReady(sync);
    list(many(READY_CHATS));
    answerAll();
    const before = chats();
    // One more than fit, and newer than all: nobody is sent away for it.
    list({ ...many(READY_CHATS), late: row('zed', 59) });
    answerAll();
    expect(chats()).toEqual(before);
    list({ ...many(READY_CHATS), late: row('zed', 59), f0: row('ferret0', 0, { state: 'stopped' }) });
    answerAll();
    expect(chats()).not.toContain('f0');
    expect(chats()).toContain('late');
    list(many(40));
    answerAll();
    expect(chats()).not.toContain('f1');
    expect(chats()).toHaveLength(READY_CHATS);
  });

  it('a chat the machine does not have is an answer too, and the next one is asked for', () => {
    keepChatsReady(sync);
    list({ a: row('ada', 9), b: row('bea', 1) });
    say('conversation:a', 'gone');
    expect(chats()).toEqual(['a', 'b']);
  });

  it('nothing is asked for while the connection is down', () => {
    connection = 'offline';
    keepChatsReady(sync);
    list({ a: row('ada', 9) });
    expect(chats()).toEqual([]);
    connection = 'live';
    say('fleet:rows', 'live', views.get('fleet:rows')?.value);
    expect(chats()).toEqual(['a']);
  });

  it('a device that follows all it may keeps what is on screen, and nothing breaks', () => {
    full = 1;
    keepChatsReady(sync);
    expect(() => list({ a: row('ada', 9) })).not.toThrow();
    expect(chats()).toEqual([]);
  });

  it('a list that cannot be read keeps none, and one bad row costs only itself', () => {
    keepChatsReady(sync);
    say('fleet:rows', 'live', 'no list');
    expect(chats()).toEqual([]);
    list({ bad: { name: 7 }, a: row('ada', 9) });
    expect(chats()).toEqual(['a']);
  });

  it('are all let go at the end, and the connection with them', () => {
    const stop = keepChatsReady(sync);
    list(many(3));
    answerAll();
    expect(held).toBe(1);
    stop();
    expect(followed).toEqual([]);
    expect(listeners.size).toBe(0);
    expect(held).toBe(0);
  });
});

describe('where they are kept', () => {
  let clock: ReturnType<typeof installManualClock>;
  let mounted: Mounted | undefined;
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
    clock.restore();
    Reflect.deleteProperty(navigator, 'connection');
    history.replaceState(null, '', '/');
  });
  const open = async (path: string): Promise<void> => {
    history.replaceState(null, '', path);
    mounted = await mount(
      <RouterProvider>
        <WithAppHooks provided={{}} sync={() => sync}>
          <ReadyChatsHost daemon="one" client={{} as PluginClient} />
        </WithAppHooks>
      </RouterProvider>,
    );
  };
  // The quiet moment: the page has settled, and then its longest wait for an idle browser.
  const quiet = async (): Promise<void> => await interact(() => clock.advance(10_000));

  it('on the machine a page shows, from a quiet moment on, and no longer than the page stands', async () => {
    await open('/d/one');
    expect(followed).toEqual([]);
    await quiet();
    expect(followed).toEqual(['fleet:rows']);
    await mounted?.unmount();
    mounted = undefined;
    expect(followed).toEqual([]);
  });

  it('not on another machine this device is paired with', async () => {
    await open('/d/two');
    await quiet();
    expect(followed).toEqual([]);
  });

  it('not for somebody who asked their browser to save data', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    await open('/d/one');
    await quiet();
    expect(followed).toEqual([]);
  });
});

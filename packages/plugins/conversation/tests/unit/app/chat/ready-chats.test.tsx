import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type DeviceSync, type ObjectView, useRouter } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type Mounted,
  mount,
  RouterProvider,
  WithAppHooks,
} from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { keepChatsReady, OPENED_CHATS, READY_CHATS, ReadyChatsHost } from '../../../../app/chat/ready-chats.ts';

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
    awaited: (id: string) => followed.includes(id) && ['loading', 'stale'].includes(views.get(id)?.status ?? ''),
    connection: () => connection,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    follow: (id: string) => {
      if (followed.length >= full) throw new RangeError('a device follows at most so many objects at once');
      followed.push(id);
      if (!views.has(id)) views.set(id, { status: 'loading' });
      // As the store does: what was gone is asked for anew, and it says so before the call returns.
      if (views.get(id)?.status === 'gone') say(id, 'loading');
      return () => {
        followed.splice(followed.indexOf(id), 1);
        // As the store does: what nobody follows is kept, and is no longer what the machine has now.
        const view = views.get(id);
        if (!followed.includes(id) && view?.status === 'live') views.set(id, { ...view, status: 'stale' });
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
      if (!['loading', 'stale'].includes(views.get(id)?.status ?? '')) continue;
      loading = true;
      say(id, 'live', views.get(id)?.value ?? []);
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

  it('a chat that was opened before is among them, however many others write all the time', () => {
    let opened: readonly string[] = [];
    keepChatsReady(sync, () => opened);
    list(many(40));
    answerAll();
    expect(chats()).not.toContain('f3');
    // It is opened: the one that matters least makes room, and no other is touched.
    opened = ['f3'];
    list(many(40));
    answerAll();
    expect(chats()).toEqual(['f39', 'f38', 'f37', 'f36', 'f35', 'f3']);
    // All the others move again and again.
    list(
      Object.fromEntries(
        Object.entries(many(40)).map(([id, each], at) => [id, id === 'f3' ? each : row(id, 50 + (at % 9))]),
      ),
    );
    answerAll();
    expect(chats()).toContain('f3');
    expect(chats()).toHaveLength(READY_CHATS);
  });

  it('a chat that was opened and whose ferret has ended takes no place', () => {
    keepChatsReady(sync, () => ['f3']);
    list({ ...many(40), f3: row('ferret3', 3, { state: 'stopped' }) });
    answerAll();
    expect(chats()).toEqual(Array.from({ length: READY_CHATS }, (_, index) => `f${39 - index}`));
  });

  it('a chat the machine does not have is an answer too, and the next one is asked for', () => {
    keepChatsReady(sync);
    list({ a: row('ada', 9), b: row('bea', 1) });
    say('conversation:a', 'gone');
    expect(chats()).toEqual(['a', 'b']);
  });

  it('a chat that was gone is asked for anew, once, and is let go as one', () => {
    const rows = { a: row('ada', 9), b: row('bea', 1) };
    const stop = keepChatsReady(sync);
    list(rows);
    say('conversation:a', 'gone');
    stop();
    const end = keepChatsReady(sync);
    expect(chats()).toEqual(['a']);
    end();
    expect(chats()).toEqual([]);
  });

  it('a held chat with nothing new, one that cannot be read and one that ended meanwhile each give the word to the next', () => {
    for (const id of ['f2', 'f1', 'f0']) views.set(`conversation:${id}`, { status: 'stale', value: [] });
    keepChatsReady(sync);
    list(many(4));
    say('conversation:f3', 'live', []);
    expect(chats()).toEqual(['f3', 'f2']);
    say('conversation:f2', 'live', []);
    expect(chats()).toEqual(['f3', 'f2', 'f1']);
    say('conversation:f1', 'unreadable');
    expect(chats()).toEqual(['f3', 'f2', 'f1', 'f0']);
    list({ ...many(4), next: row('next', 0) });
    expect(chats()).not.toContain('next');
    say('conversation:f0', 'gone');
    expect(chats()).toContain('next');
  });

  it('the connection drops in the middle: once it is back the others are asked for, when what was asked before is there', () => {
    keepChatsReady(sync);
    list(many(3));
    say('conversation:f2', 'live', []);
    expect(chats()).toEqual(['f2', 'f1']);
    connection = 'offline';
    say('conversation:f2', 'stale', []);
    connection = 'live';
    say('conversation:f1', 'live', []);
    expect(chats()).toEqual(['f2', 'f1']);
    say('conversation:f2', 'live', []);
    expect(chats()).toEqual(['f2', 'f1', 'f0']);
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

const CHAT = { plugin: 'conversation', id: 'chat', path: 'ferrets/:ferret/chat', label: 'Chat' } as const;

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
    Reflect.deleteProperty(document, 'visibilityState');
    history.replaceState(null, '', '/');
  });
  let step: (to: string) => void;
  /** A press on a link of the app. */
  function Step(): null {
    step = useRouter().navigate;
    return null;
  }
  const open = async (path: string): Promise<void> => {
    history.replaceState(null, '', path);
    mounted = await mount(
      <RouterProvider screens={[CHAT]}>
        <WithAppHooks provided={{}} sync={() => sync}>
          <Step />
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

  it('first the chats that were opened on this page, the last one first, and a few of them only', async () => {
    await open('/d/one');
    for (const id of ['f1', 'f2', 'f3', 'f4', 'f5']) await interact(() => step(`/d/one/ferrets/${id}/chat`));
    await quiet();
    await interact(() => list(many(40)));
    await interact(answerAll);
    expect(chats().slice(0, OPENED_CHATS)).toEqual(['f5', 'f4', 'f3', 'f2']);
    expect(chats().slice(OPENED_CHATS)).toEqual(['f39', 'f38']);
  });

  const turned = (to: 'hidden' | 'visible') =>
    interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: to });
      document.dispatchEvent(new Event('visibilitychange'));
    });

  it('none while nobody sees the page, and the same ones again at once when somebody does', async () => {
    await open('/d/one/ferrets/f2/chat');
    // The open chat is followed by its own page, whatever happens here.
    const leave = sync.store.follow('conversation:f2');
    await quiet();
    await interact(() => list(many(40)));
    await interact(answerAll);
    const before = chats();
    expect(before).toHaveLength(READY_CHATS + 1);
    await turned('hidden');
    expect(followed).toEqual(['conversation:f2']);
    await turned('visible');
    await interact(answerAll);
    expect(chats()).toEqual(before);
    leave();
  });

  it('seen again, one after the other: the chat pressed then waits behind one other at most, and the rest wait for it', async () => {
    await open('/d/one/ferrets/f2/chat');
    const leave = sync.store.follow('conversation:f2');
    say('conversation:f2', 'live', []);
    await quiet();
    await interact(() => list(many(40)));
    await interact(answerAll);
    await turned('hidden');
    await turned('visible');
    // Twice the chat on screen (its page, and this), and one more whose news are on their way.
    expect(chats()).toEqual(['f2', 'f2', 'f39']);
    await interact(() => step('/d/one/ferrets/f36/chat'));
    const pressed = sync.store.follow('conversation:f36');
    await interact(() => say('conversation:f39', 'live', []));
    await interact(() => say('fleet:rows', 'live', many(40)));
    // Its page asked for it, and nothing is asked for beside it.
    expect(chats()).toEqual(['f2', 'f2', 'f39', 'f36']);
    await interact(() => say('conversation:f36', 'live', []));
    expect(chats()).toEqual(['f2', 'f2', 'f39', 'f36', 'f36', 'f38']);
    pressed();
    leave();
  });

  it('a chat on screen that is never kept ready goes first too: nothing is asked for beside it', async () => {
    await open('/d/one');
    await quiet();
    await interact(() => list({ ...many(3), helper: row('helper', 1, { mode: 'auto' }) }));
    expect(chats()).toEqual(['f2']);
    await interact(() => step('/d/one/ferrets/helper/chat'));
    const leave = sync.store.follow('conversation:helper');
    await interact(() => say('conversation:f2', 'live', []));
    expect(chats()).toEqual(['f2', 'helper']);
    await interact(() => say('conversation:helper', 'live', []));
    expect(chats()).toEqual(['f2', 'helper', 'f1']);
    // Left while its news are on their way: it holds nobody up.
    views.set('conversation:helper', { status: 'stale' });
    leave();
    await interact(() => say('conversation:f1', 'live', []));
    expect(chats()).toEqual(['f2', 'f1', 'f0']);
  });

  it('hidden and seen again quickly, twice: each chat is followed once, and none is left out', async () => {
    await open('/d/one');
    await quiet();
    await interact(() => list(many(40)));
    await interact(answerAll);
    const before = chats();
    for (let time = 0; time < 2; time += 1) {
      await turned('hidden');
      await turned('visible');
      expect(chats()).toEqual(before.slice(0, 1));
    }
    await interact(answerAll);
    expect(chats()).toEqual(before);
  });

  it('a page that is hidden before its quiet moment begins nothing until it is seen', async () => {
    await open('/d/one');
    await turned('hidden');
    await quiet();
    expect(followed).toEqual([]);
    await turned('visible');
    expect(followed).toEqual(['fleet:rows']);
  });

  it('a row of the list that did not change is read once', async () => {
    let reads = 0;
    const counted = new Proxy(row('ada', 9), {
      get: (target, key, self) => {
        if (key === 'stateAt') reads += 1;
        return Reflect.get(target, key, self);
      },
    });
    keepChatsReady(sync);
    list({ a: counted });
    const first = reads;
    for (let minute = 0; minute < 9; minute += 1) list({ a: counted, b: row('bea', minute) });
    expect(reads).toBe(first);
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

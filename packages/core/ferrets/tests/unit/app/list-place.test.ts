import { describe, expect, it } from 'bun:test';
import { ScrollMemory, type ScrollMemoryStorage } from '@ferretry/app';
import { ferretOfChatKey, putBack, rowOutOfSight } from '../../../app/features/list/use-list-place.ts';

const store = (): ScrollMemoryStorage => {
  const items = new Map<string, string>();
  return {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: key => void items.delete(key),
  };
};

describe('the phone ferret list place', () => {
  it('keeps one number per machine and reads it back', () => {
    const memory = new ScrollMemory(store());
    expect(memory.list('ws')).toBeNull();
    memory.rememberList('ws', 1320);
    memory.rememberList('other', 40);
    expect(memory.list('ws')).toBe(1320);
    expect(memory.list('other')).toBe(40);
  });

  it('never keeps a negative number', () => {
    const memory = new ScrollMemory(store());
    memory.rememberList('ws', -5);
    expect(memory.list('ws')).toBe(0);
  });

  it('names the last chat only when it was left AFTER the list was', () => {
    const memory = new ScrollMemory(store());
    expect(memory.chatAfterList('ws')).toBeNull();
    memory.rememberChat('["ws","fx12"]', { top: 0, atLatest: true });
    expect(memory.chatAfterList('ws')).toBe('["ws","fx12"]'); // a chat and no list number yet
    memory.rememberList('ws', 900);
    expect(memory.chatAfterList('ws')).toBeNull(); // the list was written after the chat: the chat is old news
    memory.rememberChat('["ws","fx28"]', { top: 3, atLatest: false });
    expect(memory.chatAfterList('ws')).toBe('["ws","fx28"]');
    memory.rememberList('ws', 1000);
    expect(memory.chatAfterList('ws')).toBeNull(); // scrolled elsewhere since
  });

  it('reads a ferret from a chat key of this machine only, and never throws', () => {
    expect(ferretOfChatKey('["ws","fx28"]', 'ws')).toBe('fx28');
    expect(ferretOfChatKey('["ws","fx28","files"]', 'ws')).toBe('fx28');
    expect(ferretOfChatKey('["other","fx28"]', 'ws')).toBeNull();
    expect(ferretOfChatKey('not json', 'ws')).toBeNull();
    expect(ferretOfChatKey('{"a":1}', 'ws')).toBeNull();
    expect(ferretOfChatKey(null, 'ws')).toBeNull();
  });

  it('counts a row half in the window as in sight', () => {
    const view = { top: 100, bottom: 700 };
    expect(rowOutOfSight({ top: 50, bottom: 120 }, view)).toBe(false);
    expect(rowOutOfSight({ top: 680, bottom: 740 }, view)).toBe(false);
    expect(rowOutOfSight({ top: 20, bottom: 100 }, view)).toBe(true);
    expect(rowOutOfSight({ top: 700, bottom: 760 }, view)).toBe(true);
  });
});

/** A list as the put-back sees it: a box, some rows, no real layout. */
let ferretRow = { top: 900, bottom: 944, height: 44 };
const fakeList = (overflow: { scrollHeight: number; clientHeight: number }) => {
  const listeners = new Map<string, () => void>();
  const element = {
    scrollTop: 0,
    ...overflow,
    style: { overflowAnchor: '' },
    querySelector: (selector: string) => {
      if (!selector.includes('data-sbar-session')) return null;
      // The named ferret's row sits far below the window; any other row is just "a row".
      return selector.includes('=') ? { getBoundingClientRect: () => ferretRow } : {};
    },
    getBoundingClientRect: () => ({ top: 0, bottom: overflow.clientHeight, height: overflow.clientHeight }),
    addEventListener: (type: string, listener: () => void) => void listeners.set(type, listener),
    removeEventListener: (type: string) => void listeners.delete(type),
  };
  return { element: element as unknown as HTMLElement, raw: element, listeners };
};
/** An `observe` that hands the put-back's own `changed` to the test, and watches nothing real. */
const watcher =
  (take: (changed: () => void) => void) =>
  (_: HTMLElement, changed: () => void): (() => void) => {
    take(changed);
    return () => {};
  };
/** A clock moved by hand: nothing waits for real time, so a loaded machine cannot change what a case sees. */
const handClock = () => {
  let now = 0;
  let next = 0;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    after: (run: () => void, ms: number): number => {
      next += 1;
      due.set(next, { at: now + ms, run });
      return next;
    },
    cancel: (handle: unknown): void => void due.delete(handle as number),
    advance: (ms: number): void => {
      const until = now + ms;
      for (;;) {
        const soonest = [...due.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (soonest === undefined) break;
        due.delete(soonest[0]);
        now = Math.max(now, soonest[1].at);
        soonest[1].run();
      }
      now = until;
    },
  };
};

describe('the put-back', () => {
  it('lands a list that got shorter at its foot at once, and follows it while it grows', () => {
    const { element, raw } = fakeList({ scrollHeight: 900, clientHeight: 600 });
    let changed = (): void => {};
    const stop = putBack(element, 1320, null, {
      observe: watcher(call => {
        changed = call;
      }),
    });
    expect(raw.scrollTop).toBe(300); // the nearest place there is, no wait
    raw.scrollHeight = 2006;
    changed();
    expect(raw.scrollTop).toBe(1320); // the list grew: the number is reachable now
    stop();
  });

  it('ends after its patience even when the list keeps changing', () => {
    const { element, raw } = fakeList({ scrollHeight: 2006, clientHeight: 686 });
    const clock = handClock();
    let changed = (): void => {};
    putBack(element, 500, null, {
      patienceMs: 4000,
      quietMs: 500,
      clock,
      observe: watcher(call => {
        changed = call;
      }),
    });
    for (let at = 0; at < 39; at += 1) {
      changed(); // a busy list: a change every 100 ms keeps the quiet timer from ever firing
      clock.advance(100);
    }
    raw.scrollTop = 0;
    changed();
    expect(raw.scrollTop).toBe(500); // still holding at 3.9 s
    clock.advance(200); // 4.1 s: the patience is over
    raw.scrollTop = 0; // the reader moved it with no touch or key
    changed();
    expect(raw.scrollTop).toBe(0); // it let go
  });

  it("ends at the reader's own touch", () => {
    const { element, raw, listeners } = fakeList({ scrollHeight: 2006, clientHeight: 686 });
    let changed = (): void => {};
    putBack(element, 500, null, {
      observe: watcher(call => {
        changed = call;
      }),
    });
    listeners.get('touchstart')?.();
    raw.scrollTop = 0;
    changed();
    expect(raw.scrollTop).toBe(0);
  });

  it('ends at a tap anywhere on the list page, such as the Mine / All / Agents buttons beside the box', () => {
    const { element, raw } = fakeList({ scrollHeight: 2006, clientHeight: 686 });
    const beside = fakeList({ scrollHeight: 0, clientHeight: 0 });
    let changed = (): void => {};
    putBack(element, 500, null, {
      page: beside.element,
      observe: watcher(call => {
        changed = call;
      }),
    });
    expect(beside.listeners.has('pointerdown')).toBe(true);
    beside.listeners.get('pointerdown')?.();
    raw.scrollTop = 0;
    changed();
    expect(raw.scrollTop).toBe(0);
  });

  it('is not ended by a quiet moment while the list is still too short for the number', () => {
    const { element, raw } = fakeList({ scrollHeight: 900, clientHeight: 600 });
    const clock = handClock();
    let changed = (): void => {};
    const ends: string[] = [];
    putBack(element, 1320, null, {
      quietMs: 500,
      patienceMs: 4000,
      clock,
      onEnd: reason => void ends.push(reason),
      observe: watcher(call => {
        changed = call;
      }),
    });
    expect(raw.scrollTop).toBe(300);
    clock.advance(1800); // rows come in two pieces, far more than a quiet moment apart
    raw.scrollHeight = 2006;
    changed();
    expect(raw.scrollTop).toBe(1320);
    expect(ends).toEqual([]); // nothing ended it while the list was too short
    clock.advance(500);
    expect(ends).toEqual(['quiet']); // the place is written once, when it ends
  });

  it('says why it ended: the reader, patience, or the list taken away (which writes nothing)', () => {
    const reasons: string[] = [];
    const clock = handClock();
    const run = (
      options: Record<string, unknown>,
      end: (list: ReturnType<typeof fakeList>, stop: () => void) => void,
    ) => {
      const list = fakeList({ scrollHeight: 2006, clientHeight: 686 });
      const stop = putBack(list.element, 500, null, {
        onEnd: reason => void reasons.push(reason),
        observe: watcher(() => {}),
        clock,
        ...options,
      });
      end(list, stop);
    };
    run({}, ({ listeners }) => listeners.get('pointerdown')?.());
    run({}, (_, stop) => stop());
    run({ patienceMs: 20, quietMs: 1000 }, () => {});
    clock.advance(60);
    expect(reasons).toEqual(['reader', 'away', 'patience']);
  });

  it("when the list changed, brings the ferret just left into the middle by the list's own offset, and only when it is out of sight", () => {
    ferretRow = { top: 900, bottom: 944, height: 44 }; // below the window of 686
    const far = fakeList({ scrollHeight: 2006, clientHeight: 686 });
    putBack(far.element, 500, 'fx12', { observe: watcher(() => {}), clock: handClock() });
    expect(far.raw.scrollTop).toBe(500 + (900 + 22 - 343)); // the row's middle to the window's middle
    ferretRow = { top: 300, bottom: 344, height: 44 }; // in sight: the number stands
    const near = fakeList({ scrollHeight: 2006, clientHeight: 686 });
    putBack(near.element, 500, 'fx12', { observe: watcher(() => {}), clock: handClock() });
    expect(near.raw.scrollTop).toBe(500);
    ferretRow = { top: 900, bottom: 944, height: 44 };
  });
});

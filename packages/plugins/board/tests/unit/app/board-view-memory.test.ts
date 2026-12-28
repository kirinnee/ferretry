import { describe, expect, it } from 'bun:test';
import {
  BOARD_VIEW_KEY,
  type BoardViewStorage,
  BoardViewMemory,
  askedBoardView,
  boardBaseIn,
  boardViewIn,
  parseBoardBase,
} from '../../../app/lib/board-view-memory.ts';

const memory = (seed: Record<string, string> = {}): BoardViewStorage & { readonly values: Map<string, string> } => {
  const values = new Map(Object.entries(seed));
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
};

describe('what a device remembers', () => {
  it('reads the two halves and takes anything else as "never chosen"', () => {
    expect(parseBoardBase('list')).toBe('list');
    expect(parseBoardBase('kanban')).toBe('kanban');
    expect(parseBoardBase('table')).toBe('table');
    expect(parseBoardBase('tree')).toBeNull();
    expect(parseBoardBase('LIST')).toBeNull();
    expect(parseBoardBase(null)).toBeNull();
    expect(parseBoardBase(undefined)).toBeNull();
  });

  it('an address names a view, or names nothing: an unknown word never decides', () => {
    expect(askedBoardView('tree')).toBe('tree');
    expect(askedBoardView('kanban')).toBe('kanban');
    expect(askedBoardView('nope')).toBeNull();
    expect(askedBoardView(null)).toBeNull();
  });
});

describe('which view is in force', () => {
  it('never chosen: the List on a phone, the Board on a wide screen', () => {
    expect(boardViewIn({ asked: null, remembered: null, phone: true })).toBe('list');
    expect(boardViewIn({ asked: null, remembered: null, phone: false })).toBe('kanban');
  });

  it('this device’s last choice counts on either screen size', () => {
    expect(boardViewIn({ asked: null, remembered: 'kanban', phone: true })).toBe('kanban');
    expect(boardViewIn({ asked: null, remembered: 'list', phone: false })).toBe('list');
  });

  it('an address wins over what is remembered and over the screen', () => {
    expect(boardViewIn({ asked: 'tree', remembered: 'list', phone: true })).toBe('tree');
    expect(boardViewIn({ asked: 'kanban', remembered: 'list', phone: true })).toBe('kanban');
    expect(boardViewIn({ asked: 'list', remembered: 'kanban', phone: false })).toBe('list');
  });

  it('the cross of an open other view goes back to the last half, else to where the page would have started', () => {
    expect(boardBaseIn('list', false)).toBe('list');
    expect(boardBaseIn(null, true)).toBe('list');
    expect(boardBaseIn(null, false)).toBe('kanban');
  });
});

describe('BoardViewMemory', () => {
  it('starts as never chosen, remembers a change on this device and tells every page on screen', () => {
    const storage = memory();
    const store = new BoardViewMemory(storage);
    expect(store.snapshot()).toBeNull();
    let heard = 0;
    const stop = store.subscribe(() => {
      heard += 1;
    });
    store.set('list');
    expect(store.snapshot()).toBe('list');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
    expect(heard).toBe(1);
    store.set('list');
    expect(heard).toBe(1);
    stop();
    store.set('kanban');
    expect(heard).toBe(1);
  });

  it('hydrates from the device, and a stale value reads as never chosen', () => {
    expect(new BoardViewMemory(memory({ [BOARD_VIEW_KEY]: 'kanban' })).snapshot()).toBe('kanban');
    expect(new BoardViewMemory(memory({ [BOARD_VIEW_KEY]: 'cards' })).snapshot()).toBeNull();
  });

  it('a denied storage still switches the view for the rest of the tab', () => {
    const denied: BoardViewStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    const store = new BoardViewMemory(denied);
    expect(store.snapshot()).toBeNull();
    store.set('list');
    expect(store.snapshot()).toBe('list');
  });
});

describe('the browser storage a view memory without an injected one reads', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const restore = () => {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', original);
  };

  it('takes localStorage when it is whole, and none when it is missing, half there, or throws', () => {
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        value: { getItem: () => 'list', setItem: () => undefined },
        configurable: true,
        writable: true,
      });
      expect(new BoardViewMemory().snapshot()).toBe('list');
      Object.defineProperty(globalThis, 'localStorage', {
        value: { getItem: () => 'list' },
        configurable: true,
        writable: true,
      });
      expect(new BoardViewMemory().snapshot()).toBeNull();
      Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
      expect(new BoardViewMemory().snapshot()).toBeNull();
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get: () => {
          throw new Error('blocked');
        },
      });
      expect(new BoardViewMemory().snapshot()).toBeNull();
    } finally {
      restore();
    }
  });
});

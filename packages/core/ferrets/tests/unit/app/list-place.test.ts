import { describe, expect, it } from 'bun:test';
import { ScrollMemory, type ScrollMemoryStorage } from '@ferretry/app';
import { ferretOfChatKey, rowOutOfSight } from '../../../app/features/list/use-list-place.ts';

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

  it('names the chat the reader was last in, from the memory the shell already has', () => {
    const memory = new ScrollMemory(store());
    expect(memory.lastChat()).toBeNull();
    memory.rememberChat('["ws","fx12"]', { top: 0, atLatest: true });
    memory.rememberChat('["ws","fx28"]', { top: 3, atLatest: false });
    memory.rememberList('ws', 900);
    expect(memory.lastChat()).toBe('["ws","fx28"]');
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

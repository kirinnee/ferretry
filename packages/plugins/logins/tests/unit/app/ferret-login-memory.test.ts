import { afterEach, describe, expect, it } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import { memoryOf, remember } from '../../../app/lib/ferret-login-memory.ts';
import '../support/dom.ts';

const KEY = 'fy:logins:chat-sign-in:one-computer:f1';
const SAW = { login: 'claude-work', at: '2026-11-01T10:00:00.000Z' };
/** A page of the app that talks to one computer, as if it was just loaded. */
const page = (): object => {
  const client = {};
  noteClientDaemon(client, 'one-computer');
  return client;
};

describe('what a tab remembers of a ferret whose login waited', () => {
  afterEach(() => sessionStorage.clear());

  it('survives a reload, and leaves nothing behind once there is nothing to remember', () => {
    const first = page();
    remember(first, 'f1', { sawNeed: SAW });
    expect(memoryOf(page(), 'f1')).toEqual({ sawNeed: SAW });
    expect(memoryOf(page(), 'f2')).toEqual({});
    remember(first, 'f1', { sawNeed: undefined });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('takes a kept entry it can not read for none', () => {
    sessionStorage.setItem(KEY, 'not json');
    expect(memoryOf(page(), 'f1')).toEqual({});
    sessionStorage.setItem(KEY, JSON.stringify({ sawNeed: { login: 1 } }));
    expect(memoryOf(page(), 'f1')).toEqual({});
  });

  it('still remembers on this page where the tab keeps nothing', () => {
    const own = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('the storage is full');
      },
    };
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: full });
    try {
      const client = page();
      remember(client, 'f1', { sawNeed: SAW });
      expect(memoryOf(client, 'f1')).toEqual({ sawNeed: SAW });
    } finally {
      if (own !== undefined) Object.defineProperty(globalThis, 'sessionStorage', own);
    }
  });
});

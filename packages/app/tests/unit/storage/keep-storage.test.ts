import { describe, expect, test } from 'bun:test';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import {
  keepStorage,
  keepStorageAtStart,
  storageRefused,
  storageWarningAfterPairing,
} from '../../../src/storage/keep-storage.ts';
import { memoryStore } from '../../../src/storage/records.ts';

const pairing = (daemon: string) => ({
  daemon,
  machine: 'laptop',
  deviceId: `dev-${daemon}`,
  address: 'http://127.0.0.1:40245',
});

const counting = (answer: () => Promise<boolean> = async () => true) => {
  const calls = { persist: 0 };
  const navigator = {
    storage: {
      persist: () => {
        calls.persist += 1;
        return answer();
      },
    },
  };
  return { calls, navigator };
};

const working = { storage: memoryStore(), indexedDB: {} };
const refusing = {
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
  getItem: () => null,
  removeItem: () => {},
};

describe('asking the browser to keep storage', () => {
  test('asks at start when a machine is stored', () => {
    const { calls, navigator } = counting();
    const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
    list.add(pairing('d1'));
    keepStorageAtStart(list, navigator);
    expect(calls.persist).toBe(1);
  });

  test('does not ask at start with no machine', () => {
    const { calls, navigator } = counting();
    keepStorageAtStart(new DaemonList({ storage: memoryStore(), now: () => 1 }), navigator);
    expect(calls.persist).toBe(0);
  });

  test('says what the browser answered; a missing API, a rejection or a throw is unknown and harmless', async () => {
    expect(await keepStorage(counting(async () => true).navigator)).toBe(true);
    expect(await keepStorage(counting(async () => false).navigator)).toBe(false);
    expect(await keepStorage({})).toBeUndefined();
    expect(await keepStorage({ storage: {} })).toBeUndefined();
    const rejecting = counting(async () => {
      throw new Error('denied');
    });
    expect(await keepStorage(rejecting.navigator)).toBeUndefined();
    const throwing = {
      storage: {
        persist: (): Promise<boolean> => {
          throw new Error('boom');
        },
      },
    };
    expect(await keepStorage(throwing)).toBeUndefined();
  });

  test('keepStorageAtStart never throws for a throwing or missing API', () => {
    const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
    list.add(pairing('d1'));
    expect(() => keepStorageAtStart(list, {})).not.toThrow();
  });
});

describe('when the person is told the browser may not remember', () => {
  test('no warning when storage works and persist() is true', async () => {
    const { calls, navigator } = counting(async () => true);
    expect(await storageWarningAfterPairing(navigator, working)).toBe(false);
    expect(calls.persist).toBe(1);
  });

  test('persist() = false is still asked but never warns', async () => {
    const { calls, navigator } = counting(async () => false);
    expect(await storageWarningAfterPairing(navigator, working)).toBe(false);
    expect(calls.persist).toBe(1);
  });

  test('a hanging persist() never holds the answer back', async () => {
    const { navigator } = counting(() => new Promise<boolean>(() => {}));
    expect(await storageWarningAfterPairing(navigator, working)).toBe(false);
  });

  test('warns when localStorage is missing, throws on a write, or IndexedDB is missing — and still asks', async () => {
    const { calls, navigator } = counting(async () => false);
    expect(await storageWarningAfterPairing(navigator, { storage: null, indexedDB: {} })).toBe(true);
    expect(await storageWarningAfterPairing(navigator, { storage: refusing, indexedDB: {} })).toBe(true);
    expect(await storageWarningAfterPairing(navigator, { storage: memoryStore(), indexedDB: null })).toBe(true);
    expect(calls.persist).toBe(3);
  });

  test('an unknown answer (no API, a rejection) is no reason to warn when storage works', async () => {
    expect(await storageWarningAfterPairing({}, working)).toBe(false);
    const rejecting = counting(async () => {
      throw new Error('denied');
    });
    expect(await storageWarningAfterPairing(rejecting.navigator, working)).toBe(false);
  });

  test('the probe leaves nothing behind', () => {
    const store = memoryStore();
    expect(storageRefused({ storage: store, indexedDB: {} })).toBe(false);
    expect(store.entries()).toEqual({});
  });
});

import { describe, expect, test } from 'bun:test';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { keepStorage, keepStorageForPairings } from '../../../src/storage/keep-storage.ts';
import { memoryStore } from '../../../src/storage/records.ts';

const pairing = (daemon: string, deviceId = `dev-${daemon}`) => ({
  daemon,
  machine: 'laptop',
  deviceId,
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

describe('asking the browser to keep storage', () => {
  test('asks after a pairing is added', () => {
    const { calls, navigator } = counting();
    const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
    keepStorageForPairings(list, navigator);
    expect(calls.persist).toBe(0);
    list.add(pairing('d1'));
    expect(calls.persist).toBe(1);
  });

  test('asks again on a re-pair, not on a select', () => {
    const { calls, navigator } = counting();
    const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
    list.add(pairing('d1'));
    keepStorageForPairings(list, navigator);
    expect(calls.persist).toBe(1);
    list.select('d1');
    expect(calls.persist).toBe(1);
    list.add(pairing('d1', 'dev-new'));
    expect(calls.persist).toBe(2);
  });

  test('asks at start when a machine is stored', () => {
    const { calls, navigator } = counting();
    const store = memoryStore();
    new DaemonList({ storage: store, now: () => 1 }).add(pairing('d1'));
    keepStorageForPairings(new DaemonList({ storage: store, now: () => 1 }), navigator);
    expect(calls.persist).toBe(1);
  });

  test('does not ask at start with no machine, nor when one is removed', () => {
    const { calls, navigator } = counting();
    const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
    keepStorageForPairings(list, navigator);
    expect(calls.persist).toBe(0);
    list.add(pairing('d1'));
    list.add(pairing('d2'));
    expect(calls.persist).toBe(2);
    list.remove('d1');
    expect(calls.persist).toBe(2);
  });

  test('a missing API is harmless', () => {
    expect(() => keepStorage({})).not.toThrow();
    expect(() => keepStorage({ storage: {} })).not.toThrow();
  });

  test('a rejection or a throw is harmless and never delays pairing', async () => {
    const rejecting = counting(async () => {
      throw new Error('denied');
    });
    const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
    keepStorageForPairings(list, rejecting.navigator);
    expect(() => list.add(pairing('d1'))).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(rejecting.calls.persist).toBe(1);
    const throwing = {
      storage: {
        persist: () => {
          throw new Error('boom');
        },
      },
    };
    expect(() => keepStorage(throwing)).not.toThrow();
  });
});

/**
 * The numbers a slow link is given (`app/lib/keepalive-timing.ts`) and the per-machine round trip they read
 * (`app/lib/machine-rtt.ts`). Pure: every bound here is an assertion, never a wait.
 */
import { describe, expect, test } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import {
  directAcceptDeadlineMs,
  KEEPALIVE_DEADLINE_CAP_MS,
  keepaliveDeadlineMs,
  median,
} from '../../../app/lib/keepalive-timing.ts';
import { browserMachineRtt, MACHINE_RTT_KEY, MACHINE_RTT_LIMIT, MachineRttLog } from '../../../app/lib/machine-rtt.ts';

describe('the keepalive deadline', () => {
  test('is max(5 s, 4 x median RTT + 2 s), capped at 20 s', () => {
    expect(keepaliveDeadlineMs([])).toBe(5_000);
    expect(keepaliveDeadlineMs([300, 300, 300])).toBe(5_000);
    expect(keepaliveDeadlineMs([1_000])).toBe(6_000);
    expect(keepaliveDeadlineMs([2_000, 2_000, 2_000])).toBe(10_000);
    expect(keepaliveDeadlineMs([4_500])).toBe(20_000);
    expect(keepaliveDeadlineMs([60_000, 90_000, 1e12])).toBe(KEEPALIVE_DEADLINE_CAP_MS);
  });

  test('follows the median, so one stalled pong does not move it', () => {
    expect(median([])).toBeUndefined();
    expect(median([9, 1, 5])).toBe(5);
    expect(keepaliveDeadlineMs([2_000, 2_000, 8_000, 2_000, 2_000])).toBe(10_000);
  });
});

describe('the direct accept deadline', () => {
  test('is max(4 s, 5 x the last RTT), capped at 15 s; a machine with no history gets 4 s', () => {
    expect(directAcceptDeadlineMs(undefined)).toBe(4_000);
    expect(directAcceptDeadlineMs(200)).toBe(4_000);
    expect(directAcceptDeadlineMs(1_600)).toBe(8_000);
    expect(directAcceptDeadlineMs(3_000)).toBe(15_000);
    expect(directAcceptDeadlineMs(40_000)).toBe(15_000);
  });
});

describe('the last round trip kept per machine', () => {
  test('is a number per machine id, kept across a reload, and nothing else', () => {
    const store = memoryStore();
    const log = new MachineRttLog(store);
    log.record('daemon-a', 1_600);
    log.record('daemon-b', 250.4);
    expect(new MachineRttLog(store).last('daemon-a')).toBe(1_600);
    expect(new MachineRttLog(store).last('daemon-b')).toBe(250);
    expect(JSON.parse(store.getItem(MACHINE_RTT_KEY) ?? '{}').value).toEqual({ 'daemon-a': 1_600, 'daemon-b': 250 });
  });

  test('a stored value that is not a plausible round trip, or a refused store, reads as unknown', () => {
    const lies = memoryStore({
      [MACHINE_RTT_KEY]: JSON.stringify({ format: 1, value: { 'daemon-a': 'soon', 'daemon-b': -5 } }),
    });
    expect(new MachineRttLog(lies).last('daemon-a')).toBeUndefined();
    expect(new MachineRttLog(lies).last('daemon-b')).toBeUndefined();
    const log = new MachineRttLog(null);
    log.record('daemon-a', Number.NaN);
    log.record('daemon-a', 9e9);
    expect(log.last('daemon-a')).toBeUndefined();
    log.record('daemon-a', 800);
    expect(log.last('daemon-a')).toBe(800);
  });

  test('storage is written when the value moves, not on every ping, and the oldest machine is forgotten past the limit', () => {
    const store = memoryStore();
    let writes = 0;
    const counted = {
      ...store,
      setItem: (key: string, value: string): void => {
        writes += 1;
        store.setItem(key, value);
      },
    };
    const log = new MachineRttLog(counted);
    log.record('daemon-a', 1_000);
    for (const jitter of [1_010, 990, 1_050]) log.record('daemon-a', jitter);
    expect(writes).toBe(1);
    expect(log.last('daemon-a')).toBe(1_050);
    log.record('daemon-a', 2_000);
    expect(writes).toBe(2);
    for (let machine = 0; machine < MACHINE_RTT_LIMIT; machine += 1) log.record(`m${String(machine)}`, 100);
    expect(log.last('daemon-a')).toBeUndefined();
    expect(log.last('m0')).toBe(100);
  });
});

describe('the page’s own log', () => {
  const withLocalStorage = (value: () => unknown, run: () => void): void => {
    const held = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: value });
    try {
      run();
    } finally {
      if (held === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
      else Object.defineProperty(globalThis, 'localStorage', held);
    }
  };

  test('lives in memory where the browser has no localStorage, or refuses it', () => {
    for (const refusing of [
      () => undefined,
      () => null,
      () => {
        throw new Error('denied');
      },
    ]) {
      withLocalStorage(refusing, () => {
        const log = browserMachineRtt();
        log.record('daemon-a', 700);
        expect(log.last('daemon-a')).toBe(700);
      });
    }
  });

  test('keeps a machine’s round trip in localStorage across a reload', () => {
    const store = memoryStore();
    withLocalStorage(
      () => store,
      () => {
        browserMachineRtt().record('daemon-a', 900);
        expect(browserMachineRtt().last('daemon-a')).toBe(900);
      },
    );
  });
});

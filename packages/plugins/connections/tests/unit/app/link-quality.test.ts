/**
 * THE LINK-QUALITY SIGNAL: the pure detector at each threshold, and the store's switch over it. A hand-moved clock and
 * scripted readings; no browser, no wait.
 */
import { describe, expect, test } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import {
  DROPS_TO_TURN_ON,
  FAST_FOR_MS,
  hintsSayBad,
  INITIAL_LINK_STATE,
  type LinkHints,
  type LinkState,
  median,
  readLink,
  SLOW_FOR_MS,
} from '../../../app/features/link-quality/detector.ts';
import { LINK_MODE_SETTING_KEY, LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';
import type { CarrierDrop } from '../../../app/lib/carrier-drops.ts';

const S = 1_000;

/** Feeds one round trip every 5 s from `from` for `lasting` ms, returning the last state. */
function feed(state: LinkState, rttMs: number, from: number, lasting: number, dropsAt: readonly number[] = []) {
  let next = state;
  for (let at = from; at <= from + lasting; at += 5 * S) next = readLink(next, { now: at, rttMs, dropsAt, hints: {} });
  return next;
}

describe('the detector', () => {
  test('median of odd, even and no values', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });

  test('turns ON after the median holds >= 600 ms for 30 s, and not a moment before', () => {
    const early = feed(INITIAL_LINK_STATE, 600, 0, SLOW_FOR_MS - 5 * S);
    expect(early.saver).toBe(false);
    const on = feed(INITIAL_LINK_STATE, 600, 0, SLOW_FOR_MS);
    expect(on.saver).toBe(true);
  });

  test('a median just under 600 ms never turns it on', () => {
    expect(feed(INITIAL_LINK_STATE, 599, 0, 10 * 60 * S).saver).toBe(false);
  });

  test('one slow outlier among fast round trips does not move the median', () => {
    let state = feed(INITIAL_LINK_STATE, 80, 0, 25 * S);
    state = readLink(state, { now: 30 * S, rttMs: 5_000, dropsAt: [], hints: {} });
    state = readLink(state, { now: 40 * S, rttMs: 80, dropsAt: [], hints: {} });
    expect(state.saver).toBe(false);
  });

  test('a single drop does not turn it on; two inside 5 min do', () => {
    const one = readLink(INITIAL_LINK_STATE, { now: 100 * S, dropsAt: [90 * S], hints: {} });
    expect(one.saver).toBe(false);
    expect(DROPS_TO_TURN_ON).toBe(2);
    const two = readLink(INITIAL_LINK_STATE, { now: 100 * S, dropsAt: [10 * S, 90 * S], hints: {} });
    expect(two.saver).toBe(true);
  });

  test('two drops more than 5 min apart do not', () => {
    const state = readLink(INITIAL_LINK_STATE, { now: 500 * S, dropsAt: [100 * S, 490 * S], hints: {} });
    expect(state.saver).toBe(false);
  });

  test('2g, slow-2g, save-data and a browser round trip >= 600 ms turn it on; other hints do not', () => {
    const bad: LinkHints[] = [{ effectiveType: '2g' }, { effectiveType: 'slow-2g' }, { saveData: true }, { rtt: 600 }];
    for (const hints of bad) expect(hintsSayBad(hints)).toBe(true);
    for (const hints of [{}, { effectiveType: '4g', rtt: 100, saveData: false }, { rtt: Number.NaN }])
      expect(hintsSayBad(hints)).toBe(false);
    expect(readLink(INITIAL_LINK_STATE, { now: 0, dropsAt: [], hints: { saveData: true } }).saver).toBe(true);
  });

  test('hysteresis: ON holds through < 2 min of good round trips, and goes OFF after 2 min below 300 ms', () => {
    const on = feed(INITIAL_LINK_STATE, 900, 0, 40 * S);
    expect(on.saver).toBe(true);
    // Fast from 45 s on. The five-sample median needs a few readings to leave 900 ms behind.
    const shortFast = feed(on, 100, 45 * S, FAST_FOR_MS - 30 * S);
    expect(shortFast.saver).toBe(true);
    const longFast = feed(on, 100, 45 * S, FAST_FOR_MS + 30 * S);
    expect(longFast.saver).toBe(false);
  });

  test('between 300 and 600 ms nothing changes in either direction', () => {
    const on = feed(INITIAL_LINK_STATE, 900, 0, 40 * S);
    expect(feed(on, 450, 45 * S, 10 * 60 * S).saver).toBe(true);
    expect(feed(INITIAL_LINK_STATE, 450, 0, 10 * 60 * S).saver).toBe(false);
  });

  test('a drop restarts the 2 minutes of quiet', () => {
    const on = feed(INITIAL_LINK_STATE, 900, 0, 40 * S);
    // Fast for 100 s, then ONE drop at 150 s: the quiet clock starts over, so 100 s later it is still ON.
    const fast = feed(on, 100, 45 * S, 100 * S);
    const dropped = feed(fast, 100, 150 * S, 100 * S, [150 * S]);
    expect(dropped.saver).toBe(true);
    expect(feed(dropped, 100, 255 * S, 40 * S, [150 * S]).saver).toBe(false);
  });
});

const drop = (at: number, hidden = false): CarrierDrop => ({
  at,
  daemonId: 'd1',
  carrier: 'relay',
  purpose: 'requests',
  code: 4408,
  reason: '',
  livedMs: 1,
  lastHeardMs: 1,
  hidden,
  online: true,
});

function storeWith(options: { stored?: string; drops?: CarrierDrop[]; hints?: LinkHints } = {}) {
  const clock = { at: 0 };
  const log = { drops: options.drops ?? [], listeners: new Set<() => void>() };
  const storage = memoryStore(options.stored === undefined ? {} : { [LINK_MODE_SETTING_KEY]: options.stored });
  const store = new LinkModeStore({
    now: () => clock.at,
    drops: {
      snapshot: () => log.drops,
      subscribe: listener => (log.listeners.add(listener), () => log.listeners.delete(listener)),
    },
    storage,
    hints: () => options.hints ?? {},
  });
  const heard: string[] = [];
  store.subscribe(() => heard.push(store.linkMode()));
  const addDrop = (entry: CarrierDrop) => {
    log.drops = [...log.drops, entry];
    for (const listener of log.listeners) listener();
  };
  return { store, clock, heard, storage, addDrop };
}

describe('the store and its switch', () => {
  test('Auto follows the detector, and subscribers hear only a change of mode', () => {
    const { store, clock, heard } = storeWith();
    expect(store.setting()).toBe('auto');
    for (let at = 0; at <= SLOW_FOR_MS; at += 5 * S) {
      clock.at = at;
      store.rtt(1_500);
    }
    expect(store.linkMode()).toBe('saver');
    expect(heard).toEqual(['saver']);
  });

  test('the manual switch overrides Auto both ways, and is stored', () => {
    const { store, clock, storage } = storeWith();
    store.setSetting('on');
    expect(store.linkMode()).toBe('saver');
    expect(JSON.parse(storage.getItem(LINK_MODE_SETTING_KEY) ?? 'null')).toEqual({ format: 1, value: 'on' });
    for (let at = 0; at <= SLOW_FOR_MS; at += 5 * S) {
      clock.at = at;
      store.rtt(1_500);
    }
    store.setSetting('off');
    expect(store.detected()).toBe(true);
    expect(store.linkMode()).toBe('normal');
    store.setSetting('auto');
    expect(store.linkMode()).toBe('saver');
  });

  test('a stored setting is read back', () => {
    const stored = JSON.stringify({ format: 1, value: 'on' });
    expect(storeWith({ stored }).store.linkMode()).toBe('saver');
  });

  test('a corrupt or foreign stored record falls back to Auto', () => {
    for (const stored of ['not json', '{"format":2,"value":"on"}', '{"format":1,"value":"sometimes"}', '[]', 'null']) {
      const { store } = storeWith({ stored });
      expect(store.setting()).toBe('auto');
      expect(store.linkMode()).toBe('normal');
    }
  });

  test('two drops in the log turn it on with no ping; a hidden-page drop does not count', () => {
    const { store, clock, addDrop } = storeWith();
    clock.at = 100 * S;
    addDrop(drop(60 * S));
    expect(store.linkMode()).toBe('normal');
    addDrop(drop(70 * S, true));
    expect(store.linkMode()).toBe('normal');
    addDrop(drop(90 * S));
    expect(store.linkMode()).toBe('saver');
  });

  test('a browser hint turns it on at once', () => {
    expect(storeWith({ hints: { effectiveType: '2g' } }).store.linkMode()).toBe('saver');
  });
});

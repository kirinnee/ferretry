/**
 * THE LINK-QUALITY SIGNAL: the pure detector at each threshold, and the store that is always automatic. A hand-moved clock and
 * scripted readings; no browser, no wait.
 */
import { describe, expect, test } from 'bun:test';
import {
  DROPS_TO_TURN_ON,
  FAST_FOR_MS,
  hintsSayBad,
  INITIAL_LINK_STATE,
  type LinkHints,
  type LinkState,
  median,
  OUTAGE_MS,
  outagesOf,
  readLink,
  RTT_STALE_MS,
  SLOW_FOR_MS,
} from '../../../app/features/link-quality/detector.ts';
import { countedDrops, LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';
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

  test('drops of one outage count once: two sessions cut in the same second do not turn it on', () => {
    // One daemon restart ends every session the page holds at once (several request lanes): that is ONE outage.
    const once = readLink(INITIAL_LINK_STATE, { now: 100 * S, dropsAt: [90 * S, 90 * S + 200, 91 * S], hints: {} });
    expect(once.saver).toBe(false);
    expect(outagesOf([90 * S, 90 * S + 200, 91 * S, 90 * S + OUTAGE_MS + 1])).toEqual([90 * S, 90 * S + OUTAGE_MS + 1]);
    // Two separate outages still do.
    const twice = readLink(INITIAL_LINK_STATE, { now: 200 * S, dropsAt: [90 * S, 91 * S, 150 * S], hints: {} });
    expect(twice.saver).toBe(true);
    expect(twice.reason).toEqual({ kind: 'drops', outages: 2 });
  });

  test('it says why it turned on, and keeps that reason while on', () => {
    const slow = feed(INITIAL_LINK_STATE, 1_200, 0, SLOW_FOR_MS);
    expect(slow.reason).toEqual({ kind: 'slow', medianMs: 1_200 });
    expect(feed(slow, 900, SLOW_FOR_MS + 5 * S, 20 * S).reason).toEqual({ kind: 'slow', medianMs: 1_200 });
    expect(readLink(INITIAL_LINK_STATE, { now: 0, dropsAt: [], hints: { effectiveType: '2g' } }).reason).toEqual({
      kind: 'browser',
    });
    expect(INITIAL_LINK_STATE.reason).toBeUndefined();
    expect(feed(slow, 100, SLOW_FOR_MS + 5 * S, FAST_FOR_MS + 30 * S).reason).toBeUndefined();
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

describe('a measurement goes stale', () => {
  const sample = (state: LinkState, now: number, rttMs: number) =>
    readLink(state, { now, rttMs, dropsAt: [], hints: {} });

  test('the staleness window is shorter than the slow timer, so one old sample cannot ride along', () => {
    expect(RTT_STALE_MS).toBeLessThan(SLOW_FOR_MS);
  });

  test('one slow sample, then one fast sample 31 s later, is not 30 s of slow', () => {
    const first = sample(INITIAL_LINK_STATE, 0, 1_300);
    expect(sample(first, 31 * S, 100).saver).toBe(false);
  });

  test('a slow stretch that went unmeasured does not count toward the 30 s', () => {
    // Slow for 20 s, nothing heard for 40 s, slow again for 20 s: never 30 s of measured slow in a row.
    const first = feed(INITIAL_LINK_STATE, 1_300, 0, 20 * S);
    expect(first.saver).toBe(false);
    const again = feed(first, 1_300, 60 * S, 20 * S);
    expect(again.saver).toBe(false);
    // The timer restarted at 60 s, so it does turn on 30 s after that.
    expect(feed(first, 1_300, 60 * S, SLOW_FOR_MS).saver).toBe(true);
  });

  test('two fast samples 121 s apart are not 2 minutes of fast: the mode stays on', () => {
    const on = feed(INITIAL_LINK_STATE, 900, 0, 40 * S);
    expect(on.saver).toBe(true);
    // Fast readings 45 s to 60 s start the quiet clock; the next one comes 121 s after the last.
    const fast = feed(on, 100, 45 * S, 15 * S);
    expect(fast.saver).toBe(true);
    expect(sample(fast, 60 * S + 121 * S, 100).saver).toBe(true);
    // The same quiet kept up without a gap does turn it off.
    expect(feed(on, 100, 45 * S, FAST_FOR_MS + 30 * S).saver).toBe(false);
  });

  test('old samples leave the median', () => {
    const old = feed(INITIAL_LINK_STATE, 1_300, 0, 10 * S);
    const next = sample(old, 10 * S + RTT_STALE_MS + 1, 100);
    expect(next.rtts.map(entry => entry.ms)).toEqual([100]);
  });

  test('drops and browser hints still turn it on with no fresh measurement', () => {
    const stale = sample(INITIAL_LINK_STATE, 0, 100);
    expect(readLink(stale, { now: 500 * S, dropsAt: [450 * S, 490 * S], hints: {} }).saver).toBe(true);
    expect(readLink(stale, { now: 500 * S, dropsAt: [], hints: { saveData: true } }).saver).toBe(true);
  });
});

const drop = (at: number, options: { readonly hidden?: boolean; readonly code?: number } = {}): CarrierDrop => ({
  at,
  daemonId: 'd1',
  carrier: 'relay',
  purpose: 'requests',
  code: options.code ?? 4408,
  reason: '',
  livedMs: 1,
  lastHeardMs: 1,
  hidden: options.hidden ?? false,
  online: true,
});

function storeWith(options: { drops?: CarrierDrop[]; hints?: LinkHints } = {}) {
  const clock = { at: 0 };
  const log = { drops: options.drops ?? [], listeners: new Set<() => void>() };
  const store = new LinkModeStore({
    now: () => clock.at,
    drops: {
      snapshot: () => log.drops,
      subscribe: listener => (log.listeners.add(listener), () => log.listeners.delete(listener)),
    },
    hints: () => options.hints ?? {},
  });
  const heard: string[] = [];
  store.subscribe(() => heard.push(store.linkMode()));
  const addDrop = (entry: CarrierDrop) => {
    log.drops = [...log.drops, entry];
    for (const listener of log.listeners) listener();
  };
  return { store, clock, heard, addDrop };
}

describe('the store: always automatic', () => {
  test('it follows the detector, and subscribers hear only a change of mode', () => {
    const { store, clock, heard } = storeWith();
    for (let at = 0; at <= SLOW_FOR_MS; at += 5 * S) {
      clock.at = at;
      store.rtt(1_500);
    }
    expect(store.linkMode()).toBe('saver');
    expect(store.reason()).toEqual({ kind: 'slow', medianMs: 1_500 });
    expect(heard).toEqual(['saver']);
  });

  test('there is no switch: nothing can force the mode either way', () => {
    const { store } = storeWith();
    expect('setSetting' in store).toBe(false);
    expect('setting' in store).toBe(false);
    expect(store.linkMode()).toBe('normal');
  });

  test('the median round trip is the fresh ones only, and none once they are all stale', () => {
    const { store, clock } = storeWith();
    expect(store.medianRttMs()).toBeUndefined();
    for (const [at, ms] of [
      [0, 800],
      [5 * S, 2_000],
      [10 * S, 900],
    ] as const) {
      clock.at = at;
      store.rtt(ms);
    }
    expect(store.medianRttMs()).toBe(900);
    clock.at = 10 * S + RTT_STALE_MS + 1;
    expect(store.medianRttMs()).toBeUndefined();
  });

  test('two outages in the log turn it on with no ping; a hidden-page drop does not count', () => {
    const { store, clock, addDrop } = storeWith();
    clock.at = 100 * S;
    addDrop(drop(60 * S));
    expect(store.linkMode()).toBe('normal');
    addDrop(drop(80 * S, { hidden: true }));
    expect(store.linkMode()).toBe('normal');
    addDrop(drop(90 * S));
    expect(store.linkMode()).toBe('saver');
  });

  test('a daemon restart that cuts every session at once is one outage, not a slow link', () => {
    const { store, clock, addDrop } = storeWith();
    clock.at = 100 * S;
    for (const at of [90 * S, 90 * S + 50, 90 * S + 120, 91 * S]) addDrop(drop(at, { code: 1006 }));
    expect(store.linkMode()).toBe('normal');
  });

  test('only a link failure counts: the far side leaving, restarting or closing says nothing about this link', () => {
    const far = [4404, 1001, 1012, 1000, 1011, 4429].map((code, n) => drop(n * 60 * S, { code }));
    expect(countedDrops(far)).toEqual([]);
    expect(countedDrops([drop(1, { code: 1006 }), drop(2, { code: 4408 })])).toEqual([1, 2]);
    // The relay tells every session 4404 when the machine's own link to it blips: never a slow link here.
    const { store, clock, addDrop } = storeWith();
    clock.at = 400 * S;
    for (const at of [60, 120, 180, 240, 300]) addDrop(drop(at * S, { code: 4404 }));
    expect(store.linkMode()).toBe('normal');
  });

  test('a browser hint turns it on at once', () => {
    const { store } = storeWith({ hints: { effectiveType: '2g' } });
    expect(store.linkMode()).toBe('saver');
    expect(store.reason()).toEqual({ kind: 'browser' });
  });
});

describe('new outages, as a surface that was told to be quiet reads them', () => {
  test('drops of one outage count once; a drop after it is a new one; what the page opened with is history', () => {
    const { store, clock, addDrop } = storeWith();
    clock.at = 1_000 * S;
    addDrop(drop(100 * S));
    expect(store.outages()).toBe(1);
    // The other lane of the same cut, and one two seconds later: the same outage.
    addDrop(drop(100 * S + 50));
    addDrop(drop(102 * S));
    expect(store.outages()).toBe(1);
    addDrop(drop(200 * S));
    expect(store.outages()).toBe(2);
    // A drop with a far-side code, or one from a hidden page, is no outage at all.
    addDrop(drop(300 * S, { code: 1000 }));
    addDrop(drop(310 * S, { hidden: true }));
    expect(store.outages()).toBe(2);
  });

  test('a new outage tells the listeners even while the mode stays on', () => {
    const { store, clock, addDrop } = storeWith();
    clock.at = 400 * S;
    addDrop(drop(150 * S));
    addDrop(drop(250 * S));
    expect(store.linkMode()).toBe('saver');
    let told = 0;
    store.subscribe(() => (told += 1));
    addDrop(drop(350 * S));
    expect(told).toBe(1);
    addDrop(drop(351 * S));
    expect(told).toBe(1);
  });
});

describe('the carrier a device reads from the link mode port', () => {
  test('follows what is published, and is nothing where no carrier is published or none has been crossed yet', async () => {
    const { linkModePort, publishLinkMode } = await import('../../../contract/link-mode.ts');
    expect(linkModePort().carrierKind?.()).toBeUndefined();
    let carrier: 'direct' | 'relay' | undefined;
    const withdraw = publishLinkMode({
      linkMode: () => 'normal',
      subscribe: () => () => undefined,
      carrierKind: daemonId => (daemonId === 'other' ? 'direct' : carrier),
    });
    expect(linkModePort().carrierKind?.()).toBeUndefined();
    carrier = 'relay';
    expect(linkModePort().carrierKind?.()).toBe('relay');
    // the way of the machine that is named, never of another
    expect(linkModePort().carrierKind?.('other')).toBe('direct');
    withdraw();
    expect(linkModePort().carrierKind?.()).toBeUndefined();
  });
});

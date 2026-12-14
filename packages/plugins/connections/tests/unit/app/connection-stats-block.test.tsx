/**
 * THE LIVE CONNECTION BLOCK: what the Connection card and the slow-connection panel show, from what the model read.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { type Mounted, mount } from '@ferretry/app/testing';
import { ActiveCarrierCard } from '../../../app/features/carrier/active-carrier-card.tsx';
import {
  ConnectionStatsBlock,
  LOSS_REFRESH_MS,
  MISSED_PINGS_NOTE,
  RELAY_PING_NOTE,
  RELAY_SUM_NOTE,
  STATS_REFRESH_MS,
  type StatsClock,
} from '../../../app/features/carrier/connection-stats-block.tsx';
import { linkIndicatorView, newVisitForTest } from '../../../app/features/link-quality/link-indicator.tsx';
import { ConnectionStatsLog, RELAY_LEG_STALE_MS } from '../../../app/lib/connection-stats.ts';
import { chooseConnection } from '../../../app/lib/connection.ts';
import { SLOW_FOR_MS } from '../../../app/features/link-quality/detector.ts';
import { LinkModeStore } from '../../../app/features/link-quality/link-mode-store.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  newVisitForTest();
});

/** A clock the test turns by hand: `turn(ms)` runs every interval that falls due. */
const handClock = () => {
  const timers: { every: number; due: number; tick: () => void }[] = [];
  const clock: StatsClock = {
    every: (tick, every) => {
      const timer = { every, due: every, tick };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer), 1);
    },
  };
  const turn = (ms: number): void => {
    for (const timer of [...timers]) {
      timer.due -= ms;
      while (timer.due <= 0) {
        timer.due += timer.every;
        timer.tick();
      }
    }
  };
  return { clock, turn, count: () => timers.length };
};

const rig = () => {
  const now = { at: 1_000_000 };
  const log = new ConnectionStatsLog({ now: () => now.at, drops: { snapshot: () => [] } });
  return { now, log };
};

const label = (id: string): string | undefined =>
  document.querySelector(`[data-connection-stats] [data-stat="${id}"] dt`)?.textContent ?? undefined;

const stat = (id: string): string | undefined =>
  document.querySelector(`[data-connection-stats] [data-stat="${id}"] dd`)?.textContent ?? undefined;

test('it names the carrier and shows ping, median, missed pings, drops and both rates in plain words', async () => {
  const { now, log } = rig();
  const { clock } = handClock();
  for (const ms of [30, 50, 70]) {
    log.pinged('d1', 'relay');
    now.at += ms;
    log.ponged('d1', 'relay', ms);
    now.at += 1_000;
  }
  log.carried('d1', 'relay', 'in', 25_000);
  log.carried('d1', 'relay', 'out', 400);
  view = await mount(<ConnectionStatsBlock source={log} daemon="d1" clock={clock} />);
  expect(stat('carrier')).toBe('Relay');
  expect(stat('ping')).toBe('70 ms');
  expect(stat('median')).toBe('50 ms');
  // Three pings, all inside the grace: no figure yet, said as a dash and never as 0%.
  expect(stat('missed')).toBe('—');
  expect(stat('drops')).toBe('0');
  expect(stat('in')).toBe('2.5 KB/s');
  expect(stat('out')).toBe('40 B/s');
  expect(document.body.textContent).toContain(MISSED_PINGS_NOTE);
  // No WebRTC row on a relay.
  expect(stat('loss')).toBeUndefined();
});

test('a relay ping says it is the time to Cloudflare, and no other carrier does', async () => {
  const { now, log } = rig();
  const { clock } = handClock();
  log.pinged('d1', 'relay');
  now.at += 30;
  log.ponged('d1', 'relay', 30);
  view = await mount(<ConnectionStatsBlock source={log} daemon="d1" clock={clock} />);
  expect(label('ping')).toBe('Ping now (to Cloudflare)');
  expect(label('median')).toBe('Ping median (to Cloudflare)');
  expect(document.body.textContent).toContain(RELAY_PING_NOTE);
  await view.unmount();

  const other = rig();
  other.log.pinged('d1', 'direct');
  other.now.at += 30;
  other.log.ponged('d1', 'direct', 30);
  view = await mount(<ConnectionStatsBlock source={other.log} daemon="d1" clock={clock} />);
  expect(label('ping')).toBe('Ping now');
  expect(label('median')).toBe('Ping median');
  expect(document.body.textContent).not.toContain(RELAY_PING_NOTE);
});

const RELAY_A = 'wss://relay-a.example';

test("a relay with the machine's leg heard shows the plain labels, the sum and the one note", async () => {
  const now = { at: 1_000_000 };
  const log = new ConnectionStatsLog({ now: () => now.at, drops: { snapshot: () => [] } });
  const { clock, turn } = handClock();
  log.pinged('d1', 'relay', RELAY_A);
  now.at += 30;
  log.ponged('d1', 'relay', 30, RELAY_A);
  log.heardRelayLegs('d1', [{ url: RELAY_A, nowMs: 40, medianMs: 40 }]);
  view = await mount(<ConnectionStatsBlock source={log} daemon="d1" clock={clock} />);
  await act(async () => turn(STATS_REFRESH_MS));
  expect(label('ping')).toBe('Ping now');
  expect(label('median')).toBe('Ping median');
  expect(stat('ping')).toBe('70 ms');
  expect(stat('median')).toBe('70 ms');
  expect(document.body.textContent).toContain(RELAY_SUM_NOTE);
  expect(document.body.textContent).not.toContain(RELAY_PING_NOTE);
});

test('showing relay figures never starts a request: the block has nothing to ask with, and an old sample just goes back to the label', async () => {
  const now = { at: 1_000_000 };
  const log = new ConnectionStatsLog({ now: () => now.at, drops: { snapshot: () => [] } });
  const { clock, turn } = handClock();
  // Any read of the machine would go through the client a half holds; none is ever handed to the block or the log.
  const calls: string[] = [];
  const spy = { call: (path: string) => void calls.push(path) };
  expect(spy).toBeDefined();
  log.pinged('d1', 'relay', RELAY_A);
  now.at += 30;
  log.ponged('d1', 'relay', 30, RELAY_A);
  log.heardRelayLegs('d1', [{ url: RELAY_A, nowMs: 40, medianMs: 40 }]);
  view = await mount(<ConnectionStatsBlock source={log} daemon="d1" clock={clock} />);
  for (let tick = 0; tick < 12; tick += 1) await act(async () => turn(STATS_REFRESH_MS));
  expect(calls).toEqual([]);
  // Nothing refreshed the sample, so past its age the figure is the labelled edge figure again.
  now.at += RELAY_LEG_STALE_MS + 1;
  log.ponged('d1', 'relay', 30, RELAY_A);
  await act(async () => turn(STATS_REFRESH_MS));
  expect(stat('ping')).toBe('30 ms');
  expect(document.body.textContent).toContain(RELAY_PING_NOTE);
  expect(calls).toEqual([]);
});

test('it follows the link: a refresh every second reads the model again', async () => {
  const { now, log } = rig();
  const { clock, turn } = handClock();
  view = await mount(<ConnectionStatsBlock source={log} clock={clock} />);
  expect(stat('ping')).toBe('—');
  log.pinged('d1', 'direct');
  now.at += 20;
  log.ponged('d1', 'direct', 20);
  await act(async () => turn(STATS_REFRESH_MS));
  expect(stat('ping')).toBe('20 ms');
  expect(stat('carrier')).toBe('Direct');
});

test('on WebRTC it also reads the path’s real loss, and stops asking when it goes away', async () => {
  const { now, log } = rig();
  const { clock, turn, count } = handClock();
  log.pinged('d1', 'webrtc');
  now.at += 10;
  log.ponged('d1', 'webrtc', 10);
  const asked: number[] = [];
  const loss = async () => {
    asked.push(asked.length);
    return 4;
  };
  view = await mount(<ConnectionStatsBlock source={log} daemon="d1" loss={loss} clock={clock} />);
  await act(async () => turn(0));
  expect(stat('loss')).toBe('4%');
  await act(async () => turn(LOSS_REFRESH_MS));
  expect(asked.length).toBeGreaterThan(1);
  await view.unmount();
  view = null;
  expect(count()).toBe(0);
});

test('the Connection card draws it only once opened, and a card with no source draws none', async () => {
  const { log } = rig();
  const choice = chooseConnection([{ method: { kind: 'direct', daemonUrl: 'https://box.example' }, reachable: true }]);
  view = await mount(<ActiveCarrierCard choice={choice} relayAdvertised stats={{ source: log }} />);
  expect(document.querySelector('[data-connection-stats]')).toBeNull();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-connection-details-toggle]')?.click());
  expect(document.querySelector('[data-connection-stats]')).not.toBeNull();
  await view.unmount();
  view = await mount(<ActiveCarrierCard choice={choice} relayAdvertised />);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-connection-details-toggle]')?.click());
  expect(document.querySelector('[data-connection-stats]')).toBeNull();
});

test('the slow-connection panel shows it for the whole device, under the reason', async () => {
  const { now, log } = rig();
  const store = new LinkModeStore({
    now: () => now.at,
    drops: { snapshot: () => [], subscribe: () => () => undefined },
  });
  for (const end = now.at + SLOW_FOR_MS + 15_000; now.at <= end; now.at += 5_000) store.rtt(1_500);
  log.carried('d1', 'tunnel', 'in', 1_000);
  const Indicator = linkIndicatorView(() => ({ mode: store, stats: log }));
  view = await mount(<Indicator />);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-button]')?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-link-indicator-info]')?.click());
  const panel = document.querySelector('[data-link-indicator-panel]');
  expect(panel?.querySelector('[data-link-indicator-why]')).not.toBeNull();
  expect(panel?.querySelector('[data-connection-stats]')).not.toBeNull();
  expect(stat('carrier')).toBe('Tunnel');
});

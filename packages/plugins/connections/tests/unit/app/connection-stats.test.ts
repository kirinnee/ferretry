/**
 * THE CONNECTION STATS MODEL (`app/lib/connection-stats.ts`): median ping, the missed-ping share, drops in the last hour
 * and throughput over the last 10 s — all read from what the sessions already reported, on a hand-moved clock.
 */
import { expect, test } from 'bun:test';
import type { CarrierDrop } from '../../../app/lib/carrier-drops.ts';
import {
  ConnectionStatsLog,
  DROPS_WINDOW_MS,
  MISSED_GRACE_MS,
  percentWords,
  pingWords,
  rateWords,
  RELAY_LEG_STALE_MS,
  THROUGHPUT_WINDOW_MS,
  utf8Length,
} from '../../../app/lib/connection-stats.ts';

const drop = (at: number, daemonId = 'd1'): CarrierDrop => ({
  at,
  daemonId,
  carrier: 'relay',
  purpose: 'requests',
  code: 1006,
  reason: '',
  livedMs: 1_000,
  lastHeardMs: 1_000,
  hidden: false,
  online: true,
});

const rig = (drops: CarrierDrop[] = []) => {
  const clock = { at: 1_000_000 };
  const log = new ConnectionStatsLog({ now: () => clock.at, drops: { snapshot: () => drops } });
  /** One ping every 5 s for `count` pings, each answered after `ms` unless `answered` says otherwise. */
  const pings = (count: number, ms: number, answered: (index: number) => boolean = () => true, daemonId = 'd1') => {
    for (let index = 0; index < count; index += 1) {
      log.pinged(daemonId, 'relay');
      if (answered(index)) {
        clock.at += ms;
        log.ponged(daemonId, 'relay', ms);
        clock.at += 5_000 - ms;
      } else clock.at += 5_000;
    }
  };
  return { clock, log, pings };
};

test('nothing recorded reads as no figure, zero drops and zero throughput', () => {
  const { log } = rig();
  expect(log.read()).toEqual({
    carrier: undefined,
    pingMs: undefined,
    medianMs: undefined,
    relayLegIncluded: false,
    missedPercent: undefined,
    drops: 0,
    inBytesPerSecond: 0,
    outBytesPerSecond: 0,
  });
});

test('ping is the newest answered round trip and the median is over the newest few, not the mean', () => {
  const { clock, log } = rig();
  for (const ms of [40, 900, 50, 60, 70]) {
    log.pinged('d1', 'webrtc');
    clock.at += ms;
    log.ponged('d1', 'webrtc', ms);
    clock.at += 1_000;
  }
  const stats = log.read();
  expect(stats.pingMs).toBe(70);
  expect(stats.medianMs).toBe(60);
  expect(stats.carrier).toBe('webrtc');
});

test('a round trip older than the detector keeps it is forgotten: ping reads as no figure', () => {
  const { clock, log } = rig();
  log.pinged('d1', 'direct');
  log.ponged('d1', 'direct', 30);
  clock.at += 60_000;
  expect(log.read().pingMs).toBeUndefined();
  expect(log.read().carrier).toBe('direct');
});

test('missed pings: all answered is 0%, a quarter unanswered is 25%', () => {
  const answered = rig();
  answered.pings(12, 40);
  answered.clock.at += MISSED_GRACE_MS;
  expect(answered.log.read().missedPercent).toBe(0);
  const lossy = rig();
  lossy.pings(12, 40, index => index % 4 !== 0);
  lossy.clock.at += MISSED_GRACE_MS;
  expect(lossy.log.read().missedPercent).toBe(25);
});

test('missed pings: a ping younger than the grace is not counted, and fewer than three pings say nothing', () => {
  const { clock, log } = rig();
  log.pinged('d1', 'relay');
  clock.at += 1_000;
  log.pinged('d1', 'relay');
  clock.at += 1_000;
  log.pinged('d1', 'relay');
  expect(log.read().missedPercent).toBeUndefined();
  // Three pings, none answered, but all inside the grace: still nothing to say.
  clock.at += MISSED_GRACE_MS - 3_000;
  expect(log.read().missedPercent).toBeUndefined();
  // Once they are old enough to have been answered they are missed.
  clock.at += 4_000;
  expect(log.read().missedPercent).toBe(100);
});

test('missed pings only look at the last five minutes', () => {
  const { clock, log, pings } = rig();
  pings(10, 40, () => false);
  clock.at += 6 * 60_000;
  pings(10, 40);
  clock.at += MISSED_GRACE_MS;
  expect(log.read().missedPercent).toBe(0);
});

test('drops counts the last hour only, one outage once, and one machine when asked for one', () => {
  const now = 1_000_000 + 3 * DROPS_WINDOW_MS;
  const drops = [
    // An hour and a half ago: out of the window.
    drop(now - 90 * 60_000),
    // One outage that ended three sessions within a few seconds: counts once.
    drop(now - 20 * 60_000),
    drop(now - 20 * 60_000 + 2_000),
    drop(now - 20 * 60_000 + 4_000),
    // A separate outage on another machine.
    drop(now - 5 * 60_000, 'd2'),
  ];
  const { clock, log } = rig(drops);
  clock.at = now;
  expect(log.read().drops).toBe(2);
  expect(log.read('d1').drops).toBe(1);
  expect(log.read('d2').drops).toBe(1);
});

test('throughput averages the last 10 s, in and out apart, and forgets older bytes', () => {
  const { clock, log } = rig();
  log.carried('d1', 'relay', 'in', 50_000);
  log.carried('d1', 'relay', 'out', 5_000);
  clock.at += 4_000;
  log.carried('d1', 'relay', 'in', 50_000);
  const stats = log.read();
  expect(stats.inBytesPerSecond).toBe(100_000 / (THROUGHPUT_WINDOW_MS / 1_000));
  expect(stats.outBytesPerSecond).toBe(500);
  clock.at += THROUGHPUT_WINDOW_MS + 1_000;
  expect(log.read().inBytesPerSecond).toBe(0);
  expect(log.read().outBytesPerSecond).toBe(0);
});

test('the device view adds every machine, and names the carrier of the newest thing heard', () => {
  const { clock, log } = rig();
  log.carried('d1', 'relay', 'in', 10_000);
  clock.at += 100;
  log.carried('d2', 'tunnel', 'in', 20_000);
  expect(log.read().inBytesPerSecond).toBe(3_000);
  expect(log.read().carrier).toBe('tunnel');
  expect(log.read('d1').carrier).toBe('relay');
  log.clearDaemon('d2');
  expect(log.read().inBytesPerSecond).toBe(1_000);
});

test('what is kept stays bounded: an hour of pings leaves only the last five minutes', () => {
  const { log, pings, clock } = rig();
  pings(720, 40);
  clock.at += MISSED_GRACE_MS;
  // 5 minutes of 5 s pings is 60; the read is over what is kept, so it is never more.
  expect(log.read().missedPercent).toBe(0);
});

test('utf8Length counts bytes, not characters', () => {
  for (const text of ['', 'fy-ping', 'héllo', '日本語', '😀 ok', 'a\ud800b'])
    expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
});

test('the words: ms, percent and rate, with a dash where there is no figure', () => {
  expect(pingWords(undefined)).toBe('—');
  expect(pingWords(41.6)).toBe('42 ms');
  expect(percentWords(undefined)).toBe('—');
  expect(percentWords(0)).toBe('0%');
  expect(rateWords(0)).toBe('0 B/s');
  expect(rateWords(812)).toBe('812 B/s');
  expect(rateWords(12_400)).toBe('12.4 KB/s');
  expect(rateWords(1_300_000)).toBe('1.3 MB/s');
});

/** A rig whose machine reports `leg` for its own link to Cloudflare, and counts how often it was asked. */
const legRig = (leg: { nowMs: number; medianMs: number } | undefined) => {
  const clock = { at: 1_000_000 };
  const asked: string[] = [];
  const log = new ConnectionStatsLog({
    now: () => clock.at,
    drops: { snapshot: () => [] },
    relayLeg: async id => {
      asked.push(id);
      return leg;
    },
  });
  return { clock, log, asked };
};

test("a relay ping is the device's own plus the machine's leg, summed, once the machine has reported it", async () => {
  const { clock, log, asked } = legRig({ nowMs: 40, medianMs: 30 });
  for (const ms of [30, 50, 70]) {
    log.pinged('d1', 'relay');
    clock.at += ms;
    log.ponged('d1', 'relay', ms);
    clock.at += 1_000;
  }
  expect(log.read('d1')).toMatchObject({ pingMs: 70, medianMs: 50, relayLegIncluded: false });
  await log.refreshRelayLeg('d1');
  expect(asked).toEqual(['d1']);
  expect(log.read('d1')).toMatchObject({ pingMs: 110, medianMs: 80, relayLegIncluded: true });
  expect(log.read()).toMatchObject({ pingMs: 110, medianMs: 80, relayLegIncluded: true });
});

test('with no figure from the machine, or a stale one, the relay ping stays the labelled edge figure', async () => {
  const none = legRig(undefined);
  none.log.pinged('d1', 'relay');
  none.log.ponged('d1', 'relay', 30);
  await none.log.refreshRelayLeg('d1');
  expect(none.log.read('d1')).toMatchObject({ pingMs: 30, relayLegIncluded: false });

  const stale = legRig({ nowMs: 40, medianMs: 40 });
  stale.log.pinged('d1', 'relay');
  stale.log.ponged('d1', 'relay', 30);
  await stale.log.refreshRelayLeg('d1');
  stale.clock.at += RELAY_LEG_STALE_MS - 1;
  stale.log.ponged('d1', 'relay', 30);
  expect(stale.log.read('d1')).toMatchObject({ pingMs: 70, relayLegIncluded: true });
  stale.clock.at += 2;
  stale.log.ponged('d1', 'relay', 30);
  expect(stale.log.read('d1')).toMatchObject({ pingMs: 30, relayLegIncluded: false });
});

test('another carrier is never summed, and a device-wide refresh asks only machines on a relay', async () => {
  const { log, asked } = legRig({ nowMs: 40, medianMs: 40 });
  log.pinged('direct-box', 'direct');
  log.ponged('direct-box', 'direct', 20);
  log.pinged('relay-box', 'relay');
  log.ponged('relay-box', 'relay', 30);
  await log.refreshRelayLeg();
  expect(asked).toEqual(['relay-box']);
  expect(log.read('direct-box')).toMatchObject({ carrier: 'direct', pingMs: 20, relayLegIncluded: false });
  expect(log.read('relay-box')).toMatchObject({ carrier: 'relay', pingMs: 70, relayLegIncluded: true });
});

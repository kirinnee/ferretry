/**
 * THE LINK SHAPER, proved before it measures anything (the bad-network rig, `tests/realworld/bad-network/`): a rig whose
 * link is wrong makes every number it prints wrong. The pure model is checked rule by rule; the TCP adapter is checked
 * through a real echo upstream on loopback.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { shaperHarness, total, waitUntil } from '../../support/shaper-echo.ts';
import {
  CLEAN,
  IDLE_LINK,
  type LinkProfile,
  PROFILE_A,
  PROFILE_B,
  SEGMENT_BYTES,
  schedule,
  seededRandom,
  segmentsOf,
  stallMs,
} from '../../../../../scripts/test/shaper/index.ts';

const never = (): number => 1;
const always = (): number => 0;
const profile = (over: Partial<LinkProfile>): LinkProfile => ({ ...CLEAN, ...over });

describe('the link model', () => {
  test('a chunk is split into 1,460 byte segments, the last one short', () => {
    expect(segmentsOf(0)).toEqual([]);
    expect(segmentsOf(1460)).toEqual([1460]);
    expect(segmentsOf(3000)).toEqual([1460, 1460, 80]);
    expect(SEGMENT_BYTES).toBe(1460);
  });

  test('latency: a segment leaves rtt/2 after it arrived, on an unlimited link', () => {
    const { departures } = schedule(IDLE_LINK, profile({ rttMs: 800 }), 1000, 100, never);
    expect(departures.map(part => part.releaseAt)).toEqual([1400]);
  });

  test('bandwidth: each segment occupies the link for its own bits, and the next one waits', () => {
    // 1,460 B at 64 kbps = 182.5 ms.
    const { departures, state } = schedule(IDLE_LINK, profile({ kbps: 64 }), 0, 2920, never);
    expect(departures.map(part => part.releaseAt)).toEqual([182.5, 365]);
    expect(state.freeAt).toBe(365);
  });

  test('bandwidth: a second chunk queues behind the first, and an idle link starts at the arrival', () => {
    const first = schedule(IDLE_LINK, profile({ kbps: 64 }), 0, 1460, never);
    const second = schedule(first.state, profile({ kbps: 64 }), 10, 1460, never);
    expect(second.departures[0]?.releaseAt).toBe(365);
    const later = schedule(second.state, profile({ kbps: 64 }), 5000, 1460, never);
    expect(later.departures[0]?.releaseAt).toBe(5182.5);
  });

  test('loss: a stalled segment holds itself and everything behind it for max(1 s, 2 × rtt)', () => {
    const lossy = profile({ rttMs: 0, loss: 0.5 });
    // The first segment stalls (0 < 0.5), the second does not (1 ≥ 0.5): it still waits behind the first.
    const draws = [0, 1];
    const { departures } = schedule(IDLE_LINK, lossy, 0, 2920, () => draws.shift() as number);
    expect(departures.map(part => [part.stalled, part.releaseAt])).toEqual([
      [true, 1000],
      [false, 1000],
    ]);
  });

  test('loss: the stall grows with the RTT once 2 × rtt passes one second', () => {
    expect(stallMs(profile({ rttMs: 100 }))).toBe(1000);
    expect(stallMs(PROFILE_A)).toBe(1600);
    expect(stallMs(PROFILE_B)).toBe(4000);
  });

  test('order is kept whatever the stalls', () => {
    const draws = seededRandom(7);
    const { departures } = schedule(IDLE_LINK, profile({ rttMs: 400, kbps: 256, loss: 0.3 }), 0, 60_000, draws);
    const times = departures.map(part => part.releaseAt);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(departures.some(part => part.stalled)).toBe(true);
  });

  test('the loss rate over many segments is close to the profile', () => {
    const draws = seededRandom(1);
    const { departures } = schedule(IDLE_LINK, profile({ loss: 0.1 }), 0, SEGMENT_BYTES * 5000, draws);
    const rate = departures.filter(part => part.stalled).length / departures.length;
    expect(rate).toBeGreaterThan(0.08);
    expect(rate).toBeLessThan(0.12);
  });

  test('a stalled segment on a 2 s link leaves after the stall plus half the RTT', () => {
    const { departures } = schedule(IDLE_LINK, profile({ rttMs: 2000, loss: 0.9999 }), 0, 1460, always);
    expect(departures[0]?.releaseAt).toBe(4000 + 1000);
  });
});

describe('the TCP shaper through a real echo upstream', () => {
  const harness = shaperHarness();
  afterEach(() => harness.stopAll());

  test('clean: bytes round trip and the counters count each direction', async () => {
    const shaper = harness.shaped(harness.echo().port, CLEAN);
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(5000).fill(7));
    await waitUntil(() => total(client.received) === 5000, 3000);
    expect(shaper.counters()).toEqual({ up: 5000, down: 5000, connections: 1 });
    shaper.resetCounters();
    expect(shaper.counters()).toEqual({ up: 0, down: 0, connections: 0 });
  });

  test('a down-only blackout still carries the request and loses the answer', async () => {
    const seen: number[] = [];
    const shaper = harness.shaped(harness.echo(seen).port, CLEAN);
    const client = await harness.dial(shaper.port);
    shaper.blackout('down');
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => seen.length === 1, 2000);
    await Bun.sleep(200);
    expect(total(client.received)).toBe(0);
    shaper.endBlackout();
    await waitUntil(() => client.closed(), 2000);
  });

  test('blackout: nothing is delivered, then every open connection is reset and a new one works', async () => {
    const shaper = harness.shaped(harness.echo().port, CLEAN);
    const client = await harness.dial(shaper.port);
    client.socket.write(new Uint8Array(10));
    await waitUntil(() => total(client.received) === 10, 2000);
    shaper.blackout();
    client.socket.write(new Uint8Array(10));
    await Bun.sleep(300);
    expect(total(client.received)).toBe(10);
    expect(client.closed()).toBe(false);
    shaper.endBlackout();
    await waitUntil(() => client.closed(), 2000);
    expect(shaper.openConnections()).toBe(0);
    const again = await harness.dial(shaper.port);
    again.socket.write(new Uint8Array(4));
    await waitUntil(() => total(again.received) === 4, 2000);
  });
});

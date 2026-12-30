import { describe, expect, test } from 'bun:test';
import { REST_AFTER_MS, REST_NET_MS, restGate } from '../../../src/poll/rest-gate.ts';

const world = (live: boolean | undefined) => {
  let at = 1_000_000;
  const feed = { on: live, tells: true, isLive: () => feed.on === true, tellsAll: () => feed.tells };
  const gate = restGate(live === undefined ? undefined : feed, () => at);
  return { gate, feed, pass: (ms: number) => (at += ms) };
};

describe('restGate', () => {
  test('keeps the beat until a read worked, and for the time after a stir; then reads once a minute', () => {
    const { gate, pass } = world(true);
    pass(REST_AFTER_MS);
    expect(gate.due()).toBe(true);
    gate.answered(true);
    expect(gate.due()).toBe(false);
    gate.stir();
    pass(REST_AFTER_MS - 1);
    expect(gate.due()).toBe(true);
    pass(1);
    expect(gate.due()).toBe(false);
    pass(15_000);
    expect(gate.due(50_000)).toBe(false);
    expect(gate.due(45_000)).toBe(true);
    pass(REST_NET_MS - REST_AFTER_MS - 15_000);
    expect(gate.due()).toBe(true);
    gate.answered(true);
    expect(gate.due()).toBe(false);
    gate.answered(false);
    expect(gate.due()).toBe(true);
  });

  test('never skips a turn with no feed, or while it is not live', () => {
    for (const live of [undefined, false]) {
      const { gate, pass } = world(live);
      gate.answered(true);
      pass(REST_AFTER_MS);
      expect(gate.due()).toBe(true);
    }
    const { gate, feed, pass } = world(true);
    gate.answered(true);
    pass(REST_AFTER_MS);
    expect(gate.due()).toBe(false);
    feed.on = false;
    expect(gate.due()).toBe(true);
  });

  test('a feed that opens late, for the first time too, is no reason to rest at once: a change before it was told by nobody', () => {
    const { gate, feed, pass } = world(false);
    pass(10 * REST_AFTER_MS);
    expect(gate.due()).toBe(true);
    gate.answered(true);
    feed.on = true;
    pass(3_000);
    expect(gate.due()).toBe(true);
    gate.answered(true);
    pass(REST_AFTER_MS - 3_001);
    expect(gate.due()).toBe(true);
    pass(1);
    expect(gate.due()).toBe(false);
    // The same where the daemon was only just known to tell all.
    feed.tells = false;
    expect(gate.due()).toBe(true);
    feed.tells = true;
    pass(REST_AFTER_MS - 1);
    expect(gate.due()).toBe(true);
    pass(1);
    expect(gate.due()).toBe(false);
  });

  test('never skips a turn beside a daemon that is not known to tell all a page reads', () => {
    const { gate, feed, pass } = world(true);
    gate.answered(true);
    pass(REST_AFTER_MS);
    expect(gate.due()).toBe(false);
    feed.tells = false;
    expect(gate.due()).toBe(true);
    // A feed that does not say either way (an older shell) is not known to tell.
    const silent = restGate({ isLive: () => true }, () => 1_000_000 + REST_AFTER_MS);
    silent.answered(true);
    expect(silent.due()).toBe(true);
  });

  test('a clock that went back makes the beat read, never wait', () => {
    const { gate, pass } = world(true);
    pass(REST_AFTER_MS);
    gate.answered(true);
    expect(gate.due()).toBe(false);
    pass(-600_000);
    expect(gate.due()).toBe(true);
  });
});

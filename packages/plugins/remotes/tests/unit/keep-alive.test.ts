import { describe, expect, test } from 'bun:test';
import type { CarrierDial } from '@ferretry/app/pair-client';
import { DEAD_AFTER_MS, keptAlive, PING_EVERY_MS } from '../../agent/keep-alive.ts';

/** One line whose far end and clock the test drives. */
function line() {
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const clock = { now: 0 };
  const sent: string[] = [];
  const closed: number[] = [];
  const ends: [number, string][] = [];
  const heard: string[] = [];
  let far: Parameters<CarrierDial>[0] | undefined;
  const dial: CarrierDial = events => {
    far = events;
    return {
      send: () => undefined,
      sendText: text => void sent.push(text),
      close: code => void closed.push(code ?? 0),
    };
  };
  const socket = keptAlive(dial, {
    now: () => clock.now,
    after: (ms, run) => {
      const timer = { at: clock.now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  })({
    onBinary: bytes => heard.push(`${bytes.length} bytes`),
    onText: text => heard.push(text),
    onClose: (code, reason) => ends.push([code, reason]),
  });
  const waiting = () => timers.filter(({ live }) => live);
  /** Time goes on, second by second, and what came due runs. */
  const pass = (ms: number): void => {
    for (let gone = 0; gone < ms; gone += 1_000) {
      clock.now += 1_000;
      for (const timer of waiting().filter(({ at }) => at <= clock.now)) {
        timer.live = false;
        timer.run();
      }
    }
  };
  if (far === undefined) throw new Error('not dialled');
  return { socket, far, sent, closed, ends, heard, pass, clock, waiting };
}

describe('the line to the relay', () => {
  test('is asked from its first word on, and everything that comes is handed on', () => {
    const { far, sent, pass, heard } = line();
    pass(60_000);
    expect(sent).toEqual([]);
    far.onBinary(new Uint8Array(3));
    for (let time = 0; time < 4; time += 1) {
      pass(PING_EVERY_MS);
      far.onText('fy-pong');
    }
    expect(sent).toEqual(['fy-ping', 'fy-ping', 'fy-ping', 'fy-ping']);
    expect(heard).toEqual(['3 bytes', 'fy-pong', 'fy-pong', 'fy-pong', 'fy-pong']);
  });

  test('is pinged well before the rendezvous would give it up', () => {
    expect(PING_EVERY_MS * 2).toBeLessThan(45_000);
  });

  test('is not dead while it is busy: every answer stands behind output and comes 35 seconds late', () => {
    const { far, ends, pass, sent } = line();
    far.onText('first');
    const answers: number[] = [];
    for (let second = 1; second <= 300; second += 1) {
      const before = sent.length;
      pass(1_000);
      if (sent.length > before) answers.push(second + 35);
      if (answers[0] === second) {
        answers.shift();
        far.onText('fy-pong');
      }
    }
    expect(ends).toEqual([]);
    // And while an answer is late it goes on asking, so the rendezvous goes on hearing it.
    expect(sent).toHaveLength(20);
  });

  test('that says nothing any more is ended here within a minute, once, and no timer stays', () => {
    const { far, ends, closed, pass, waiting } = line();
    far.onText('first');
    pass(PING_EVERY_MS + DEAD_AFTER_MS);
    expect(PING_EVERY_MS + DEAD_AFTER_MS).toBeLessThan(60_000);
    expect(ends).toEqual([[4408, 'nothing came from the relay for 40 s']]);
    expect(closed).toEqual([4408]);
    far.onClose(1006, 'the socket itself, later');
    far.onText('fy-pong');
    expect(ends).toHaveLength(1);
    expect(waiting()).toEqual([]);
  });

  test('a computer that slept asks once more before it says so', () => {
    for (const answers of [true, false]) {
      const { far, clock, ends, pass, sent } = line();
      far.onText('first');
      pass(PING_EVERY_MS);
      clock.now += 3_600_000;
      const before = sent.length;
      pass(1_000);
      expect(ends).toEqual([]);
      expect(sent.length).toBeGreaterThan(before);
      if (answers) far.onText('fy-pong');
      pass(DEAD_AFTER_MS);
      expect(ends).toHaveLength(answers ? 0 : 1);
    }
  });

  test.each(['this side', 'the other side'] as const)(
    'ended by %s: nothing is asked any more and no timer stays',
    who => {
      const { far, socket, ends, pass, sent, waiting } = line();
      far.onText('first');
      pass(PING_EVERY_MS);
      if (who === 'this side') socket.close(1000, 'left');
      far.onClose(1000, 'left');
      expect(waiting()).toEqual([]);
      pass(120_000);
      expect(sent).toHaveLength(1);
      expect(ends).toEqual([[1000, 'left']]);
    },
  );
});

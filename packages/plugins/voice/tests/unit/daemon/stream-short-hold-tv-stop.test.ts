import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { HeardWord, StreamStart } from '../../../contract/index.ts';
import { SHORT_HOLD } from '../../../daemon/lib/speaker/held-short.ts';
import type { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import type { ScoredWindow } from '../../../daemon/lib/speaker/reading.ts';
import { SpeakerGate } from '../../../daemon/lib/stream/speaker-gate.ts';
import { FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * PR 3735 (lead's blocker): the owner's "Stop." is never lost to the short-turn hold.
 *
 * A TV's turn over the reply holds the caller's "okay so" then "Stop.". Her first window (0-1.5 s, score 0.43: hers, but under the
 * 0.45 a short turn needs) holds her "Stop." (1.0-1.4 s) WHOLE, which is what the work stop (`stopInOtherTurn`) asks. But the word's
 * MIDDLE (1.2 s) falls in the stretch of the next window, another voice's, so the word list the gate judges (`mine`) drops it: the
 * words are the short "okay so", which scores as hers and is unsure, so the gate HELD them, and held before the stop was asked: the
 * caller's stop was lost (the ferret's work ran on). The stop is asked first now: it stops the work once and the short turn is
 * dropped (greyed, claimable), never held.
 */

const heard: readonly HeardWord[] = [
  { text: 'okay', startMs: 100, lastMs: 100, endMs: 500 },
  { text: 'so', startMs: 550, lastMs: 550, endMs: 950 },
  { text: 'Stop.', startMs: 1_000, lastMs: 1_000, endMs: 1_400 },
];
const windows: readonly ScoredWindow[] = [
  { startMs: 0, endMs: 1_500, score: 0.43, label: 'me' },
  { startMs: 50, endMs: 1_550, score: 0.05, label: 'other' },
];

/** A gate locked on the caller, with this turn's windows in (as `embedRest` leaves them), over the reply. */
function gate(): SpeakerGate {
  const g = new SpeakerGate(
    { speaker: new FakeEmbedder(), clock: fixedClock(), streamId: 'gate', log: { info: () => undefined } },
    () => undefined,
    () => undefined,
  );
  g.begin({
    t: 'start',
    v: 2,
    codec: 'opus',
    class: 'clean',
    purpose: 'chat',
    ferretId: 'f',
    session: 's',
    speaker: 'on',
  } as StreamStart);
  const lock = (g as unknown as { lock: SpeakerLock }).lock;
  let at = 0;
  for (let each = 0; each < 5; each += 1) {
    at += 750;
    lock.observe({ embedding: Float32Array.of(1, 0, 0, 0), seconds: 0.75, atMs: at });
  }
  lock.judge({ hasMe: true, best: 1, seconds: 3, atMs: at, overReply: false, words: 'a' });
  expect(g.locked).toBe(true);
  Object.assign(g, { windows: [...windows], audioMs: 1_550, overReply: true, turn: 2 });
  return g;
}

describe('a short turn the lock would hold does not swallow the caller’s stop', () => {
  test('her "okay so" + "Stop." (the stop held whole by her window, dropped from the words): the work is stopped once, nothing is held', () => {
    const g = gate();
    const text = g.mine({ text: 'okay so Stop. the game is on', words: heard });
    expect(text).toBe('okay so'); // her "Stop." fell in the other voice's stretch: the words the lock judges are the short ones
    let stops = 0;
    const verdict = g.judge(60_000, text, true, () => (stops += 1));
    expect(stops).toBe(1);
    expect(verdict).not.toBe(SHORT_HOLD);
    expect(verdict).toBe('speaker_unsure'); // dropped (greyed, claimable), not held
  });

  test('without a stop word in her window the same short turn is still held, and nothing is stopped', () => {
    const g = gate();
    const words = heard.filter(word => word.text !== 'Stop.');
    const text = g.mine({ text: 'okay so', words });
    let stops = 0;
    expect(g.judge(60_000, text, true, () => (stops += 1))).toBe(SHORT_HOLD);
    expect(stops).toBe(0);
  });
});

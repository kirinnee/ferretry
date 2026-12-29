import { describe, expect, test } from 'bun:test';
import { type PaceDocument, parsePace, ReplyPace } from '../../../daemon/lib/reply/pace.ts';

/** Whether this computer is too slow to speak: what calls it slow, what calls it fast again, and what is remembered. Every number is seconds of work per second of speech. */

const VOICE = 'native/abc/4';
const HOUR = 3_600_000;

function rig(stored?: PaceDocument, fails = false) {
  const disk: { document: PaceDocument | undefined; writes: number } = { document: stored, writes: 0 };
  const clock = { now: 1_000_000_000 };
  const logged: Readonly<Record<string, unknown>>[] = [];
  const make = () =>
    new ReplyPace(
      {
        read: async () => {
          if (fails) throw new Error('no disk');
          return disk.document;
        },
        write: async document => {
          disk.writes += 1;
          if (fails) throw new Error('no disk');
          disk.document = document;
        },
      },
      () => clock.now,
      { info: (_message, fields) => void logged.push(fields) },
    );
  const pace = make();
  /** One call: `seconds` of speech at `factor`, in pieces of 5 s. */
  const call = async (factor: number, seconds = 60, voice = VOICE, on = pace) => {
    for (let at = 0; at < seconds; at += 5) on.note(voice, factor * 5_000, 5_000);
    await on.called();
  };
  return { pace, disk, clock, logged, call, make };
}

describe('too slow to speak', () => {
  test('nothing measured is not slow', async () => {
    const r = rig();
    expect(await r.pace.of(VOICE)).toBe('fast');
    expect(r.disk.writes).toBe(0);
  });

  test('one call at 1.0 is slow; one at 0.9 is not, a second one in a row is; one between them that kept up starts the count over', async () => {
    const one = rig();
    await one.call(1);
    expect(await one.pace.of(VOICE)).toBe('slow');

    const two = rig();
    await two.call(0.9);
    expect(await two.pace.of(VOICE)).toBe('fast');
    await two.call(0.9);
    expect(await two.pace.of(VOICE)).toBe('slow');

    const between = rig();
    await between.call(0.9);
    await between.call(0.6);
    await between.call(0.9);
    expect(await between.pace.of(VOICE)).toBe('fast');
  });

  test('a call counts its whole work over its whole speech, never its worst piece, and only with 20 s of speech', async () => {
    const r = rig();
    r.pace.note(VOICE, 15_000, 5_000);
    for (let piece = 0; piece < 11; piece += 1) r.pace.note(VOICE, 1_500, 5_000);
    await r.pace.called();
    expect(await r.pace.of(VOICE)).toBe('fast');
    await r.call(3, 15);
    expect(await r.pace.of(VOICE)).toBe('fast');
  });

  test('short calls add up to one: whoever makes only those is found too, and a computer that keeps up is not', async () => {
    const slow = rig();
    await slow.call(1.2, 15);
    expect(await slow.pace.of(VOICE)).toBe('fast');
    await slow.call(1.2, 15);
    expect(await slow.pace.of(VOICE)).toBe('slow');
    // Judged once: the same speech does not count again.
    expect(slow.logged).toHaveLength(1);

    const mixed = rig();
    await mixed.call(1.2, 5);
    await mixed.call(0.3, 15);
    expect(await mixed.pace.of(VOICE)).toBe('fast');
  });

  test('a piece with no time or no sound says nothing', async () => {
    const r = rig();
    r.pace.note(VOICE, 0, 60_000);
    r.pace.note(VOICE, 60_000, 0);
    await r.pace.called();
    expect(r.disk.writes).toBe(0);
  });

  test('the line of an Install is slow from 1.0 on, and counts as one call between 0.85 and 1.0', async () => {
    const slow = rig();
    await slow.pace.proved(VOICE, 1);
    expect(await slow.pace.of(VOICE)).toBe('slow');

    const near = rig();
    await near.pace.proved(VOICE, 0.9);
    expect(await near.pace.of(VOICE)).toBe('fast');
    await near.call(0.86);
    expect(await near.pace.of(VOICE)).toBe('slow');

    const fast = rig();
    await fast.pace.proved(VOICE, 0.3);
    await fast.call(0.86);
    expect(await fast.pace.of(VOICE)).toBe('fast');
  });

  test('slow by calls is measured again after an hour, slow by a quiet line after a day', async () => {
    const calls = rig();
    await calls.call(1.3);
    calls.clock.now += HOUR - 1;
    expect(await calls.pace.of(VOICE)).toBe('slow');
    calls.clock.now += 1;
    expect(await calls.pace.of(VOICE)).toBe('due');

    const line = rig();
    await line.pace.proved(VOICE, 1.3);
    line.clock.now += 24 * HOUR - 1;
    expect(await line.pace.of(VOICE)).toBe('slow');
    line.clock.now += 1;
    expect(await line.pace.of(VOICE)).toBe('due');
  });

  test('measured again: 0.7 or less is fast, more is slow for a day', async () => {
    const busy = rig();
    await busy.call(1.3);
    busy.clock.now += HOUR;
    expect(await busy.pace.measured(VOICE, 0.7)).toBe(true);
    expect(await busy.pace.of(VOICE)).toBe('fast');

    const slow = rig();
    await slow.call(1.3);
    slow.clock.now += HOUR;
    expect(await slow.pace.measured(VOICE, 0.75)).toBe(false);
    slow.clock.now += 23 * HOUR;
    expect(await slow.pace.of(VOICE)).toBe('slow');
  });

  test('a call in this computer’s voice anyway: fast again at 0.7, not at 0.8, and a slow one does not make the time longer', async () => {
    const r = rig();
    await r.call(1.2);
    r.clock.now += 30 * 60_000;
    await r.call(0.8);
    await r.call(1.2);
    expect(await r.pace.of(VOICE)).toBe('slow');
    r.clock.now += 30 * 60_000;
    expect(await r.pace.of(VOICE)).toBe('due');
    await r.call(0.7);
    expect(await r.pace.of(VOICE)).toBe('fast');
  });

  test('a clock that was set back does not keep it slow', async () => {
    const r = rig();
    await r.call(1.2);
    r.clock.now -= 48 * HOUR;
    expect(await r.pace.of(VOICE)).toBe('due');
  });

  test('a restart remembers it; another engine, model or number of threads begins unmeasured', async () => {
    const r = rig();
    await r.call(1.2);
    const after = r.make();
    expect(await after.of(VOICE)).toBe('slow');
    expect(await after.of('native/abc/8')).toBe('fast');
    // A call that changed its voice in the middle counts only what the new one made.
    r.pace.note(VOICE, 90_000, 60_000);
    r.pace.note('native/abc/8', 5_000, 25_000);
    await r.pace.called();
    expect(await r.pace.of('native/abc/8')).toBe('fast');
  });

  test('a store that fails costs the memory over a restart, never the voice; the log has numbers only', async () => {
    const r = rig(undefined, true);
    expect(await r.pace.of(VOICE)).toBe('fast');
    await r.call(1.2);
    expect(await r.pace.of(VOICE)).toBe('slow');
    expect(r.logged).toEqual([{ factor: 1.2, slow: true, by: 'calls' }]);
  });

  test('a document this version cannot read is no document', () => {
    for (const raw of [undefined, null, [], 'x', {}, { voice: 3 }]) expect(parsePace(raw)).toBeUndefined();
    expect(parsePace({ voice: VOICE, slow: { at: 5, by: 'guess' }, near: 'yes' })).toEqual({ voice: VOICE });
    expect(parsePace({ voice: VOICE, slow: { at: Number.NaN, by: 'calls' } })).toEqual({ voice: VOICE });
    const whole: PaceDocument = { voice: VOICE, slow: { at: 5, by: 'line' }, near: true };
    expect(parsePace(whole)).toEqual(whole);
  });
});

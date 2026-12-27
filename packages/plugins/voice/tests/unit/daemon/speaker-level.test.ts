import { describe, expect, test } from 'bun:test';
import {
  encodeLevelFrame,
  decodeLevelFrame,
  type SpeakerLevel,
  SPEAK_FRAME_BYTES,
  StreamStartSchema,
} from '../../../contract/index.ts';
import { barsOf, lockAt } from '../../../daemon/lib/speaker/levels.ts';
import { PrintKeeper } from '../../../daemon/lib/speaker/keep.ts';
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { callerStretch, TurnAudio } from '../../../daemon/lib/speaker/stretch.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
import { CALLER, chat, FakeEmbedder, NEAR, rig, started, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * HOW STRICT THE LOCK IS (owner, 2026-12-26: "for lock sensitivity, can you let us control it too?"): three levels, `normal` being today's
 * bars byte for byte. The values are REPLAYED measures (PR 3697), never live ones.
 */

const BARS = ['otherScore', 'stageTwoMidScore', 'stageTwoLongScore'] as const;
const words = (voice: Float32Array): string => (voice === CALLER ? 'please check the build' : 'yeah');

describe('the bars of a level', () => {
  test('normal IS today: the very same bars, deep-equal', () => {
    expect(barsOf('normal')).toBe(SPEAKER_THRESHOLDS);
    expect(barsOf()).toBe(SPEAKER_THRESHOLDS);
    expect(barsOf('normal')).toEqual(SPEAKER_THRESHOLDS);
  });

  test('loose has every bar at or under normal, strict at or over it, and the three never differ in any other bar', () => {
    for (const bar of BARS) {
      expect(barsOf('loose')[bar]).toBeLessThanOrEqual(barsOf('normal')[bar]);
      expect(barsOf('strict')[bar]).toBeGreaterThanOrEqual(barsOf('normal')[bar]);
    }
    for (const level of ['loose', 'strict'] as const) {
      const rest = (bars: object): object =>
        Object.fromEntries(Object.entries(bars).filter(([key]) => !BARS.some(bar => bar === key)));
      expect(rest(barsOf(level))).toEqual(rest(SPEAKER_THRESHOLDS));
    }
  });

  test('the values are the replayed ones, and each level moves only what it was measured to move', () => {
    expect(barsOf('loose')).toEqual({ ...SPEAKER_THRESHOLDS, stageTwoLongScore: 0.46 });
    expect(barsOf('strict')).toEqual({
      ...SPEAKER_THRESHOLDS,
      otherScore: 0.36,
      stageTwoMidScore: 0.48,
      stageTwoLongScore: 0.51,
    });
  });

  test('stage 2 cuts the caller stretch with the bars it is given, not the default ones', () => {
    const windows = [{ startMs: 0, endMs: 1_500, score: 0.9, label: 'me' as const }];
    const audio = new TurnAudio();
    audio.push(new Float32Array(16_000 * 9));
    const given = { ...SPEAKER_THRESHOLDS, stageTwoMaxSeconds: 1 };
    expect(callerStretch(windows, audio, 9_000, given)?.seconds).toBeLessThan(2);
    expect(callerStretch(windows, audio, 9_000)?.seconds).toBeGreaterThan(
      callerStretch(windows, audio, 9_000, given)?.seconds ?? 0,
    );
  });
});

describe('the level frame and the start record', () => {
  test('a level frame is one fixed-size text frame and reads back; another kind of frame is not one', () => {
    for (const level of ['loose', 'normal', 'strict'] as const) {
      const text = encodeLevelFrame({ t: 'level', level });
      expect(new TextEncoder().encode(text).byteLength).toBe(SPEAK_FRAME_BYTES);
      expect(decodeLevelFrame(text)).toEqual({ t: 'level', level });
    }
    expect(decodeLevelFrame(JSON.stringify({ t: 'claim', turn: 1 }).padEnd(SPEAK_FRAME_BYTES))).toBeUndefined();
    expect(() => decodeLevelFrame(JSON.stringify({ t: 'level', level: 'wild' }).padEnd(SPEAK_FRAME_BYTES))).toThrow();
  });

  test('the start record is additive: an older page that sends no level still starts, and the level is one of the three', () => {
    const { speaker: _speaker, ...older } = chat;
    expect(StreamStartSchema.safeParse(chat).success).toBe(true);
    expect(StreamStartSchema.safeParse(older).success).toBe(true);
    for (const level of ['loose', 'normal', 'strict']) {
      expect(StreamStartSchema.safeParse({ ...chat, speakerLevel: level }).success).toBe(true);
    }
    expect(StreamStartSchema.safeParse({ ...chat, speakerLevel: 'wild' }).success).toBe(false);
  });
});

/** A caller turn, then a short other-voice "yeah" just after it that scores .34 (between normal's bar .30 and strict's .36). */
async function sentAfterNear(
  level: SpeakerLevel | undefined,
  prints?: ReturnType<PrintKeeper['forDevice']>,
): Promise<number> {
  const record = level === undefined ? chat : { ...chat, speakerLevel: level };
  const { r, fake } = await started({ words, ...(prints === undefined ? {} : { prints }) }, record);
  await turn(r, fake, CALLER);
  await turn(r, fake, NEAR, 700);
  return r.sent.length;
}

describe('a turn between the bars is decided differently by the levels', () => {
  test('normal lets the short turn in, strict drops it', async () => {
    expect(await sentAfterNear(undefined)).toBe(2);
    expect(await sentAfterNear('normal')).toBe(2);
    expect(await sentAfterNear('strict')).toBe(1);
  });

  test('a change during the call counts from the next sentence', async () => {
    const { r, fake } = await started({ words });
    await turn(r, fake, CALLER);
    r.stream.fromClient(encodeLevelFrame({ t: 'level', level: 'strict' }));
    await turn(r, fake, NEAR, 700);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
    r.stream.fromClient(encodeLevelFrame({ t: 'level', level: 'normal' }));
    await r.talk(1_000);
    await turn(r, fake, NEAR, 700);
    expect(r.sent).toHaveLength(2);
  });

  test('a level frame before the lock exists, or on a stream with the lock off, is taken and changes nothing', async () => {
    const off = await started({ words }, { ...chat, speaker: 'off' });
    off.r.stream.fromClient(encodeLevelFrame({ t: 'level', level: 'strict' }));
    await turn(off.r, off.fake, CALLER);
    expect(off.r.sent).toHaveLength(1);
  });
});

describe('the machine log names the level in force', () => {
  const lockLines = (logs: readonly { readonly message: string; readonly fields?: Record<string, unknown> }[]) =>
    logs.filter(line => line.message === 'voice.stream.speaker').map(line => line.fields ?? {});

  test('a judged turn carries the word of the level (normal when none was asked), and a change during the call is a line of its own', async () => {
    const normal = await started({ words });
    await turn(normal.r, normal.fake, CALLER);
    expect(
      lockLines(normal.r.logs)
        .filter(fields => typeof fields['turn'] === 'number')
        .map(fields => fields['level']),
    ).toEqual(['normal']);

    const { r, fake } = await started({ words }, { ...chat, speakerLevel: 'strict' });
    await turn(r, fake, CALLER);
    r.stream.fromClient(encodeLevelFrame({ t: 'level', level: 'loose' }));
    await r.talk(1_000);
    await turn(r, fake, CALLER);
    const lines = lockLines(r.logs);
    expect(lines.filter(fields => typeof fields['turn'] === 'number').map(fields => fields['level'])).toEqual([
      'strict',
      'loose',
    ]);
    expect(lines.filter(fields => typeof fields['turn'] !== 'number' && fields['level'] !== undefined)).toEqual([
      { stream: expect.any(String), level: 'loose' },
    ]);
    // Only the word: no bar, no number of the level.
    expect(JSON.stringify(lines)).not.toMatch(/otherScore|stageTwo/u);
  });

  test('a level frame on a stream whose lock is off writes no line', async () => {
    const off = await started({ words }, { ...chat, speaker: 'off' });
    off.r.stream.fromClient(encodeLevelFrame({ t: 'level', level: 'strict' }));
    await off.r.talk(500);
    expect(lockLines(off.r.logs).some(fields => fields['level'] !== undefined)).toBe(false);
  });
});

describe('a reopen of the call', () => {
  test('the kept lock takes the level of the NEW stream, whichever it was kept at', async () => {
    const keeper = new PrintKeeper();
    const prints = keeper.forDevice('device:a', () => 0);
    const strict = await started({ words, prints }, { ...chat, speakerLevel: 'strict' });
    await turn(strict.r, strict.fake, CALLER);
    strict.r.stream.close();

    // The second stream asks for normal: the print is the same, the bars are normal's, so the short turn is let in.
    const fake = new FakeEmbedder();
    const second = await rig({ speaker: fake, prints, words });
    second.start(chat);
    await second.talk(1_500);
    await turn(second, fake, CALLER);
    await turn(second, fake, NEAR, 700);
    expect(second.sent).toHaveLength(2);
    second.stream.close();

    // And the other way round: the print kept at normal, the stream reopened at strict.
    const thirdFake = new FakeEmbedder();
    const third = await rig({ speaker: thirdFake, prints, words });
    third.start({ ...chat, speakerLevel: 'strict' });
    await third.talk(1_500);
    await turn(third, thirdFake, CALLER);
    await turn(third, thirdFake, NEAR, 700);
    expect(third.sent).toHaveLength(1);
  });

  test('lockAt gives a new lock or the kept one the bars of the level asked for', () => {
    const kept = new SpeakerLock(barsOf('strict'));
    expect(lockAt(kept, undefined)).toBe(kept);
    expect(kept.t).toBe(SPEAKER_THRESHOLDS);
    expect(lockAt(undefined, 'loose').t).toEqual(barsOf('loose'));
    expect(lockAt(kept, 'strict').t).toEqual(barsOf('strict'));
  });
});

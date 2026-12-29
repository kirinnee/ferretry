import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  type ReplySpeakerApi,
  encodeDropFrame,
  encodeHushFrame,
  encodePlayedFrame,
  encodeSpeakFrame,
} from '../../../contract/index.ts';
import { ReplyOut, SEND_AHEAD_MS } from '../../../daemon/lib/stream/reply-out.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * SENDING AHEAD: finished sound goes down before its time, up to two seconds of playing, so a connection that stops for a moment is
 * not heard. These rows drive `ReplyOut` as the stream does: one unit at each 200 ms tick, then the units that may go ahead.
 */

const settle = async (): Promise<void> => {
  for (let round = 0; round < 12; round += 1) await nextTurn();
};

const rig = async (options: { slow?: boolean; perChar?: number; fail?: string } = {}) => {
  const clock = fixedClock();
  const backlog = { bytes: 0 };
  const sent: { at: number; id: number; samples: number; failed?: string }[] = [];
  const reply: ReplySpeakerApi = {
    view: async () => ({ state: 'ready' }) as Awaited<ReturnType<ReplySpeakerApi['view']>>,
    warm: async () => undefined,
    speak: async text => {
      if (options.fail !== undefined && text.includes(options.fail)) throw new Error('no');
      return { samples: new Float32Array(text.length * (options.perChar ?? 1_600)).fill(0.5), speakMs: 1 };
    },
  };
  const take = (): boolean => {
    const sound = out.nextSound();
    if (sound === undefined) return false;
    const { id, samples, next, failed } = sound.audio;
    sent.push({ at: clock.nowMs(), id, samples, ...(failed === undefined ? {} : { failed }) });
    if (next !== undefined) sent.push({ at: clock.nowMs(), id: next.id, samples: next.samples });
    return true;
  };
  const tick = (): void => {
    take();
    for (let left = out.aheadUnits(); left > 0; left -= 1) if (!take()) return;
  };
  const out: ReplyOut = new ReplyOut({
    reply,
    clock,
    streamId: 'ahead',
    log: { info: () => undefined },
    ended: () => false,
    slowClass: () => options.slow === true,
    noteSoon: () => undefined,
    pauseMs: () => 1_000,
    encode: async samples => Array.from({ length: Math.ceil(samples.length / 640) }, () => Uint8Array.of(1)),
    backlogBytes: () => backlog.bytes,
    backlogLimitBytes: () => 18_240,
    areaBytes: () => 800,
    soundReady: tick,
  });
  out.begin();
  await settle();
  const began = clock.nowMs();
  /** Milliseconds of playing sent so far (of one line). */
  const ms = (id?: number): number =>
    sent.filter(each => id === undefined || each.id === id).reduce((sum, each) => sum + each.samples / 16, 0);
  return {
    out,
    clock,
    backlog,
    sent,
    ms,
    /** The time since the stream began. */
    now: () => clock.nowMs() - began,
    began,
    speak: async (id: number, text: string) => {
      out.onFrame(encodeSpeakFrame({ t: 'speak', id, text }));
      await settle();
    },
    run: async (span: number) => {
      for (let at = 0; at < span; at += 200) {
        await clock.advance(200);
        await settle();
        tick();
      }
    },
  };
};

/** 60 characters: 6 s of sound at a tenth of a second a character. */
const SIX_SECONDS = 'a'.repeat(60);

describe('sending ahead', () => {
  test('finished sound is with the phone up to two seconds before it plays, never more, and all of it arrives', async () => {
    const r = await rig();
    await r.speak(0, SIX_SECONDS);
    expect(r.sent[0]?.at).toBe(r.began);
    await r.run(200);
    for (let at = 200; at < 3_800; at += 200) {
      const ahead = r.ms() - r.now();
      expect(ahead).toBeGreaterThanOrEqual(SEND_AHEAD_MS);
      expect(ahead).toBeLessThanOrEqual(SEND_AHEAD_MS + 200);
      await r.run(200);
    }
    await r.run(3_000);
    expect(r.ms()).toBe(6_000);
  });

  test('the counts at the end of the call are what the page heard, not when the machine sent: sent ahead is no hole there, and a page that said nothing is not known', async () => {
    const r = await rig();
    await r.speak(0, SIX_SECONDS);
    await r.run(8_000);
    await r.speak(1, SIX_SECONDS);
    await r.run(6_000);
    expect(r.out.counts()).toMatchObject({ lines: 2, firstSoundMs: 0, heard: undefined });
    r.out.onFrame(encodePlayedFrame({ gaps: 0, longestGapMs: 0, gapMs: 0, pauses: 1, pauseMs: 1_950, unseen: 0 }));
    expect(r.out.counts().heard).toEqual({ gaps: 0, longestGapMs: 0, gapMs: 0, pauses: 1, pauseMs: 1_950 });
  });

  test('the two seconds are PLAYING time: speech made four times as fast (a quarter of the sound) is as far ahead', async () => {
    const r = await rig({ perChar: 400 });
    await r.speak(0, 'a'.repeat(240));
    await r.run(1_000);
    expect(r.ms() - r.now()).toBeGreaterThanOrEqual(SEND_AHEAD_MS);
    expect(r.ms() - r.now()).toBeLessThanOrEqual(SEND_AHEAD_MS + 200);
  });

  test('a connection that does not carry what it has is given nothing ahead', async () => {
    const r = await rig();
    r.backlog.bytes = 1_825;
    await r.speak(0, SIX_SECONDS);
    await r.run(1_000);
    expect(r.sent).toHaveLength(6);
    r.backlog.bytes = 0;
    await r.run(200);
    expect(r.ms() - r.now()).toBeGreaterThanOrEqual(SEND_AHEAD_MS);
  });

  test('the slow link class goes ahead by one unit a tick, never in one burst', async () => {
    const r = await rig({ slow: true });
    await r.speak(0, SIX_SECONDS);
    expect(r.sent).toHaveLength(2);
    await r.run(600);
    expect(r.sent).toHaveLength(8);
    await r.run(2_400);
    expect(r.ms() - r.now()).toBeLessThanOrEqual(SEND_AHEAD_MS + 200);
  });

  test('a line that failed never overtakes the sound before it', async () => {
    const r = await rig({ fail: 'boom' });
    await r.speak(0, 'a'.repeat(15));
    await r.speak(1, 'boom');
    await r.run(1_000);
    expect(r.ms(0)).toBe(1_500);
    expect(r.sent.some(each => each.failed !== undefined)).toBe(false);
    await r.run(600);
    expect(r.sent.at(-1)).toMatchObject({ id: 1, failed: 'reply_voice_failed' });
    expect((r.sent.at(-1)?.at ?? 0) - r.began).toBeGreaterThanOrEqual(1_300);
  });

  test('sound that is with the phone and has not played yet is not "what the reply said": nor is it after a stop', async () => {
    const r = await rig();
    await r.speak(0, 'a'.repeat(10));
    await r.speak(1, 'later words');
    await r.run(400);
    expect(r.ms(1)).toBeGreaterThan(0);
    // 0.4 s in: line 1 plays from 1.0 s on.
    expect(r.out.echoWords(r.clock.nowMs())).toEqual(['aaaaaaaaaa']);
    expect(r.out.playingAt(r.began + 1_700)).toBe(true);
    r.out.onFrame(encodeHushFrame());
    expect(r.out.playingAt(r.began + 1_700)).toBe(false);
    await r.run(1_000);
    expect(r.out.echoWords(r.clock.nowMs())).not.toContain('later');
  });

  test('a line taken back after its sound went down: what follows it is reckoned to play that much sooner', async () => {
    const r = await rig();
    await r.speak(0, 'a'.repeat(5));
    await r.speak(1, 'b'.repeat(5));
    await r.speak(2, 'c'.repeat(5));
    await r.run(200);
    expect(r.ms()).toBe(1_500);
    r.out.onFrame(encodeDropFrame(1));
    // Half a second less: the reply now ends at 1.0 s, so there is room for more and nobody is "talked over" after it.
    expect(r.out.sinceEndMs(r.began + 1_000)).toBe(0);
  });

  test('a phone about to run dry gets new sound at once, not at the next tick', async () => {
    const r = await rig();
    await r.speak(0, 'a');
    await r.clock.advance(50);
    await r.speak(1, 'b');
    expect(r.sent.map(each => [each.id, each.at - r.began])).toEqual([
      [0, 0],
      [1, 50],
    ]);
  });
});

import { describe, expect, test } from 'bun:test';
import { createSessionVoice, createWaitingMeter } from '../../../app/lib/voice-mode/session-voice.ts';

/**
 * ONE VOICE, ALWAYS (owner 2026-12-24: "it always switch between two voices"). The browser's voice reads only when the person chose
 * it, when the machine has no reply voice installed, or when this device cannot play the machine's sound: decided once, before the
 * first sound, for the whole call. A machine that HAS a reply voice is never replaced; a broken one speaks nothing and says so.
 */

const rig = () => {
  const events: [boolean, string | undefined][] = [];
  const voice = createSessionVoice((broken, reason) => void events.push([broken, reason]));
  return { voice, events };
};
const settled = { phone: false, decoderFailed: false };

describe('the session voice decision', () => {
  test('a machine with a reply voice installed keeps it: late sound, a refusal and a failed line never move it', () => {
    const r = rig();
    r.voice.settle(true);
    r.voice.onReply('loading');
    r.voice.onSpeech({ id: 0, event: 'started' });
    r.voice.onSpeech({ id: 1, event: 'failed', code: 'queue_full' });
    r.voice.onSpeech({ id: 2, event: 'failed', code: 'reply_voice_failed' });
    r.voice.onSpeech({ id: 3, event: 'finished' });
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.events).toEqual([]);
  });

  test('a machine with NO reply voice installed has the phone’s voice for the whole call, silently, whatever the stream says later', () => {
    const r = rig();
    r.voice.settle(false);
    r.voice.onReply('ready');
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.events).toEqual([]);
  });

  test('nothing is decided before the read answers: the machine’s voice is the one, whatever the first reply state says', () => {
    const r = rig();
    r.voice.onReply('absent');
    expect(r.voice.reading(settled)).toBe('machine');
    r.voice.settle(true);
    expect(r.voice.reading(settled)).toBe('machine');
  });

  test('a read that failed leaves it to the first reply state: absent is the phone’s, ready is the machine’s, and that is decided once', () => {
    const absent = rig();
    absent.voice.onReply('absent');
    absent.voice.settle(undefined);
    absent.voice.onReply('ready');
    expect(absent.voice.reading(settled)).toBe('device');
    const ready = rig();
    ready.voice.settle(undefined);
    ready.voice.onReply('ready');
    ready.voice.onReply('absent');
    expect(ready.voice.reading(settled)).toBe('machine');
  });

  test('the decision is made once: a later answer changes nothing', () => {
    const r = rig();
    r.voice.settle(true);
    r.voice.settle(false);
    expect(r.voice.reading(settled)).toBe('machine');
  });

  test('a decoder that cannot play the machine’s sound has the phone’s voice for the whole call', () => {
    const r = rig();
    r.voice.settle(true);
    expect(r.voice.reading({ phone: false, decoderFailed: true })).toBe('device');
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.events).toEqual([]);
  });

  test('the person choosing the phone reads on the phone and leaves the decision alone', () => {
    const r = rig();
    r.voice.settle(true);
    expect(r.voice.reading({ phone: true, decoderFailed: false })).toBe('device');
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.events).toEqual([]);
  });
});

describe('a broken machine voice speaks nothing and says so once, and the next line tries it again', () => {
  test('absent after the machine was kept: said once, never the phone’s, and a line that starts again ends the sentence', () => {
    const r = rig();
    r.voice.settle(true);
    r.voice.onReply('ready');
    r.voice.onReply('absent');
    r.voice.onReply('absent');
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.events).toEqual([[true, 'reply_absent']]);
    r.voice.onReply('ready');
    r.voice.onSpeech({ id: 5, event: 'started' });
    expect(r.events).toEqual([
      [true, 'reply_absent'],
      [false, undefined],
    ]);
  });

  test('a line that fails absent or slow is a broken voice; a failure with no such code is a plain refusal', () => {
    for (const [code, broken] of [
      ['reply_voice_absent', true],
      ['reply_voice_slow', true],
      [undefined, false],
    ] as const) {
      const r = rig();
      r.voice.settle(true);
      r.voice.onSpeech({ id: 0, event: 'failed', ...(code === undefined ? {} : { code }) });
      expect(r.voice.reading(settled)).toBe('machine');
      expect(r.events).toEqual(broken ? [[true, code]] : []);
    }
  });

  test('a voice that was never the machine’s has nothing to break', () => {
    const r = rig();
    r.voice.settle(false);
    r.voice.onReply('absent');
    r.voice.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_absent' });
    expect(r.events).toEqual([]);
  });
});

describe('the waiting meter', () => {
  test('one flag for a reading or a live line waiting, cleared with the stream', () => {
    const shown: boolean[] = [];
    const meter = createWaitingMeter(waiting => void shown.push(waiting));
    meter.reading(true);
    meter.lines(true);
    meter.reading(false);
    meter.lines(false);
    meter.lines(true);
    meter.clear();
    expect(shown).toEqual([true, true, true, false, true, false]);
  });
});

describe('the decision is waited for, at most a short time (castiel 2026-12-26)', () => {
  test('whenDecided runs once, when the read answers, in order; a cancelled wait never runs', () => {
    const r = rig();
    const ran: string[] = [];
    expect(r.voice.decided()).toBe(false);
    r.voice.whenDecided(() => void ran.push('a'));
    const stop = r.voice.whenDecided(() => void ran.push('b'));
    r.voice.whenDecided(() => void ran.push('c'));
    stop();
    r.voice.settle(undefined);
    expect(ran).toEqual(['a', 'c']);
    expect(r.voice.decided()).toBe(true);
    r.voice.settle(false);
    expect(ran).toEqual(['a', 'c']);
  });

  test('a read that ran out of time leaves the first reply state to decide; a call whose device cannot decode is decided at once', () => {
    const r = rig();
    r.voice.settle(undefined);
    expect(r.voice.reading(settled)).toBe('machine');
    r.voice.onReply('absent');
    expect(r.voice.reading(settled)).toBe('device');
    const deaf = rig();
    let released = false;
    deaf.voice.whenDecided(() => {
      released = true;
    });
    expect(deaf.voice.reading({ phone: false, decoderFailed: true })).toBe('device');
    expect(released).toBe(true);
  });
});

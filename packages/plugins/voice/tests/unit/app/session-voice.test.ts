import { describe, expect, test } from 'bun:test';
import { createSessionVoice, createWaitingMeter } from '../../../app/lib/voice-mode/session-voice.ts';

/** One voice per session: chosen once, moved to the phone only when the machine's voice is gone, never moved back. */

const rig = () => {
  const gone: [string, boolean][] = [];
  const voice = createSessionVoice((reason, say) => void gone.push([reason, say]));
  return { voice, gone };
};
const settled = { phone: false, decoderFailed: false };

describe('the session voice lock', () => {
  test('ready or loading chooses the machine, and nothing about late sound or a refusal moves it', () => {
    for (const state of ['ready', 'loading'] as const) {
      const r = rig();
      r.voice.onReply(state);
      r.voice.onSpeech({ id: 0, event: 'started' });
      r.voice.onSpeech({ id: 1, event: 'failed', code: 'queue_full' });
      r.voice.onSpeech({ id: 2, event: 'failed', code: 'reply_voice_failed' });
      r.voice.onSpeech({ id: 3, event: 'finished' });
      expect(r.voice.reading(settled)).toBe('machine');
      expect(r.gone).toEqual([]);
    }
  });

  test('a first reply state of absent chooses the phone with nothing said, and a later ready does not move it back', () => {
    const r = rig();
    r.voice.onReply('absent');
    expect(r.voice.reading(settled)).toBe('device');
    r.voice.onReply('ready');
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.gone).toEqual([]);
  });

  test('absent after the machine was chosen moves it once, says so, and a later ready does not move it back', () => {
    const r = rig();
    r.voice.onReply('ready');
    r.voice.onReply('absent');
    r.voice.onReply('absent');
    r.voice.onReply('ready');
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.gone).toEqual([['reply_absent', true]]);
  });

  test('a line that fails absent or slow moves it, by its own code; a failure with no code is a plain refusal and does not', () => {
    for (const [code, reason] of [
      ['reply_voice_absent', 'reply_voice_absent'],
      ['reply_voice_slow', 'reply_voice_slow'],
      [undefined, 'reply_voice_absent'],
    ] as const) {
      const r = rig();
      r.voice.onReply('ready');
      r.voice.onSpeech({ id: 0, event: 'failed', ...(code === undefined ? {} : { code }) });
      expect(r.voice.reading(settled)).toBe(code === undefined ? 'machine' : 'device');
      expect(r.gone).toEqual(code === undefined ? [] : [[reason, true]]);
    }
  });

  test('a gone line before any reply state chooses the phone silently', () => {
    const r = rig();
    r.voice.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_absent' });
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.gone).toEqual([]);
  });

  test("a decoder that cannot play the machine's sound moves it, logged but not said (its own note says so)", () => {
    const r = rig();
    r.voice.onReply('ready');
    expect(r.voice.reading({ phone: false, decoderFailed: true })).toBe('device');
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.gone).toEqual([['decoder_failed', false]]);
  });

  test('the person choosing the phone reads on the phone and leaves the lock alone', () => {
    const r = rig();
    r.voice.onReply('ready');
    expect(r.voice.reading({ phone: true, decoderFailed: false })).toBe('device');
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.gone).toEqual([]);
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

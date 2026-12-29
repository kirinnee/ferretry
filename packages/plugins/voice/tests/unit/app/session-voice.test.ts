import { describe, expect, test } from 'bun:test';
import {
  createSessionVoice,
  createWaitingMeter,
  type DeviceCall,
  deviceCallSentence,
  findLocalVoice,
  LOAD_LIMIT_MS,
} from '../../../app/lib/voice-mode/session-voice.ts';

/**
 * ONE VOICE, ALWAYS (a computer too slow to speak too). The computer
 * says on the stream whether it speaks; decided once, before the first sound, for the whole call. A computer's voice that breaks in the
 * middle speaks nothing and says so: nobody takes over.
 */

const rig = (options: { voices?: boolean | 'late' } = {}) => {
  const events: [boolean, string | undefined][] = [];
  const calls: (DeviceCall | null)[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const search: { found?: (has: boolean) => void } = {};
  const voice = createSessionVoice({
    onBroken: (broken, reason) => void events.push([broken, reason]),
    onDevice: call => void calls.push(call),
    findVoice: found => {
      if (options.voices === 'late') search.found = found;
      else found(options.voices !== false);
    },
    after: (fn, ms) => {
      const timer = { fn, ms, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  return { voice, events, calls, timers, search, waiting: () => timers.filter(timer => timer.live) };
};
const settled = { phone: false, decoderFailed: false };

describe('the call decides once, before its first sound', () => {
  test('ready is the computer’s call: late sound, a refusal and a failed line never move it', () => {
    const r = rig();
    r.voice.onReply('loading');
    expect(r.voice.decided()).toBe(false);
    r.voice.onReply('ready');
    r.voice.onSpeech({ id: 0, event: 'started' });
    r.voice.onSpeech({ id: 1, event: 'failed', code: 'queue_full' });
    r.voice.onSpeech({ id: 2, event: 'failed', code: 'reply_voice_failed' });
    r.voice.onSpeech({ id: 3, event: 'finished' });
    expect(r.voice.reading(settled)).toBe('machine');
    expect([r.events, r.calls]).toEqual([[], []]);
  });

  for (const why of ['too_slow', 'not_started', 'not_installed'] as const)
    test(`absent (${why}) is this device’s call, said once, whatever the stream says later`, () => {
      const r = rig();
      r.voice.onReply('loading');
      r.voice.onReply('absent', why);
      expect(r.voice.reading(settled)).toBe('device');
      r.voice.onReply('ready');
      r.voice.onSpeech({ id: 0, event: 'started' });
      r.voice.onReply('absent', 'not_started');
      expect(r.voice.reading(settled)).toBe('device');
      expect(r.voice.device()).toEqual({ why, mute: false });
      expect(r.calls).toEqual([{ why, mute: false }]);
      expect(r.events).toEqual([]);
    });

  test('a voice being installed is the computer’s, absent or not: it speaks as soon as it is there', () => {
    const r = rig();
    r.voice.onReply('absent', 'installing');
    expect(r.voice.decided()).toBe(true);
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.events).toEqual([[true, 'installing']]);
    expect(r.calls).toEqual([]);
  });

  test('a computer measured again decides nothing until a line is there; then this device has the call at once', () => {
    const r = rig();
    r.voice.onReply('loading', 'too_slow');
    expect(r.voice.decided()).toBe(false);
    r.voice.lineWaits();
    expect(r.voice.device()).toEqual({ why: 'too_slow', mute: false });

    // The line came first, and the reason after it.
    const first = rig();
    first.voice.lineWaits();
    first.voice.onReply('loading');
    expect(first.voice.decided()).toBe(false);
    first.voice.onReply('loading', 'too_slow');
    expect(first.voice.reading(settled)).toBe('device');

    // It was through before anybody spoke: the computer's call.
    const through = rig();
    through.voice.onReply('loading', 'too_slow');
    through.voice.onReply('ready');
    through.voice.lineWaits();
    expect(through.voice.reading(settled)).toBe('machine');
  });

  test('a voice that only loads is waited for, at most so long; the clock starts with the first line and stops with the decision', () => {
    const r = rig();
    r.voice.onReply('loading');
    expect(r.timers).toHaveLength(0);
    r.voice.lineWaits();
    r.voice.lineWaits();
    expect(r.waiting().map(timer => timer.ms)).toEqual([LOAD_LIMIT_MS]);
    r.waiting()[0]?.fn();
    // Late, not failed: nothing says that it did not start.
    expect(r.voice.device()).toEqual({ why: 'late', mute: false });
    // It comes a moment later: this device keeps the call.
    r.voice.onReply('ready');
    expect(r.voice.reading(settled)).toBe('device');

    const soon = rig();
    soon.voice.onReply('loading');
    soon.voice.lineWaits();
    soon.voice.onReply('ready');
    expect(soon.waiting()).toHaveLength(0);
    soon.timers[0]?.fn();
    expect(soon.voice.reading(settled)).toBe('machine');
  });

  test('with no stream yet a line waits without a clock: a lost connection is not a computer that does not speak', () => {
    const r = rig();
    r.voice.lineWaits();
    expect(r.timers).toHaveLength(0);
    r.voice.onReply('loading');
    expect(r.waiting()).toHaveLength(1);
    r.voice.end();
    expect(r.waiting()).toHaveLength(0);
  });

  test('a device that cannot play the sound has the call at once', () => {
    const r = rig();
    let released = false;
    r.voice.whenDecided(() => {
      released = true;
    });
    expect(r.voice.reading({ phone: false, decoderFailed: true })).toBe('device');
    expect(released).toBe(true);
    expect(r.voice.device()).toEqual({ why: 'no_decoder', mute: false });
  });

  test('the person choosing the phone reads on the phone and leaves the decision alone', () => {
    const r = rig();
    r.voice.onReply('ready');
    expect(r.voice.reading({ phone: true, decoderFailed: false })).toBe('device');
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.voice.device()).toBeUndefined();
  });

  test('whenDecided runs once, in order; a cancelled wait never runs', () => {
    const r = rig();
    const ran: string[] = [];
    r.voice.whenDecided(() => void ran.push('a'));
    const stop = r.voice.whenDecided(() => void ran.push('b'));
    r.voice.whenDecided(() => void ran.push('c'));
    stop();
    r.voice.onReply('ready');
    r.voice.onReply('absent', 'not_started');
    expect(ran).toEqual(['a', 'c']);
  });
});

describe('only a voice that stays on this device, and it is looked for before the decision is told', () => {
  test('voices that come late are waited for; the computer’s voice coming meanwhile changes nothing', () => {
    const r = rig({ voices: 'late' });
    r.voice.onReply('absent', 'too_slow');
    expect(r.voice.decided()).toBe(false);
    r.voice.onReply('ready');
    expect(r.voice.decided()).toBe(false);
    r.search.found?.(true);
    expect(r.voice.device()).toEqual({ why: 'too_slow', mute: false });
    r.search.found?.(false);
    expect(r.calls).toEqual([{ why: 'too_slow', mute: false }]);
  });

  test('none: the call is this device’s all the same, and mute', () => {
    const r = rig({ voices: false });
    r.voice.onReply('absent', 'too_slow');
    expect(r.voice.reading(settled)).toBe('device');
    expect(r.calls).toEqual([{ why: 'too_slow', mute: true }]);
  });

  test('the search asks again for one second, and stops at the first voice', () => {
    for (const [there, answer, asked] of [
      [0, true, 1],
      [4, true, 5],
      [99, false, 11],
    ] as const) {
      let looks = 0;
      let found: boolean | undefined;
      let waited = 0;
      findLocalVoice(
        () => {
          looks += 1;
          return looks > there;
        },
        (fn, ms) => {
          waited += ms;
          fn();
          return () => undefined;
        },
        has => {
          found = has;
        },
      );
      expect([found, looks]).toEqual([answer, asked]);
      expect(waited).toBeLessThanOrEqual(1_000);
    }
  });
});

describe('the computer’s voice anyway', () => {
  test('before this device has said a word the call is decided anew; after it, not in this call', () => {
    const r = rig();
    r.voice.onReply('absent', 'too_slow');
    expect(r.voice.again()).toBe(true);
    expect(r.voice.device()).toBeUndefined();
    expect(r.voice.decided()).toBe(false);
    r.voice.onReply('loading');
    r.voice.onReply('ready');
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.calls).toEqual([{ why: 'too_slow', mute: false }, null]);
    expect(r.voice.again()).toBe(false);

    const said = rig();
    said.voice.onReply('absent', 'too_slow');
    said.voice.deviceBegan();
    expect(said.voice.again()).toBe(false);
    expect(said.voice.reading(settled)).toBe('device');
  });
});

describe('a computer’s voice that breaks speaks nothing and says so once, and the next line tries it again', () => {
  test('absent after it was ready: said once, never this device’s, and a line that starts again ends the sentence', () => {
    const r = rig();
    r.voice.onReply('ready');
    r.voice.onReply('absent', 'not_started');
    r.voice.onReply('absent', 'too_slow');
    expect(r.voice.reading(settled)).toBe('machine');
    expect(r.events).toEqual([[true, 'reply_absent']]);
    r.voice.onReply('ready');
    r.voice.onSpeech({ id: 5, event: 'started' });
    expect(r.events).toEqual([
      [true, 'reply_absent'],
      [false, undefined],
    ]);
    expect(r.calls).toEqual([]);
  });

  test('a line that fails for a voice that is gone is a broken voice; a failure with no such code is a plain refusal', () => {
    for (const [code, broken] of [
      ['reply_voice_absent', true],
      ['reply_voice_slow', true],
      ['reply_voice_too_slow', true],
      [undefined, false],
    ] as const) {
      const r = rig();
      r.voice.onReply('ready');
      r.voice.onSpeech({ id: 0, event: 'failed', ...(code === undefined ? {} : { code }) });
      expect(r.voice.reading(settled)).toBe('machine');
      expect(r.events).toEqual(broken ? [[true, code]] : []);
    }
  });

  test('a voice that was never the computer’s has nothing to break', () => {
    const r = rig();
    r.voice.onReply('absent', 'not_installed');
    r.voice.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_absent' });
    expect(r.events).toEqual([]);
  });
});

describe('what the page says', () => {
  test('the reason and who reads; with no voice of its own the replies stay text', () => {
    const say = (why: DeviceCall['why'], mute = false): string => deviceCallSentence('studio', { why, mute });
    expect(say('too_slow')).toBe(
      "studio is too slow to read aloud without gaps. This device's own voice reads this call.",
    );
    expect(say('not_started')).toBe("studio's voice did not start. This device's own voice reads this call.");
    expect(say('late')).toBe("studio's voice took too long to start. This device's own voice reads this call.");
    expect(say('no_memory')).toBe(
      "There is not enough free memory on studio for its voice. This device's own voice reads this call.",
    );
    expect(say('not_installed')).toBe("studio has no reply voice installed. This device's own voice reads this call.");
    expect(say('no_decoder')).toBe("This device cannot play studio's voice. This device's own voice reads this call.");
    expect(say('too_slow', true)).toBe(
      'studio is too slow to read aloud without gaps. This device has no voice of its own, so the replies stay text.',
    );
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

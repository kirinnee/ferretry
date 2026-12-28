import { describe, expect, test } from 'bun:test';
import { type SpeakerSnapshot, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { createSpeakerBarge } from '../../../app/lib/voice-mode/barge-speaker.ts';

/**
 * WHILE THE LOCK IS `locked`, THE PAGE NEVER STOPS THE FERRET'S WORK FOR A STOP WORD (rule: another voice never stops the work, the
 * person's own stop always does; review round 1). A stop word cuts the reply's AUDIO as before (a bare stop is too short to judge),
 * whatever the verdict, and nothing more: the WORK stop is the machine's judge (stop-and-wait for a bare stop vouched at
 * `bareStopScore`), proved for the owner's stop in every case by `tests/unit/daemon/stream-owner-stop-work.test.ts`. No verdict, early,
 * late, stale or for another turn can then interrupt work on the page. Not locked (off, learning, unavailable, no `speaker`): as before.
 */

const level = (rms: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(rms * 32768));
const ROOM = level(0.003);
const SPEECH = level(0.1);

type Effect = 'pause' | 'resume' | 'stop' | 'interruptWork';

/** The reply is playing AND the ferret is working: both the audio and the work can be stopped. */
function rig() {
  const effects: Effect[] = [];
  const wiring = createBargeWiring({
    pause: () => effects.push('pause'),
    resume: () => effects.push('resume'),
    stop: () => effects.push('stop'),
    retire: () => undefined,
    interruptWork: () => effects.push('interruptWork'),
  });
  let units = 0;
  const feed = (samples: Int16Array, count: number): void => {
    for (let at = 0; at < count; at += 1) {
      units += 1;
      wiring.unit(samples, true, true);
    }
  };
  const snap = (speaker?: SpeakerSnapshot, state: 'hearing' | 'working' = 'hearing', began = false): void =>
    wiring.snapshot({
      state,
      turn: 3,
      ...(began ? { began: units } : {}),
      ...(speaker === undefined ? {} : { speaker }),
    });
  feed(ROOM, 75);
  return { effects, wiring, feed, snap };
}

const locked = (verdict?: SpeakerSnapshot['verdict']): SpeakerSnapshot =>
  verdict === undefined ? { lock: 'locked' } : { lock: 'locked', verdict };

const count = (effects: readonly Effect[], effect: Effect): number => effects.filter(each => each === effect).length;

describe('locked: a stop word cuts the audio and never interrupts the work, whatever the verdict', () => {
  test('no verdict, then me later: the audio only', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
    r.snap(locked('me'));
    r.snap(locked('me'), 'working');
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('me first: the audio only', () => {
    const r = rig();
    r.snap(locked('me'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('unsure, then a later me: the audio only', () => {
    const r = rig();
    r.snap(locked('unsure'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('unsure'));
    r.snap(locked('me'));
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('other: nothing is cut and the work is never interrupted, however many ticks follow', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('other'));
    r.snap(locked('other'));
    expect(r.effects).not.toContain('interruptWork');
  });

  test('a turn that was ever other and then moves to me (the daemon ties the stop word to the caller): the audio, never the work', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('other'));
    r.snap(locked('me'));
    expect(r.effects).toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test.each(['Stop.', 'Wait.', 'No.', 'Stop, uh.', 'Hold on.'])(
    'the stop word %p, verdict me: never the work',
    text => {
      const r = rig();
      r.snap(locked('me'), 'hearing', true);
      r.wiring.words({ turn: 3, text });
      expect(r.effects).not.toContain('interruptWork');
    },
  );
});

describe('locked: a SENTENCE with a stop word is speech, and speech wins (the page interrupts the work for it, as before the lock)', () => {
  const SENTENCE = 'Stop, use the other file.';
  test('the owner (verdict me): the work is interrupted once, on the page', () => {
    const r = rig();
    r.snap(locked('me'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: SENTENCE });
    r.wiring.words({ turn: 3, text: SENTENCE, final: true });
    expect(count(r.effects, 'interruptWork')).toBe(1);
  });

  test('another voice (verdict other): the work is never interrupted', () => {
    const r = rig();
    r.snap(locked('other'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: SENTENCE });
    r.snap(locked('other'));
    expect(count(r.effects, 'interruptWork')).toBe(0);
  });

  test('a turn that was other and later moved to me: the work is never interrupted (the machine owns it)', () => {
    const r = rig();
    r.snap(locked('other'), 'hearing', true);
    r.wiring.words({ turn: 3, text: SENTENCE });
    r.snap(locked('me'));
    expect(count(r.effects, 'interruptWork')).toBe(0);
  });
});

describe('the reviewer’s three scenarios', () => {
  test('1. a second voice’s short "Stop" that got the short-turn grace me: the audio may cut, the work is not asked for', () => {
    const r = rig();
    r.snap(locked('me'), 'hearing', true); // the 8 s grace verdict at a low bar: the daemon later rejects it as speaker_unsure
    r.feed(SPEECH, 6);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('me'), 'working');
    expect(count(r.effects, 'interruptWork')).toBe(0);
  });

  test('2. the first me and the final text "Stock." arrive together after an interim "Stop.": no work stop on stale text, either order', () => {
    for (const verdictFirst of [true, false]) {
      const r = rig();
      r.snap(locked(), 'hearing', true);
      r.wiring.words({ turn: 3, text: 'Stop.' });
      if (verdictFirst) r.snap(locked('me'));
      r.wiring.words({ turn: 3, text: 'Stock.', final: true });
      if (!verdictFirst) r.snap(locked('me'));
      r.snap(locked('me'), 'working');
      expect(count(r.effects, 'interruptWork')).toBe(0);
    }
  });

  test('3a. a held stop does not survive a local mute: a late me after the release interrupts nothing', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.wiring.release(); // the microphone was muted here
    r.snap(locked('me'));
    expect(count(r.effects, 'interruptWork')).toBe(0);
  });

  test('3b. a late me for the original turn cannot interrupt REPLACEMENT work after the original work ended', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.wiring.snapshot({ state: 'working', turn: 4, speaker: locked() }); // the work ended and new work began on a later turn
    r.snap(locked('me'), 'working'); // the late verdict for turn 3
    r.wiring.snapshot({ state: 'working', turn: 4, speaker: locked('me') });
    expect(count(r.effects, 'interruptWork')).toBe(0);
  });
});

describe('not locked: today’s behaviour, the work stop at once', () => {
  test.each([[undefined], [{ lock: 'off' }], [{ lock: 'learning' }], [{ lock: 'unavailable' }]] as const)(
    'with the lock not locked (%j) a stop word interrupts the work as before',
    speaker => {
      const r = rig();
      r.snap(speaker as SpeakerSnapshot | undefined, 'hearing', true);
      r.wiring.words({ turn: 3, text: 'Stop.' });
      expect(r.effects).toEqual(['stop', 'interruptWork', 'stop']);
    },
  );

  test('locked and me, three real words with no stop word still interrupt the work (the rule is about stop words)', () => {
    const r = rig();
    r.snap(locked('me'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'please check the build' });
    expect(r.effects).toContain('interruptWork');
  });
});

describe('the pure gate: ownsWorkStop', () => {
  test('only a bare stop word, and only while locked: a sentence with one is speech', () => {
    const s = createSpeakerBarge();
    expect(s.ownsWorkStop('Stop.')).toBe(false);
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked() });
    expect(s.ownsWorkStop('Stop.')).toBe(true);
    expect(s.ownsWorkStop('Wait.')).toBe(true);
    expect(s.ownsWorkStop('Stop, uh.')).toBe(true);
    expect(s.ownsWorkStop('Stop, use the other file.')).toBe(false);
    expect(s.ownsWorkStop('please check the build')).toBe(false);
    s.snapshot({ state: 'hearing', turn: 3, speaker: { lock: 'learning' } });
    expect(s.ownsWorkStop('Stop.')).toBe(false);
  });
});

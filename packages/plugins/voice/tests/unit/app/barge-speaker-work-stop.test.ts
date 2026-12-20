import { describe, expect, test } from 'bun:test';
import { type SpeakerSnapshot, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { createSpeakerBarge } from '../../../app/lib/voice-mode/barge-speaker.ts';

/**
 * THE PAGE'S WORK STOP WAITS FOR `me` (rule: another voice never stops the ferret's WORK). With the lock `locked` and no verdict on
 * the open turn yet, a stop word cuts the reply's AUDIO at once (a bare stop is too short to judge: owner pick), but it must not
 * interrupt the ferret's WORK until that turn's verdict is `me`. `other` never releases it; `unsure` does not release it on the page:
 * the machine's judge owns that. The daemon test that an owner bare stop judged `unsure` but vouched at `bareStopScore` still sends
 * stop-and-wait is `tests/unit/daemon/stream-stop-never-lost.test.ts` ("the caller at 0.42 over the reply, the page cuts: exactly ONE
 * stop and wait", and `stopIsCallers` for `unsure`).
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

describe('locked, no verdict yet: a stop word cuts the audio, the work waits for me', () => {
  test('"Stop." stops the reply and does NOT interrupt the work; me then interrupts it exactly once', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
    r.snap(locked('me'));
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
    r.snap(locked('me')); // the machine re-sends the verdict every tick: no second ask
    r.snap(locked('me'), 'working');
    expect(count(r.effects, 'interruptWork')).toBe(1);
  });

  test('other afterwards: the work is never interrupted, however many ticks follow', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('other'));
    r.snap(locked('other'));
    expect(r.effects).not.toContain('interruptWork');
  });

  test('unsure does not release it on the page, and a later me does', () => {
    const r = rig();
    r.snap(locked('unsure'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('unsure'));
    expect(r.effects).toEqual(['pause', 'stop']);
    r.snap(locked('me'));
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
  });

  test('a turn that was ever other and then moves to me never interrupts the work from the page', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked('other'));
    r.snap(locked('me'));
    expect(r.effects).not.toContain('interruptWork');
  });

  test('a later revision with no stop word forgets the held one: me then asks nothing', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.wiring.words({ turn: 3, text: 'Stock.' });
    r.snap(locked('me'));
    expect(r.effects).not.toContain('interruptWork');
  });

  test('the verdict me first: a stop word stops both at once, as before', () => {
    const r = rig();
    r.snap(locked('me'), 'hearing', true);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
  });

  test('a stop word the machine never judges leaves the work running (the reply AUDIO was cut)', () => {
    const r = rig();
    r.snap(locked(), 'hearing', true);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.snap(locked(), 'working');
    expect(r.effects).toEqual(['stop']);
  });

  test.each([[undefined], [{ lock: 'off' }], [{ lock: 'learning' }]] as const)(
    'with the lock not locked (%j) the work stop is today’s: at once',
    speaker => {
      const r = rig();
      r.snap(speaker as SpeakerSnapshot | undefined, 'hearing', true);
      r.wiring.words({ turn: 3, text: 'Stop.' });
      expect(r.effects).toEqual(['stop', 'interruptWork', 'stop']);
    },
  );
});

describe('the pure gate: workReady', () => {
  test('ready with no lock, and only on me while locked', () => {
    const s = createSpeakerBarge();
    expect(s.workReady(3)).toBe(true);
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked() });
    expect(s.workReady(3)).toBe(false);
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked('unsure') });
    expect(s.workReady(3)).toBe(false);
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') });
    expect(s.workReady(3)).toBe(true);
    expect(s.workReady(4)).toBe(false);
  });

  test('the held stop word is handed back once, by me only', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked() });
    expect(s.words(3, 'Stop.')).toBe('go');
    expect(s.snapshot({ state: 'hearing', turn: 3, speaker: locked('unsure') }).work).toBeUndefined();
    expect(s.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') }).work).toEqual([{ turn: 3, text: 'Stop.' }]);
    expect(s.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') }).work).toBeUndefined();
  });
});

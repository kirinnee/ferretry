import { describe, expect, test } from 'bun:test';
import { UNIT_MS } from '../../../contract/index.ts';
import {
  type BargeAction,
  type BargeConfirm,
  createBargeConfirm,
  MAX_PAUSE_MS,
  OPENED_BEFORE_MS,
  RESUME_AFTER_MS,
} from '../../../app/lib/voice-mode/barge-confirm.ts';

/**
 * PAUSE ON SOUND, STOP ON WORDS, RESUME ON NOTHING (`barge-confirm.ts`). Time is the `now` it is fed, so a fake clock is just a
 * counter: no timers, nothing to wait for.
 */

interface Run {
  readonly confirm: BargeConfirm;
  readonly actions: BargeAction[];
  /** One 40 ms unit: loud or not, with the detector having fired or not. */
  tick(options?: { loud?: boolean; fired?: boolean; armed?: boolean; sounding?: boolean; newTurn?: number }): void;
  /** `ms` of units at the same loudness. */
  run(ms: number, options?: { loud?: boolean; armed?: boolean }): void;
  words(turn: number, text: string): void;
  readonly now: () => number;
}

function rig(): Run {
  const confirm = createBargeConfirm();
  const actions: BargeAction[] = [];
  let now = 0;
  const note = (action: BargeAction | undefined): void => {
    if (action !== undefined) actions.push(action);
  };
  const tick: Run['tick'] = ({ loud = false, fired = false, armed = true, sounding = armed, newTurn = 1 } = {}) => {
    now += UNIT_MS;
    note(confirm.unit({ now, armed, sounding, fired, loud, newTurn }));
  };
  return {
    confirm,
    actions,
    tick,
    run: (ms, options = {}) => {
      for (let at = 0; at < ms; at += UNIT_MS) tick(options);
    },
    words: (turn, text) => note(confirm.words(turn, text)),
    now: () => now,
  };
}

/** The sound fires the detector: the reply is paused, and the clock is at that unit. */
const sound = (r: Run, newTurn = 1): void => r.tick({ loud: true, fired: true, newTurn });

describe('sound only pauses', () => {
  test('a fire while the reply plays pauses it, once; further fires while paused change nothing', () => {
    const r = rig();
    sound(r);
    expect(r.actions).toEqual(['pause']);
    expect(r.confirm.paused).toBe(true);
    sound(r);
    sound(r);
    expect(r.actions).toEqual(['pause']);
  });

  test('a fire while no reply plays does nothing', () => {
    const r = rig();
    r.tick({ loud: true, fired: true, armed: false });
    expect(r.actions).toEqual([]);
    expect(r.confirm.paused).toBe(false);
  });
});

describe('nothing for 1.5 s resumes', () => {
  test('the reply resumes RESUME_AFTER_MS after the LAST loud unit, with no stop', () => {
    const r = rig();
    sound(r);
    r.run(400, { loud: true });
    const soundEnded = r.now();
    // Quiet right up to the unit before the deadline: still paused.
    r.run(RESUME_AFTER_MS - 2 * UNIT_MS);
    expect(r.actions).toEqual(['pause']);
    // The first unit at or past the deadline gives it back.
    while (r.actions.length < 2) r.tick();
    expect(r.actions).toEqual(['pause', 'resume']);
    expect(r.now() - soundEnded).toBeGreaterThanOrEqual(RESUME_AFTER_MS);
    expect(r.now() - soundEnded).toBeLessThan(RESUME_AFTER_MS + UNIT_MS);
    expect(r.confirm.paused).toBe(false);
  });

  test('more sound pushes the deadline out', () => {
    const r = rig();
    sound(r);
    r.run(1_000);
    r.run(200, { loud: true });
    r.run(1_000);
    expect(r.actions).toEqual(['pause']);
    r.run(600);
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('a noise that never stops gives the reply back after MAX_PAUSE_MS anyway', () => {
    const r = rig();
    sound(r);
    r.run(MAX_PAUSE_MS, { loud: true });
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('the reply ending under a pause gives the output back at once', () => {
    const r = rig();
    sound(r);
    r.tick({ loud: true, armed: false });
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('release gives a pause back, and does nothing when there is none', () => {
    const r = rig();
    expect(r.confirm.release()).toBeUndefined();
    sound(r);
    expect(r.confirm.release()).toBe('resume');
    expect(r.confirm.paused).toBe(false);
    expect(r.confirm.release()).toBeUndefined();
  });
});

describe('words stop', () => {
  test('two real words stop it, and the pause is over', () => {
    const r = rig();
    sound(r);
    r.run(200, { loud: true });
    r.words(1, 'please change');
    expect(r.actions).toEqual(['pause', 'stop']);
    expect(r.confirm.paused).toBe(false);
    // The timer of the pause is gone with it: no resume follows.
    r.run(3_000);
    expect(r.actions).toEqual(['pause', 'stop']);
  });

  test('one stop word stops it', () => {
    const r = rig();
    sound(r);
    r.words(1, 'wait');
    expect(r.actions).toEqual(['pause', 'stop']);
  });

  test('"mm-hm", "yeah", or a single real word do not stop it: the pause runs out and the reply resumes', () => {
    const r = rig();
    sound(r);
    r.words(1, 'mm-hm');
    r.words(1, 'yeah okay');
    r.words(1, 'banana');
    expect(r.actions).toEqual(['pause']);
    r.run(RESUME_AFTER_MS + 200);
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('words with no pause (nothing was loud) never stop the reply by themselves', () => {
    const r = rig();
    r.words(1, 'please change the name');
    expect(r.actions).toEqual([]);
  });

  test('the late final words of the PREVIOUS turn are not an interruption', () => {
    const r = rig();
    // The open turn at the pause is turn 4 (turn 3 was just sent and its final words are still arriving).
    sound(r, 4);
    r.words(3, 'please change the name of the file');
    expect(r.actions).toEqual(['pause']);
    r.words(4, 'actually stop');
    expect(r.actions).toEqual(['pause', 'stop']);
  });
});

describe('words stop a playing reply on their own (no pause needed)', () => {
  test('a stop word or two real words stop it though the sound never reached 300 ms', () => {
    for (const said of ['Stop.', 'please change the name']) {
      const r = rig();
      r.tick({ loud: true });
      r.words(1, said);
      expect(r.actions).toEqual(['stop']);
      expect(r.confirm.paused).toBe(false);
    }
  });

  test('a backchannel, or one real word, does not; nor do words of a turn before the reply, or with no reply playing', () => {
    const r = rig();
    r.tick({ newTurn: 2 });
    r.words(2, 'Mm-hm.');
    r.words(2, 'sure');
    r.words(1, 'please change the name');
    expect(r.actions).toEqual([]);
    const quiet = rig();
    quiet.tick({ armed: false });
    quiet.words(1, 'Stop.');
    expect(quiet.actions).toEqual([]);
  });

  test('once the reply has ended the words are no longer an interruption', () => {
    const r = rig();
    r.tick();
    r.tick({ armed: false });
    r.words(1, 'Stop.');
    expect(r.actions).toEqual([]);
  });
});

describe('only turns that open after the first sound count (review 3358 fix1, 1)', () => {
  test('a turn numbered before the first sound is not an interruption, even if the reader was already active', () => {
    const r = rig();
    // The reader is active from turn 1 on, but the first sound plays only once turn 2 would be the next to open.
    r.tick({ sounding: false, newTurn: 1 });
    r.tick({ newTurn: 2 });
    r.words(1, 'Stop.');
    expect(r.actions).toEqual([]);
    r.words(2, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('a fire before the first sound is not a pause', () => {
    const r = rig();
    r.tick({ loud: true, fired: true, sounding: false });
    expect(r.actions).toEqual([]);
    expect(r.confirm.paused).toBe(false);
  });
});

describe('a turn told of right after the first sound began before it (review 3358 fix1, 1: the Chromium shape)', () => {
  test('a turn the machine tells of within OPENED_BEFORE_MS of the first sound cannot stop it; one told of later can', () => {
    const r = rig();
    r.tick({ newTurn: 1 });
    // 40 ms after the first sound the machine says turn 1 is open: its speech started 256 ms or more before that.
    r.confirm.told(2);
    r.words(1, 'please check the build');
    expect(r.actions).toEqual([]);
    // Well after the first sound, turn 2 opens over the reply: it stops it.
    r.run(OPENED_BEFORE_MS + UNIT_MS);
    r.confirm.told(3);
    r.words(2, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('the window is the machine’s shortest speech span: 256 ms', () => {
    expect(OPENED_BEFORE_MS).toBe(256);
  });
});

import { describe, expect, test } from 'bun:test';
import { UNIT_MS } from '../../../contract/index.ts';
import {
  type BargeAction,
  type BargeConfirm,
  createBargeConfirm,
  HOLD_MAX_MS,
  MAX_PAUSE_MS,
  RESUME_AFTER_MS,
} from '../../../app/lib/voice-mode/barge-confirm.ts';

/**
 * PAUSE ON SOUND, STOP ON WORDS, RESUME ON NOTHING (`barge-confirm.ts`). Time is the `now` it is fed, so a fake clock is just a
 * counter: no timers, nothing to wait for. Microphone units are numbered from 0, as the machine counts them for `began`.
 */

interface Run {
  readonly confirm: BargeConfirm;
  readonly actions: BargeAction[];
  /** One 40 ms unit: loud or not, with the detector having fired or not. */
  tick(options?: { loud?: boolean; fired?: boolean; armed?: boolean; sounding?: boolean }): void;
  /** `ms` of units at the same loudness. */
  run(ms: number, options?: { loud?: boolean; armed?: boolean; sounding?: boolean }): void;
  words(turn: number, text: string): void;
  /** The machine's word on its turns: `open` in flight, `last` the newest outcome. */
  turn(open: number | undefined, last?: { turn: number; outcome: string }): void;
  /** The machine places `turn`'s speech as beginning in unit `unit` (by default, the unit the next tick will be). */
  began(turn: number, unit?: number): void;
  readonly now: () => number;
  /** The number of the next unit. */
  readonly unit: () => number;
}

function rig(): Run {
  const confirm = createBargeConfirm();
  const actions: BargeAction[] = [];
  let units = 0;
  const note = (action: BargeAction | undefined): void => {
    if (action !== undefined) actions.push(action);
  };
  const tick: Run['tick'] = ({ loud = false, fired = false, armed = true, sounding = armed } = {}) => {
    const unit = units;
    units += 1;
    note(confirm.unit({ now: units * UNIT_MS, unit, armed, sounding, fired, loud }));
  };
  return {
    confirm,
    actions,
    tick,
    run: (ms, options = {}) => {
      for (let at = 0; at < ms; at += UNIT_MS) tick(options);
    },
    words: (turn, text) => note(confirm.words(turn, text)),
    turn: (open, last) => note(confirm.turn({ open, last })?.action),
    began: (turn, unit = units) => confirm.began(turn, unit),
    now: () => units * UNIT_MS,
    unit: () => units,
  };
}

/** The sound fires the detector: the reply is paused, and the clock is at that unit. */
const sound = (r: Run): void => r.tick({ loud: true, fired: true });

/** The reply has been playing for a moment, and the person's turn `turn` begins over it now. */
const overReply = (r: Run, turn = 1): void => {
  r.run(400);
  r.began(turn);
};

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
    overReply(r);
    sound(r);
    r.run(200, { loud: true });
    r.words(1, 'please change');
    expect(r.actions).toEqual(['pause', 'stop']);
    expect(r.confirm.paused).toBe(false);
    // The timer of the pause is gone with it: no resume follows.
    r.run(3_000);
    expect(r.actions).toEqual(['pause', 'stop']);
  });

  test('a person still talking after their words stopped the reply never pauses it again, until a new reply plays', () => {
    const r = rig();
    overReply(r);
    sound(r);
    r.words(1, 'please change');
    // The page learns the reply stopped a few units later (the reader's own state): its sound keeps firing the detector meanwhile.
    sound(r);
    r.run(400, { loud: true });
    sound(r);
    expect(r.actions).toEqual(['pause', 'stop']);
    expect(r.confirm.paused).toBe(false);
    // The reply is over; the next one is paused by sound again.
    r.tick({ armed: false });
    r.run(400);
    sound(r);
    expect(r.actions).toEqual(['pause', 'stop', 'pause']);
  });

  test('one stop word stops it', () => {
    const r = rig();
    overReply(r);
    sound(r);
    r.words(1, 'wait');
    expect(r.actions).toEqual(['pause', 'stop']);
  });

  test('"mm-hm", "yeah", or a single real word do not stop it: the pause runs out and the reply resumes', () => {
    const r = rig();
    overReply(r);
    sound(r);
    r.words(1, 'mm-hm');
    r.words(1, 'yeah okay');
    r.words(1, 'banana');
    expect(r.actions).toEqual(['pause']);
    r.run(RESUME_AFTER_MS + 200);
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('words of a turn the machine has not placed never stop the reply', () => {
    const r = rig();
    r.run(400);
    r.words(1, 'please change the name');
    expect(r.actions).toEqual([]);
  });

  test('the late final words of the PREVIOUS turn are not an interruption', () => {
    const r = rig();
    // Turn 3 began before the reply was heard (it was just sent and its final words are still arriving); turn 4 began over it.
    r.began(3, 0);
    r.tick({ sounding: false });
    overReply(r, 4);
    sound(r);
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
      overReply(r);
      r.tick({ loud: true });
      r.words(1, said);
      expect(r.actions).toEqual(['stop']);
      expect(r.confirm.paused).toBe(false);
    }
  });

  test('a backchannel, or one real word, does not; nor do words of a turn before the reply, or with no reply playing', () => {
    const r = rig();
    r.began(1, 0);
    r.tick({ sounding: false });
    overReply(r, 2);
    r.words(2, 'Mm-hm.');
    r.words(2, 'sure');
    r.words(1, 'please change the name');
    expect(r.actions).toEqual([]);
    const quiet = rig();
    quiet.began(1, 0);
    quiet.run(400, { armed: false });
    quiet.words(1, 'Stop.');
    expect(quiet.actions).toEqual([]);
  });

  test('once the reply has ended the words are no longer an interruption', () => {
    const r = rig();
    overReply(r);
    r.tick({ armed: false });
    r.words(1, 'Stop.');
    expect(r.actions).toEqual([]);
  });

  test('a fire before the first sound is not a pause', () => {
    const r = rig();
    r.tick({ loud: true, fired: true, sounding: false });
    expect(r.actions).toEqual([]);
    expect(r.confirm.paused).toBe(false);
  });
});

describe('whose words count is decided on the audio timeline (review 3358 fix2, 1)', () => {
  test('speech that began before the first sound never cuts the reply, however late the news of its turn arrives', () => {
    const r = rig();
    // 280 ms of speech while the reader is active but nothing is in the player yet.
    r.run(280, { loud: true, sounding: false });
    const spoke = 0;
    // The first sound plays; the microphone is quiet from here on.
    r.run(400);
    // 400 ms into playback the machine tells of turn 1 and places its speech where it really began, then sends its words.
    r.began(1, spoke);
    r.words(1, 'please check the build');
    r.words(1, 'please check the build, stop');
    expect(r.actions).toEqual([]);
  });

  test('speech that began after the first sound cuts it, however SOON the news of its turn arrives', () => {
    const r = rig();
    r.run(400);
    r.began(1);
    r.words(1, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('speech that began the unit before the first sound was in the player does not cut it; speech in that unit does', () => {
    const r = rig();
    r.tick({ sounding: false });
    const heard = r.unit();
    r.run(400);
    r.began(1, heard - 1);
    r.words(1, 'Stop.');
    expect(r.actions).toEqual([]);
    r.began(2, heard);
    r.words(2, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('a gap between the reply’s lines does not move where it was first heard', () => {
    const r = rig();
    r.run(400);
    r.run(200, { sounding: false });
    // The person starts in the gap: still over the reply.
    r.began(1);
    r.run(200);
    r.words(1, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('only the newest 8 turns are remembered: words of a turn forgotten never stop the reply, the newest still do', () => {
    const r = rig();
    r.run(400);
    // Nine turns, all begun over the reply: the first is forgotten when the ninth is told.
    for (let turn = 1; turn <= 9; turn += 1) r.began(turn);
    r.words(1, 'Stop.');
    expect(r.actions).toEqual([]);
    r.words(2, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('a turn told again moves to the newest place, so it is the last forgotten', () => {
    const r = rig();
    r.run(400);
    for (let turn = 1; turn <= 8; turn += 1) r.began(turn);
    r.began(1);
    r.began(9);
    // Turn 2 was the oldest after turn 1 was told again: it is the one forgotten.
    r.words(2, 'Stop.');
    expect(r.actions).toEqual([]);
    r.words(1, 'Stop.');
    expect(r.actions).toEqual(['stop']);
  });

  test('a new reply is heard afresh: speech before ITS first sound does not cut it', () => {
    const r = rig();
    r.run(400);
    r.tick({ armed: false });
    r.began(1);
    r.run(200, { sounding: false });
    r.run(400);
    r.words(1, 'Stop.');
    expect(r.actions).toEqual([]);
  });
});

describe('when the person speaks, the old answer never comes back (owner 2026-12-24)', () => {
  /** The stream's first snapshot: no turn yet, and nothing of the stream's own backlog acted on. */
  const start = (r: Run): void => r.turn(undefined);

  test('while a turn is open over the reply the pause HOLDS past 1.5 s and past 6 s of quiet (a slow machine)', () => {
    const r = rig();
    start(r);
    overReply(r);
    r.turn(1);
    sound(r);
    // The person stops making sound; the machine has not got the words yet.
    r.run(RESUME_AFTER_MS * 2);
    r.run(MAX_PAUSE_MS * 2);
    expect(r.actions).toEqual(['pause']);
    expect(r.confirm.paused).toBe(true);
  });

  test('the turn SENT stops the reply for good, even for a one-word turn that words alone would not stop', () => {
    const r = rig();
    start(r);
    overReply(r);
    r.turn(1);
    sound(r);
    r.words(1, 'Banana.');
    expect(r.actions).toEqual(['pause']);
    r.run(RESUME_AFTER_MS * 3);
    r.turn(undefined, { turn: 1, outcome: 'sent' });
    expect(r.actions).toEqual(['pause', 'retire']);
    expect(r.confirm.paused).toBe(false);
    // Said again by the next snapshot: nothing more, and no pause comes back for the old reply.
    r.turn(undefined, { turn: 1, outcome: 'sent' });
    sound(r);
    expect(r.actions).toEqual(['pause', 'retire']);
  });

  test('real words stop it for good, however late they come', () => {
    const r = rig();
    start(r);
    overReply(r);
    r.turn(1);
    sound(r);
    r.run(MAX_PAUSE_MS + 2_000);
    r.words(1, 'Please check the build.');
    expect(r.actions).toEqual(['pause', 'stop']);
  });

  test('a turn the machine DROPPED (noise, backchannel, no words) gives the reply back at once', () => {
    for (const outcome of ['dropped', 'failed', 'cancelled']) {
      const r = rig();
      start(r);
      overReply(r);
      r.turn(1);
      sound(r);
      r.run(2_000);
      expect(r.actions).toEqual(['pause']);
      r.turn(undefined, { turn: 1, outcome });
      expect(r.actions).toEqual(['pause', 'resume']);
    }
  });

  test('no turn opened at all (a cough): it resumes 1.5 s after the sound, as before', () => {
    const r = rig();
    start(r);
    overReply(r);
    sound(r);
    r.run(RESUME_AFTER_MS + UNIT_MS * 2);
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('a turn that began BEFORE the reply sounded, or that the machine has not placed, holds nothing', () => {
    const early = rig();
    start(early);
    early.run(200, { sounding: false });
    early.began(1, 2);
    early.run(400);
    early.turn(1);
    sound(early);
    early.run(RESUME_AFTER_MS + UNIT_MS * 2);
    expect(early.actions).toEqual(['pause', 'resume']);
    const unplaced = rig();
    start(unplaced);
    unplaced.run(400);
    unplaced.turn(1);
    sound(unplaced);
    unplaced.run(RESUME_AFTER_MS + UNIT_MS * 2);
    expect(unplaced.actions).toEqual(['pause', 'resume']);
  });

  test('a turn that never ends (a TV) holds for HOLD_MAX_MS at most; then the reply is given back and that turn pauses it no more', () => {
    const r = rig();
    start(r);
    overReply(r);
    r.turn(1);
    sound(r);
    r.run(HOLD_MAX_MS - 2 * UNIT_MS, { loud: true });
    expect(r.actions).toEqual(['pause']);
    r.run(2 * UNIT_MS, { loud: true });
    expect(r.actions).toEqual(['pause', 'resume']);
    sound(r);
    r.run(1_000, { loud: true });
    expect(r.actions).toEqual(['pause', 'resume']);
  });

  test('a lost stream or a mute gives the pause back (release), as before', () => {
    const r = rig();
    start(r);
    overReply(r);
    r.turn(1);
    sound(r);
    r.run(2_000);
    expect(r.confirm.release()).toBe('resume');
  });

  test("a sent turn ends the answer even when no sound of it was heard yet (a slow machine); the stream's first outcome is its own backlog, never acted on (jazmyn 2026-12-26)", () => {
    const quiet = rig();
    start(quiet);
    quiet.turn(undefined, { turn: 1, outcome: 'sent' });
    expect(quiet.actions).toEqual(['retire']);
    const backlog = rig();
    backlog.run(400);
    backlog.turn(undefined, { turn: 3, outcome: 'sent' });
    expect(backlog.actions).toEqual([]);
    backlog.turn(undefined, { turn: 4, outcome: 'sent' });
    expect(backlog.actions).toEqual(['retire']);
    // The page found no old answer to end (the sent turn's own row is already there): the reply is not marked stopped.
    backlog.confirm.rearm();
    backlog.turn(undefined, { turn: 5, outcome: 'sent' });
    expect(backlog.actions).toEqual(['retire', 'retire']);
  });
});

/**
 * R2-1: Go on is not undone by the OLD trip. A trip of generation 1 that the Board has not taken yet (the Board was busy) stays owed in
 * the outbox. When the owner's Go on starts generation 2 before that row is delivered, the row must be voided: it may neither move the
 * task (stalled/failed under a run that works) nor tell the lead that an item waits.
 */
import { describe, expect, test } from 'bun:test';
import { facts, HEAD_A, HEAD_B, HEAD_C } from '../support/rounds-facts.ts';
import { CONFIG, NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

/** A deadline trip whose Board move is refused by a busy Board, so the row stays owed. */
async function tripOwed(): Promise<{ r: Rig; recordStage: Rig['fakes']['board']['stage'] }> {
  const r = await rig(undefined, fakes => {
    fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
  });
  const recordStage = r.fakes.board.stage;
  r.fakes.board.stage = async () => {
    throw new Error('the Board is busy');
  };
  await r.ticks(2);
  r.fakes.advance(2 * 60_000);
  await r.ticks(2);
  expect((await r.run())?.state).toBe('tripped');
  expect(r.fakes.staged).toHaveLength(0);
  return { r, recordStage };
}

const goOn = async (r: Rig): Promise<void> => {
  const started = await r.runs.start('fy-lead', 'go-on-2', {
    task: 'F12',
    project: 'unfiled',
    lead: 'fy-lead',
    config: CONFIG,
    at: r.fakes.now,
  });
  expect(started).toBe(true);
  expect((await r.run())?.generation).toBe(2);
};

describe('R2-1: an old trip owed to the Board', () => {
  test('Go on starts generation 2 first: the old trip never moves the task and never tells the lead', async () => {
    const { r, recordStage } = await tripOwed();
    await goOn(r);
    r.fakes.board.stage = recordStage;
    r.fakes.task = facts({});
    await r.ticks(3);
    expect(
      r.fakes.staged.filter(each => each.ask.includes(':g1:')),
      'the Board was never asked to stall or fail the task for g1',
    ).toHaveLength(0);
    expect(r.fakes.notes).toHaveLength(0);
    expect(r.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(0);
    expect((await r.run())?.state).toBe('active');
  });

  test('control: without a Go on the same owed trip still arrives', async () => {
    const { r, recordStage } = await tripOwed();
    r.fakes.board.stage = recordStage;
    await r.ticks(3);
    expect(r.fakes.staged).toHaveLength(1);
    expect(r.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(1);
  });
});

// ── R2-1b: the TEXT half. The Board's answer to a trip is kept first and the text is told after; an ended lead leaves it owed. ──

const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};
const TRIP_KEY = 'loops.trip:F12:g1:3';

/** Three rounds that each leave the same need open (the breaker trips on the third and STALLS the task); the lead's inbox refuses the text. */
async function stalledTextOwed(): Promise<Rig> {
  const r = await rig();
  r.fakes.wakeRefusals = 1_000;
  const heads = [HEAD_A, HEAD_B, HEAD_C];
  for (let n = 1; n <= 3; n += 1) {
    const head = heads[n - 1] as string;
    green(r, head);
    const reviewer = await toReviewing(r, head, n);
    await review(r, reviewer, n, head, 'blocked', [n === 1 ? NEED : { ...NEED, issue: 'iss-1' }]);
    await r.ticks(2);
  }
  await r.ticks(2);
  expect((await r.run())?.state).toBe('tripped');
  expect(r.fakes.staged.map(each => each.ask)).toEqual([TRIP_KEY]);
  expect(r.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(0);
  return r;
}
const tripTexts = (r: Rig) =>
  r.fakes.sent.filter(each => each.sendId.endsWith(':trip') && each.sendId.includes(':g1:'));
const holdOf = (ask: string | undefined) => ({
  stage: ask === undefined ? 'work' : 'stalled',
  hold: ask === undefined ? undefined : { ask, words: 'The same needs stayed open.' },
});

describe('R2-1b: the trip text is told only while it is still true', () => {
  test('text refused, Go on starts generation 2, the lead is back: no trip text', async () => {
    const r = await stalledTextOwed();
    await goOn(r);
    r.fakes.wakeRefusals = 0;
    r.fakes.held = holdOf(undefined);
    await r.ticks(3);
    expect(tripTexts(r)).toHaveLength(0);
  });

  test('text refused, the owner answered (the hold is gone), no new run yet: no trip text', async () => {
    const r = await stalledTextOwed();
    r.fakes.wakeRefusals = 0;
    r.fakes.held = holdOf(undefined);
    await r.ticks(3);
    expect(tripTexts(r)).toHaveLength(0);
  });

  test('control: the lead comes back while the Board still holds this trip: the text arrives', async () => {
    const r = await stalledTextOwed();
    r.fakes.wakeRefusals = 0;
    r.fakes.held = holdOf(TRIP_KEY);
    await r.ticks(3);
    expect(tripTexts(r)).toHaveLength(1);
  });

  test('a trip that FAILED the task has no hold: its text is still told', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
    });
    r.fakes.wakeRefusals = 1_000;
    await r.ticks(2);
    r.fakes.advance(2 * 60_000);
    await r.ticks(2);
    expect(tripTexts(r)).toHaveLength(0);
    r.fakes.wakeRefusals = 0;
    r.fakes.held = holdOf(undefined);
    await r.ticks(3);
    expect(tripTexts(r)).toHaveLength(1);
  });

  test('a Board that cannot be read leaves the text owed, and it is told when the Board answers', async () => {
    const r = await stalledTextOwed();
    r.fakes.wakeRefusals = 0;
    r.fakes.board.hold = async () => {
      throw new Error('the Board is off');
    };
    await r.ticks(3);
    expect(tripTexts(r)).toHaveLength(0);
    r.fakes.board.hold = async () => holdOf(TRIP_KEY);
    await r.ticks(3);
    expect(tripTexts(r)).toHaveLength(1);
  });
});

describe('R2-1b: the end note of an older run', () => {
  // An end row is a note on the card (it wakes nobody). A Board that was busy leaves it owed; told after a Go on it would read as if the NEW run had ended.
  test('an "end" note still owed when a newer run exists is void; without a newer run it is written', async () => {
    const owed = async (): Promise<{ r: Rig; note: Rig['fakes']['board']['note'] }> => {
      const r = await rig(undefined, fakes => {
        fakes.task = facts({ specApproved: false });
      });
      const note = r.fakes.board.note;
      r.fakes.board.note = async () => {
        throw new Error('the Board is busy');
      };
      await r.ticks(3);
      expect((await r.run())?.state).toBe('stopped');
      expect(r.fakes.notes.filter(each => each.includes('Rounds ended'))).toHaveLength(0);
      return { r, note };
    };
    const written = (r: Rig) => r.fakes.notes.filter(each => each.includes('Rounds ended'));
    const control = await owed();
    control.r.fakes.board.note = control.note;
    await control.r.ticks(3);
    expect(written(control.r)).toHaveLength(1);
    const { r, note } = await owed();
    await goOn(r);
    r.fakes.board.note = note;
    r.fakes.task = facts({});
    await r.ticks(3);
    expect(written(r)).toHaveLength(0);
  });
});

describe('R2-1b (sharper): a refused stall is not voided', () => {
  const told = (r: Rig) => r.fakes.sent.filter(each => each.sendId.endsWith(':trip'));

  test('a refused stall, Board without a hold: the text ARRIVES with the old words', async () => {
    const r = await rig(undefined, fakes => {
      fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
      fakes.stageResult = { moved: false, reason: 'the card is locked' };
    });
    await r.ticks(2);
    r.fakes.advance(2 * 60_000);
    await r.ticks(3);
    expect(told(r)).toHaveLength(1);
    expect(told(r)[0]?.message).toContain('was NOT moved to failed (the card is locked): move it yourself');
  });
});

describe('R2-1: a pass is delivered only while no newer run exists', () => {
  /** A judged pass whose Board move was refused by a busy Board: the pass row stays owed (nothing moved, nothing told). */
  const passOwed = async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    green(r, HEAD_A);
    const realBuilt = r.fakes.board.built;
    r.fakes.board.built = async () => {
      throw new Error('the Board is busy');
    };
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.moved).toEqual([]);
    return { r, realBuilt };
  };
  const passTexts = (r: Rig) =>
    r.fakes.sent.filter(each => each.sendId.endsWith(':pass') && each.sendId.includes(':g1:'));

  test('control: without a newer run the owed pass moves the task to built and tells the lead', async () => {
    const { r, realBuilt } = await passOwed();
    r.fakes.board.built = realBuilt;
    await r.ticks(3);
    expect(r.fakes.moved).toEqual([{ task: 'F12', sha: HEAD_A }]);
    expect(passTexts(r)).toHaveLength(1);
  });

  test('a newer run started first: the old pass moves nothing and tells nothing', async () => {
    const { r, realBuilt } = await passOwed();
    await goOn(r);
    r.fakes.board.built = realBuilt;
    await r.ticks(3);
    expect(r.fakes.moved.filter(each => each.sha === HEAD_A)).toEqual([]);
    expect(passTexts(r)).toHaveLength(0);
  });
});

/**
 * THE WORDS OF AN OLDER RUN ARE NO NEWS. A stop, a pass or an end of generation 1 that could not be told yet (the lead ended, the Board
 * was busy) stays owed in the outbox. When generation 2 starts before that row is delivered, the row is voided: the lead is told nothing of it.
 */
import { describe, expect, test } from 'bun:test';
import { facts, HEAD_A } from '../support/rounds-facts.ts';
import { CONFIG, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

/** A stop whose words the lead could not be told yet, so the row stays owed. */
async function stopOwed(): Promise<Rig> {
  const r = await rig(undefined, fakes => {
    fakes.task = facts({ deadlineMs: 1_000_000 + 60_000 });
  });
  r.fakes.wakeRefusals = 1_000;
  await r.ticks(2);
  r.fakes.advance(2 * 60_000);
  await r.ticks(2);
  expect((await r.run())?.state).toBe('tripped');
  expect(stops(r)).toHaveLength(0);
  r.fakes.wakeRefusals = 0;
  return r;
}
const stops = (r: Rig) => r.fakes.sent.filter(each => each.sendId.endsWith(':trip'));
const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};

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

describe('the words of an older stop', () => {
  test('generation 2 starts first: the lead is not told of the old stop', async () => {
    const r = await stopOwed();
    await goOn(r);
    r.fakes.task = facts({});
    await r.ticks(3);
    expect(stops(r)).toHaveLength(0);
    expect((await r.run())?.state).toBe('active');
  });

  test('control: without a newer run the same owed stop still arrives, once', async () => {
    const r = await stopOwed();
    await r.ticks(3);
    expect(stops(r)).toHaveLength(1);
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

describe('R2-1: a pass is delivered only while no newer run exists', () => {
  /** A judged pass the busy Board could not be told of: the pass row stays owed (nothing told). */
  const passOwed = async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    green(r, HEAD_A);
    const realPassed = r.fakes.board.passed;
    r.fakes.board.passed = async () => {
      throw new Error('the Board is busy');
    };
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.passes).toEqual([]);
    return { r, realPassed };
  };
  const passTexts = (r: Rig) =>
    r.fakes.sent.filter(each => each.sendId.endsWith(':pass') && each.sendId.includes(':g1:'));

  test('control: without a newer run the owed pass moves the task to built and tells the lead', async () => {
    const { r, realPassed } = await passOwed();
    r.fakes.board.passed = realPassed;
    await r.ticks(3);
    expect(r.fakes.passes).toEqual([{ task: 'F12', sha: HEAD_A }]);
    expect(passTexts(r)).toHaveLength(1);
  });

  test('a newer run started first: the old pass moves nothing and tells nothing', async () => {
    const { r, realPassed } = await passOwed();
    await goOn(r);
    r.fakes.board.passed = realPassed;
    await r.ticks(3);
    expect(r.fakes.passes.filter(each => each.sha === HEAD_A)).toEqual([]);
    expect(passTexts(r)).toHaveLength(0);
  });
});

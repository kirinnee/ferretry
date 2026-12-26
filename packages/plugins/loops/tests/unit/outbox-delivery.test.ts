/**
 * TELLING WHAT WAS DECIDED (`outbox-delivery.ts`), over the real rows. A decision is stored in one write with what tells it; the look after it
 * moves the Board, writes the note and wakes the lead, each part once, a refused one again at the next look. What is no longer true is
 * never told: the owner's Go on starts a new run, and an old stop may neither move the task under it nor tell the lead to wait.
 */
import { describe, expect, test } from 'bun:test';
import { LEAD_MESSAGE_MAX } from '../../daemon/lib/rounds/lead-words.ts';
import { HEAD_A, HEAD_B, SPEC, facts } from '../support/rounds-facts.ts';
import { NEED, type Rig, openRound, rig, seat, toHead, toReviewing } from '../support/rounds-rig.ts';

const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
const tripTexts = (r: Rig) => r.fakes.sent.filter(each => each.sendId.endsWith(':trip'));
const TRIP_KEY = 'loops.trip:F12:g1:3';
const holdOf = (ask: string | undefined) => ({
  stage: ask === undefined ? 'work' : 'stalled',
  hold: ask === undefined ? undefined : { ask, words: 'Two rounds did not finish.' },
});
const busy = async (): Promise<never> => {
  throw new Error('the Board is busy');
};
/** The owner's Go on: the same task runs again. */
const goOn = async (r: Rig): Promise<void> => {
  expect(await r.start('go-on-2')).toBe(true);
  expect((await r.run())?.generation).toBe(2);
};
const wait = (over: Partial<Parameters<Rig['ledger']['enqueue']>[1]> = {}) => ({
  round: 1,
  visit: 1,
  kind: 'waits:reviewer',
  terminal: false,
  recipient: 'fy-lead',
  message: { type: 'text' as const, text: 'the reviewer waits for room', note: true, wake: true },
  ...over,
});
const say = async (r: Rig, over: Partial<Parameters<Rig['ledger']['enqueue']>[1]> = {}): Promise<void> => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  await r.ledger.enqueue(run, wait(over), r.fakes.now);
};
const rowOf = async (r: Rig, kind: string) => (await r.ledger.outboxOf('F12')).find(row => row.kind === kind);

describe('a stop that asks the owner', () => {
  const stopped = async (setup?: (r: Rig) => void): Promise<Rig> => {
    const r = await rig();
    setup?.(r);
    await openRound(r, 3);
    await r.trip(['round-cap'], 'The round limit is used up.');
    return r;
  };

  test('stalls the task, tells the lead with the three choices, notes once and asks nobody itself; again is a no-op', async () => {
    const r = await stopped();
    await r.look();
    expect(r.fakes.staged).toEqual([
      { task: 'F12', stage: 'stalled', reason: 'The round limit is used up.', ask: TRIP_KEY },
    ]);
    const told = tripTexts(r)[0]?.message;
    expect(told).toContain('F12 is now stalled');
    expect(told).toContain('the owner has one item (More rounds | New spec | Drop it)');
    expect(told).not.toContain('split');
    await r.look(3);
    expect([r.fakes.staged.length, r.fakes.notes.length, tripTexts(r).length]).toEqual([1, 1, 1]);
  });

  test('a Board that cannot move the task is said, and the lead is told to move it; no item is promised', async () => {
    const r = await stopped(each => {
      each.fakes.stageResult = { moved: false, reason: 'the card is locked' };
    });
    await r.look();
    const told = tripTexts(r)[0]?.message ?? '';
    expect(told).toContain('F12 was NOT moved to stalled (the card is locked): move it yourself');
    expect(told).toContain('Nobody was asked');
    expect(told).not.toContain('three choices');
  });

  test('a passed deadline FAILS the task: nobody was asked and the lead decides', async () => {
    const r = await rig();
    await openRound(r);
    await r.trip(['deadline-passed'], 'The deadline has passed.');
    await r.look();
    expect(r.fakes.staged[0]).toMatchObject({ task: 'F12', stage: 'failed', reason: 'The deadline has passed.' });
    const told = tripTexts(r)[0]?.message ?? '';
    expect(told).toContain('F12 is now failed: the task failed on its deadline');
    expect(told).toContain('Nobody was asked and no item was raised');
  });

  test('before any round it says "before its first round", never "after round 0"', async () => {
    const r = await rig();
    await r.trip(['deadline-passed'], 'The deadline has passed.');
    await r.look();
    expect(tripTexts(r)[0]?.message).toContain('before its first round');
    expect(tripTexts(r)[0]?.message).not.toContain('round 0');
  });

  test('a Board that was busy: the task is stalled at a later look; when Go on came first, never', async () => {
    for (const again of [false, true]) {
      const r = await rig();
      const { stage } = r.fakes.board;
      r.fakes.board.stage = busy;
      await openRound(r, 3);
      await r.trip();
      await r.look(2);
      expect(r.fakes.staged).toEqual([]);
      if (again) await goOn(r);
      r.fakes.board.stage = stage;
      await r.look(3);
      expect([again, r.fakes.staged.length, r.fakes.notes.length, tripTexts(r).length]).toEqual(
        again ? [true, 0, 0, 0] : [false, 1, 1, 1],
      );
    }
  });

  /** The Board was moved and its answer is kept; the lead's inbox took nothing yet. */
  const textOwed = async (): Promise<Rig> => {
    const r = await stopped(each => {
      each.fakes.wakeRefusals = 1_000;
    });
    await r.look(2);
    expect([r.fakes.staged.length, tripTexts(r).length]).toEqual([1, 0]);
    r.fakes.wakeRefusals = 0;
    return r;
  };

  test('its text is told late while the Board still holds the question, and not once Go on was pressed', async () => {
    const held = await textOwed();
    held.fakes.held = holdOf(TRIP_KEY);
    await held.look(3);
    expect(tripTexts(held)).toHaveLength(1);

    const answered = await textOwed();
    answered.fakes.held = holdOf(undefined);
    await answered.look(3);
    expect(tripTexts(answered)).toEqual([]);

    const newer = await textOwed();
    await goOn(newer);
    newer.fakes.held = holdOf(TRIP_KEY);
    await newer.look(3);
    expect(tripTexts(newer)).toEqual([]);
  });

  test('a Board that cannot be read leaves the text owed, and it is told when the Board answers', async () => {
    const r = await textOwed();
    r.fakes.board.hold = busy;
    await r.look(3);
    expect(tripTexts(r)).toEqual([]);
    r.fakes.board.hold = async () => holdOf(TRIP_KEY);
    await r.look(3);
    expect(tripTexts(r)).toHaveLength(1);
  });

  test('one that FAILED the task, or that the Board refused, has no hold: its text is still told late', async () => {
    for (const refused of [false, true]) {
      const r = await rig();
      if (refused) r.fakes.stageResult = { moved: false, reason: 'the card is locked' };
      r.fakes.wakeRefusals = 1_000;
      await openRound(r);
      await r.trip(refused ? ['round-cap'] : ['deadline-passed']);
      await r.look(2);
      r.fakes.wakeRefusals = 0;
      r.fakes.held = holdOf(undefined);
      await r.look(3);
      expect(tripTexts(r)).toHaveLength(1);
    }
  });
});

describe('the note of an end that asks nobody', () => {
  test('one a busy Board still owes is written later, and is void once a newer run exists', async () => {
    for (const again of [false, true]) {
      const r = await rig();
      const { note } = r.fakes.board;
      r.fakes.board.note = busy;
      await r.end('stopped', 'enough');
      await r.look(2);
      if (again) await goOn(r);
      r.fakes.board.note = note;
      await r.look(3);
      expect(r.fakes.notes).toEqual(again ? [] : ['The loop ended (stopped): enough.']);
    }
  });
});

describe('a pass', () => {
  const passed = async (setup?: (r: Rig) => void): Promise<Rig> => {
    const r = await rig();
    setup?.(r);
    await toReviewing(r, HEAD_A);
    await r.pass(HEAD_A);
    return r;
  };

  test('moves the task once and tells the lead in the loop’s own words, note and message alike', async () => {
    const r = await passed(each =>
      each.saysOfAPass(async (entry, sha, board) => `round ${String(entry.round)} of ${sha}: ${String(board.moved)}`),
    );
    await r.look(3);
    expect(r.fakes.moved).toEqual([{ task: 'F12', sha: HEAD_A }]);
    expect(r.fakes.notes).toEqual([`round 1 of ${HEAD_A}: true`]);
    expect(toLead(r)).toEqual([`F12: round 1 of ${HEAD_A}: true`]);
  });

  test('of a run of the loop before this one is told too: the small notes are counted, and a long text is cut to what a box takes', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await r.rounds.submitFindings(
      { caller: reviewer, requestId: 'small' },
      {
        task: 'F12',
        round: 1,
        sha: HEAD_A,
        findings: [
          { ...NEED, severity: 'low', evidence: [{ kind: 'code-reading', detail: 'a comment is misplaced' }] },
        ] as never,
      },
    );
    r.fakes.moveResult = { moved: false, reason: `the Board refused: ${'its deadline has passed '.repeat(20)}` };
    await r.pass(HEAD_A);
    await r.look(2);
    const [told = ''] = toLead(r);
    expect(told).toContain('NOT built (the Board refused: its deadline has passed');
    expect(told).toContain('1 small note: fy round show F12');
    expect(told.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    // The count is made when it is told: the stored row has no key for it.
    expect(Object.keys((await rowOf(r, 'pass'))?.message ?? {})).not.toContain('small');
  });

  test('says which pull request it is, that there is none, or that it is unclear, as the row says', async () => {
    const PR = 'https://github.com/o/r/pull/9';
    for (const [over, words] of [
      [{ pr: PR }, `PR: ${PR}.`],
      [{}, 'No pull request is linked.'],
      [{ prLinks: 2 }, 'Its pull request is unclear: find it.'],
    ] as const) {
      const r = await rig();
      await toReviewing(r, HEAD_A);
      await r.pass(HEAD_A, over);
      await r.look();
      expect(toLead(r)[0]).toContain(words);
    }
  });

  test('of a spec that changed meanwhile is told as NOT moved: the Board is never asked', async () => {
    const r = await passed();
    r.fakes.task = facts({ specMarkdown: SPEC.replace('lint is clean', 'lint is spotless') });
    await r.look();
    expect(r.fakes.moved).toEqual([]);
    expect(toLead(r)[0]).toContain('NOT built (the approved spec changed after the rounds passed)');
  });

  test('a busy Board still owes moves the task later; when a newer run started first, it moves and tells nothing', async () => {
    for (const again of [false, true]) {
      const r = await rig();
      const { built } = r.fakes.board;
      r.fakes.board.built = busy;
      await toReviewing(r, HEAD_A);
      await r.pass(HEAD_A);
      await r.look(2);
      if (again) await goOn(r);
      r.fakes.board.built = built;
      await r.look(3);
      expect([r.fakes.moved.length, toLead(r).length]).toEqual(again ? [0, 0] : [1, 1]);
    }
  });

  test('is told whatever the run does next, and voided for a lead that is gone; the note is not doubled', async () => {
    const r = await passed(each => {
      each.fakes.wakeRefusals = 1_000;
    });
    await r.look(2);
    expect([r.fakes.notes.length, toLead(r).length]).toEqual([1, 0]);
    r.fakes.leads.clear();
    await r.look();
    expect((await rowOf(r, 'pass'))?.voided).toContain('fy-lead is gone');
    expect(r.fakes.notes).toHaveLength(1);
  });

  test('waits for a lead that is NOT KNOWN YET (the records are still loading), and is told once when it is there', async () => {
    const r = await passed(each => {
      each.fakes.wakeRefusals = 1_000;
    });
    await r.look(2);
    r.fakes.leads.clear();
    r.fakes.rosterComplete = false;
    r.restart();
    await r.look(3);
    expect(await rowOf(r, 'pass')).toMatchObject({ voided: null, done: false });
    r.fakes.leads.add('fy-lead');
    r.fakes.rosterComplete = true;
    r.fakes.wakeRefusals = 0;
    await r.look(2);
    expect((await rowOf(r, 'pass'))?.done).toBe(true);
    expect(toLead(r)).toHaveLength(1);
  });
});

describe('a line about a moment', () => {
  test('is never written about a build that is gone, and is void when the round moved on or the run is over', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await say(r, { visit: 5, kind: 'wrong-visit' });
    expect(await rowOf(r, 'wrong-visit')).toBeUndefined();
    await say(r, { kind: 'old-visit' });
    await toHead(r, HEAD_B);
    await r.look();
    expect((await rowOf(r, 'old-visit'))?.voided).toContain('moved on');
    await say(r, { kind: 'last-line', visit: 2 });
    await r.end();
    await r.look();
    expect((await rowOf(r, 'last-line'))?.voided).toContain('is over');
    expect(toLead(r)).toEqual([]);
  });

  test('that a round was not finished waits for a lead that has ended, and is void once its run is over or a newer one works', async () => {
    const late = async (then: (r: Rig) => Promise<void>) => {
      const r = await rig();
      await toReviewing(r, HEAD_A);
      const text = 'Round 1 was not finished. End it: fy round stop F12.';
      await say(r, { kind: 'missed', terminal: true, message: { type: 'text', text, note: true, wake: true } });
      r.fakes.wakeRefusals = 1_000;
      await r.look(2);
      await then(r);
      r.fakes.wakeRefusals = 0;
      await r.look(2);
      return {
        typed: toLead(r).filter(line => line.includes('was not finished')).length,
        row: await rowOf(r, 'missed'),
      };
    };
    const over = async (r: Rig) => void (await r.end());
    const newer = async (r: Rig) => {
      await over(r);
      await goOn(r);
    };

    expect(await late(async () => undefined)).toMatchObject({ typed: 1, row: { done: true, noted: true } });
    for (const then of [over, newer])
      expect(await late(then)).toMatchObject({
        typed: 0,
        row: { noted: true, voided: 'the run it was about is over' },
      });
  });

  test('to a reviewer that has ended is void', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    r.fakes.wakeRefusals = 1_000;
    await say(r, { recipient: reviewer });
    await r.look();
    r.fakes.end(reviewer);
    await r.look();
    expect((await rowOf(r, 'waits:reviewer'))?.voided).toContain('is gone');
  });

  test('the lead’s inbox refused is sent again at every look under the SAME id, noted once and told once', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await say(r);
    r.fakes.wakeRefusals = 1_000;
    await r.look(20);
    expect(r.fakes.wakeRefusals).toBe(980);
    r.fakes.wakeRefusals = 0;
    await r.look(3);
    expect(r.fakes.sent.map(each => each.sendId)).toEqual(['round:F12:g1:1:v1:waits:reviewer']);
    expect(r.fakes.notes).toHaveLength(1);
  });

  test('nobody takes for a day is given up on, and the row says why', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await say(r);
    r.fakes.wakeRefusals = 1_000;
    await r.look();
    r.fakes.advance(25 * 60 * 60_000);
    await r.look();
    expect((await rowOf(r, 'waits:reviewer'))?.voided).toContain('within a day');
  });

  test('owed to a lead that has ENDED, or that is not known yet, is not struck out after a day', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await say(r);
    r.fakes.wakeRefusals = 1_000;
    await r.look();
    r.fakes.leads.delete('fy-lead');
    r.fakes.rosterComplete = false;
    r.fakes.advance(25 * 60 * 60_000);
    await r.look();
    expect((await rowOf(r, 'waits:reviewer'))?.voided).toBeNull();
    r.fakes.leads.add('fy-lead');
    r.fakes.rosterComplete = true;
    r.fakes.standings.set('fy-lead', 'ended');
    await r.look(4);
    expect((await rowOf(r, 'waits:reviewer'))?.voided).toBeNull();
  });

  test('that cannot be delivered is warned about and tried again, and holds up nobody else', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await say(r, { message: { type: 'text', text: 'hi', note: true, wake: false } });
    await say(r, { kind: 'second', message: { type: 'text', text: 'and you', note: false, wake: true } });
    const { note } = r.fakes.board;
    r.fakes.board.note = busy;
    await r.look();
    expect(r.fakes.warnings.filter(each => each.includes('could not be delivered'))).toHaveLength(1);
    expect(toLead(r)).toEqual(['F12: and you']);
    r.fakes.board.note = note;
    await r.look();
    expect(r.fakes.notes).toEqual(['hi']);
  });
});

describe('a task that runs again', () => {
  test('ends again with one note and one message of its own, under its own ids', async () => {
    const r = await rig();
    await openRound(r);
    await r.trip();
    await r.look(2);
    await goOn(r);
    await openRound(r, 2);
    await seat(r, 'builder', 'builder');
    r.fakes.held = holdOf('loops.trip:F12:g2:2');
    await r.trip();
    await r.look(2);
    expect(r.fakes.notes).toHaveLength(2);
    expect(r.fakes.sent.map(each => each.sendId)).toEqual(['round:F12:g1:1:trip', 'round:F12:g2:2:trip']);
    expect(r.fakes.warnings).toEqual([]);
  });
});

/**
 * The closed list of waits (round-waits.ts) and the three old faults it brought to light: B1 (a launch that failed once stood for ever),
 * B3 (the folder's head unreadable when a worker should start was only logged) and B4 (a run the runner itself ended was told as a note
 * nobody reads).
 */
import { describe, expect, test } from 'bun:test';
import { ROUND_TIMES } from '../../contract/round-run.ts';
import { ROUND_WAITS, type WaitRow } from '../../daemon/lib/rounds/round-waits.ts';
import { facts } from '../support/rounds-facts.ts';
import { rig, type Rig } from '../support/rounds-rig.ts';

const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
const rows = Object.entries(ROUND_WAITS) as [string, WaitRow][];

describe('the record', () => {
  test('nobody is told only for a wait that ends within 90 minutes, or one that is owed (none is)', () => {
    for (const [key, row] of rows) {
      if (row.told !== 'nobody' || row.owed !== undefined) continue;
      expect(typeof row.end === 'object' ? row.end.afterMs : Number.POSITIVE_INFINITY, key).toBeLessThanOrEqual(
        ROUND_TIMES.buildMs,
      );
    }
    expect(rows.filter(([, row]) => row.owed !== undefined).map(([key]) => key)).toEqual([]);
  });

  test('every row says what wakes it, and a row that names a wake within looks has a positive count unless nothing wakes it', () => {
    for (const [key, row] of rows) {
      expect(row.wakes.length, key).toBeGreaterThan(0);
      expect(row.withinLooks, key).toBeGreaterThanOrEqual(0);
    }
  });

  test('a wait without an end is told: open-told and person rows never have told nobody', () => {
    for (const [key, row] of rows)
      if (row.end === 'open-told' || row.end === 'person' || row.end === 'midnight') {
        if (row.owed === undefined) expect(row.told, key).not.toBe('nobody');
      }
  });
});

describe('B1: a start whose request id a failed launch burnt', () => {
  test('is told once per kind and missed after three answers, never a wait for ever', async () => {
    const r = await rig();
    r.fakes.startRefusal = { over: true, sentence: 'the request id was used by a launch that never ran' };
    await r.ticks(2); // opens the round, first start answer
    expect(toLead(r).filter(message => message.includes('could not start'))).toHaveLength(1);
    expect((await r.round())?.missed).toBeFalsy();
    await r.ticks(2);
    expect((await r.round(1))?.missed).toBe(true);
    expect(toLead(r).filter(message => message.includes('could not start'))).toHaveLength(1);
  });
});

describe('a computer with no room: a wait, never a missed round', () => {
  test('the lead is told once and told to do nothing; many refusals miss nothing; the run says why after five minutes; the start goes on when there is room', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'The machine is overloaded; try again in a few minutes.';
    await r.ticks(8);
    expect((await r.round(1))?.missed).toBeFalsy();
    const told = toLead(r).filter(message => message.includes('waits: this computer is too busy'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('you are told');
    expect(toLead(r).some(message => message.includes('could not start'))).toBe(false);
    r.fakes.advance(6 * 60_000);
    await r.ticks(1);
    expect((await r.run())?.reason ?? '').toMatch(/^Waiting since .*too busy to start another ferret/u);
    r.fakes.startRefusal = undefined;
    await r.ticks(2);
    expect((await r.round(1))?.missed).toBeFalsy();
    expect((await r.run())?.reason ?? null).toBeNull();
  });

  test('the real shape of the refusal ({ code, sentence }) is a busy computer too', async () => {
    const r = await rig();
    r.fakes.startRefusal = {
      code: 'runner_unavailable',
      sentence: 'The machine is overloaded; try again in a few minutes.',
    };
    await r.ticks(4);
    expect((await r.round(1))?.missed).toBeFalsy();
    expect(toLead(r).filter(message => message.includes('waits: this computer is too busy'))).toHaveLength(1);
  });

  test('a full disk says so, and a refusal of another kind takes the busy line away', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'The disk is nearly full; try again in a few minutes.';
    await r.ticks(2);
    r.fakes.advance(6 * 60_000);
    await r.ticks(1);
    expect((await r.run())?.reason ?? '').toContain('Free some space');
    r.fakes.startRefusal = 'the login of this runtime has ended';
    await r.ticks(1);
    expect((await r.run())?.reason ?? null).toBeNull();
  });
});

describe('B3: the head cannot be read when a worker should start', () => {
  test('the lead is told once, and the start goes on when the head can be read', async () => {
    const r = await rig();
    r.fakes.head = { ok: false, error: 'the folder is not readable' };
    await r.ticks(2);
    await r.ticks(20);
    expect(toLead(r).filter(message => message.includes('head could not be read'))).toHaveLength(1);
    expect(r.fakes.started).toHaveLength(0);
    r.fakes.head = { ok: true, value: 'a'.repeat(40) };
    await r.ticks(1);
    expect(r.fakes.started).toHaveLength(1);
  });
});

describe('B4: a run the runner itself ended wakes the lead, once, with the reason', () => {
  test('the spec lost its approval', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.task = facts({ specApproved: false });
    await r.ticks(5);
    const told = toLead(r).filter(message => message.includes('Rounds ended (stopped)'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('the spec has no approval');
  });

  test('the lead’s own stop is NOT told back to it (it knows)', async () => {
    const r = await rig();
    await r.ticks(2);
    await r.runner.stopRun((await r.run())!, 'the lead stopped it');
    await r.ticks(3);
    expect(toLead(r).filter(message => message.includes('Rounds ended'))).toHaveLength(0);
  });
});

describe('e: the lead no longer exists', () => {
  test('the run ends stopped with that reason, the store lists it, and the table has its row (told: the owner)', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.leads.delete('fy-lead');
    await r.ticks(3);
    const run = await r.run();
    expect(run?.state).toBe('stopped');
    expect(run?.reason).toMatch(/no longer exists/u);
    expect((await r.runs.leadGone()).map(each => each.task)).toEqual(['F12']);
    const row = ROUND_WAITS['lead-gone'];
    expect(row.told).toBe('owner');
    expect(row.words.test('The rounds ended, because the ferret that led this task is gone.')).toBe(true);
  });

  test('a lead that is only not known yet (the roster is not whole) ends nothing', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.leads.delete('fy-lead');
    r.fakes.rosterComplete = false;
    await r.ticks(3);
    expect((await r.run())?.state).toBe('active');
    expect(await r.runs.leadGone()).toEqual([]);
  });
});

test('a: the words of a stop row are the words the program says (the table is not only judged by its own shape)', async () => {
  const { moneyInnerAgentsSentence, moneyKeptSentence, moneyNearSentence, moneyClosedKeptSentence } = await import(
    '../../contract/money-words.ts'
  );
  const { spendNeverReadWords, spendNotReadWords, spendStopWords } = await import('../../contract/ferret-words.ts');
  expect(moneyNearSentence('run', 2.8, 3)).toMatch(ROUND_WAITS['too-little-left'].words);
  expect(moneyClosedKeptSentence('task-day', 3.6, 5, 2)).toMatch(ROUND_WAITS['too-little-left'].words);
  expect(moneyKeptSentence('project-day', 8.1, 10, { next: 'lead' })).toMatch(ROUND_WAITS['others-reserve'].words);
  expect(`No new ferret may start until spend is known. ${spendNotReadWords(['peggie'])}`).toMatch(
    ROUND_WAITS['other-unknown'].words,
  );
  expect(moneyInnerAgentsSentence(['peggie'])).toMatch(ROUND_WAITS['other-unknown'].words);
  expect(spendNeverReadWords(['peggie'])).toMatch(ROUND_WAITS['left-unread'].words);
  // Nobody is told of the run's own unread ferret: the words of that row are those of the stop that ends it.
  expect(spendStopWords(['peggie'])).toMatch(ROUND_WAITS['spend-unknown'].words);
});

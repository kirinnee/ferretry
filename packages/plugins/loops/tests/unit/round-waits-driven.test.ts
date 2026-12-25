/**
 * The list of waits (round-waits.ts) against the program: each reason is really entered with the real runner and the real money, and the
 * row itself is what is compared: who is told and in what words (once, and never again while it lasts), what wakes it within its looks,
 * and how it ends at its own time. Nothing here repeats a number of the list: change the row and its test turns red.
 */
import { describe, expect, test } from 'bun:test';
import { ROUND_WAITS, type WaitReason, type WaitRow } from '../../daemon/lib/rounds/round-waits.ts';
import { drivenRig, LOOK_MS, type Driven } from '../support/driven-rig.ts';
import { facts, HEAD_A } from '../support/rounds-facts.ts';
import { CONFIG, review } from '../support/rounds-rig.ts';

const row = (reason: WaitReason): WaitRow => ROUND_WAITS[reason];
const HOUR = 240;

/** Entered: the reason is the row's, and exactly those are told whom the row names, in its words; twenty more looks add nothing. */
async function entered(d: Driven, reason: WaitReason, before = 0): Promise<void> {
  expect(d.waitOf()).toBe(reason);
  const told = row(reason).told === 'lead' ? 1 : 0;
  if (row(reason).told !== 'lead') expect(row(reason).told).toBe('nobody');
  const messages = d.toLead().slice(before);
  expect(messages).toHaveLength(told);
  if (told === 1) {
    expect(messages[0]).toMatch(row(reason).words);
    expect(String(row(reason).words), 'words that fit everything prove nothing').not.toBe('/./u');
  }
}
async function still(d: Driven, reason: WaitReason, looks: number, before = 0): Promise<void> {
  const started = d.fakes.started.length;
  await d.looks(looks);
  await entered(d, reason, before);
  expect(d.fakes.started, 'nothing starts while it waits').toHaveLength(started);
  expect(await d.state()).toBe('active');
  expect(await d.store.stops()).toHaveLength(0);
}
/** The fact is there: within the row's looks the wait is over and a ferret starts. */
async function woken(d: Driven, reason: WaitReason, then = 0): Promise<void> {
  const started = d.fakes.started.length;
  await d.looks(row(reason).withinLooks);
  expect(d.waitOf()).not.toBe(reason);
  await d.looks(then);
  expect(d.fakes.started.length).toBeGreaterThan(started);
}
/** Nothing wakes it: at the row's own time, not a look before it, the run stops once, with one item and one message in the same words. */
async function stopsAtItsTime(d: Driven, reason: WaitReason, waited: number): Promise<void> {
  const { end } = row(reason);
  if (typeof end !== 'object' || end.becomes !== 'stop+item') throw new Error(`${reason} does not end in a stop`);
  const due = end.afterMs / LOOK_MS;
  await d.looks(due - waited - 1);
  expect(await d.state(), 'one look before its time').toBe('active');
  expect(await d.store.stops()).toHaveLength(0);
  const before = d.toLead().length;
  await d.looks(3);
  expect(await d.state(), 'at its time').toBe('tripped');
  await d.looks(10);
  const stops = await d.store.stops();
  expect(stops).toHaveLength(1);
  expect(await d.items(), 'one item').toHaveLength(1);
  const told = d.toLead().slice(before);
  expect(told, 'one message').toHaveLength(1);
  expect(told[0]).toContain(stops[0]?.sentence ?? 'no stop');
  if (row(reason).told === 'nobody') expect(stops[0]?.sentence).toMatch(row(reason).words);
}

const TWO = { ...CONFIG, runtimes: { ...CONFIG.runtimes, reviewers: ['codex-review', 'codex-review-b'] } };
const BUILDER = 'fy-F12-1-builder';
const REVIEWER = 'fy-F12-1-reviewer-0';

/** The builder has spent `usd`, left a commit and ended; the next look asks for what comes after it. */
async function built(usd: number, d: Driven): Promise<Driven> {
  await d.looks(2);
  expect(d.fakes.started.map(each => each.requestId)).toEqual(['round:F12:1:builder']);
  d.spent.set(BUILDER, usd);
  await d.looks(1);
  d.fakes.head = { ok: true, value: HEAD_A };
  d.end(BUILDER);
  return d;
}

describe('spend-unknown: this run’s own ferret is not read, or Usage is off', () => {
  const ways: readonly [string, (d: Driven) => void, (d: Driven) => void][] = [
    ['the builder’s figure is pending', d => d.unread.add(BUILDER), d => d.unread.delete(BUILDER)],
    [
      'Usage is off',
      d => {
        d.usageOff.is = true;
      },
      d => {
        d.usageOff.is = false;
      },
    ],
  ];
  for (const [what, take, give] of ways) {
    test(`${what}: nobody is told, and it goes on when it is read`, async () => {
      const d = await built(0.5, await drivenRig());
      take(d);
      await d.looks(1);
      await entered(d, 'spend-unknown');
      await still(d, 'spend-unknown', 10);
      give(d);
      await woken(d, 'spend-unknown', 2);
      expect(d.toLead()).toHaveLength(0);
    });
    test(`${what} and stays so: the stop at its own time, one item, one message`, async () => {
      const d = await built(0.5, await drivenRig());
      take(d);
      await d.looks(1);
      await entered(d, 'spend-unknown');
      await stopsAtItsTime(d, 'spend-unknown', 0);
    });
  }
});

describe('others-reserve: only ferrets of another task fill the day', () => {
  /** A day of $10.00: three living ferrets of F99 at $2.10 use $6.30, and with four reserves of $1.00 the day is full. */
  const full = async (): Promise<Driven> => {
    const d = await drivenRig();
    const usual = d.deps.limits();
    d.deps.limits = () => ({ ...usual, projectUsdPerDay: { value: 10, setBy: 'project' } });
    for (const id of ['fy-a', 'fy-b', 'fy-c']) await d.neighbour(id, 2.1);
    await d.looks(2);
    return d;
  };
  test('told once, and it goes on when one of them ends and is read', async () => {
    const d = await full();
    await entered(d, 'others-reserve');
    await still(d, 'others-reserve', 20);
    d.end('fy-b');
    await woken(d, 'others-reserve');
  });
  test('nothing ends: a day of looks later it still waits, told once, and nothing was stopped', async () => {
    expect(row('others-reserve').end).toBe('open-told');
    const d = await full();
    await still(d, 'others-reserve', HOUR);
  });
});

describe('own-idle: an idle ferret of this run holds what the next seat needs', () => {
  /** The first reviewer gave READY and its terminal is still open; the second seat is due. */
  const idle = async (builder: number, reviewer: number): Promise<Driven> => {
    const d = await drivenRig(TWO);
    d.fakes.task = facts({ risk: 'high' });
    await built(builder, d);
    await d.looks(2);
    expect(d.fakes.started.at(-1)?.requestId).toBe('round:F12:1:reviewer-0');
    d.spent.set(REVIEWER, reviewer);
    await review(d.r, REVIEWER, 1, HEAD_A, 'ready');
    await d.looks(1);
    return d;
  };
  test('$2.50 of $3.00: told once, and it goes on when that ferret ends', async () => {
    const d = await idle(2.3, 0.2);
    await entered(d, 'own-idle');
    await still(d, 'own-idle', 20);
    d.end(REVIEWER);
    await woken(d, 'own-idle');
    expect(d.fakes.started.at(-1)?.requestId).toBe('round:F12:1:reviewer-1');
  });
  test('$2.50 and nobody ends: the stop at its own time', async () => {
    const d = await idle(2.3, 0.2);
    await entered(d, 'own-idle');
    await stopsAtItsTime(d, 'own-idle', 0);
  });
  test('$2.80: its end makes the stop, because not even one more fits', async () => {
    const d = await idle(2.3, 0.5);
    await entered(d, 'own-idle');
    d.end(REVIEWER);
    await d.looks(row('own-idle').withinLooks);
    expect((await d.store.stops())[0]?.sentence).toMatch(ROUND_WAITS['too-little-left'].words);
  });
});

test('too-little-left: $2.80 of $3.00 and nobody works: the stop in the look that asks, one item, one message, no "waits to start"', async () => {
  const d = await built(2.8, await drivenRig());
  await d.looks(1);
  expect(await d.store.stops(), 'before the seat is due').toHaveLength(0);
  await d.looks(1);
  const stops = await d.store.stops();
  expect(stops).toHaveLength(1);
  expect(stops[0]?.sentence).toMatch(ROUND_WAITS['too-little-left'].words);
  expect(ROUND_WAITS['too-little-left'].end).toEqual({ afterMs: 0, becomes: 'stop+item' });
  await d.looks(10);
  expect(await d.state()).toBe('tripped');
  expect(await d.items()).toHaveLength(1);
  expect(d.toLead()).toHaveLength(1);
  expect(d.toLead()[0]).toContain(stops[0]?.sentence ?? 'no stop');
});

describe('the lead', () => {
  test('lead-unknown: the ferrets are still loading: nothing changes for an hour, and it goes on when the lead is there', async () => {
    const d = await drivenRig();
    await d.looks(1);
    d.fakes.leads.clear();
    d.fakes.rosterComplete = false;
    await d.looks(1);
    await still(d, 'lead-unknown', HOUR);
    d.fakes.leads.add('fy-lead');
    await woken(d, 'lead-unknown');
  });
  test('the lead is gone: the run ends, its ferrets are stopped, and no message goes to somebody who is not there', async () => {
    const d = await drivenRig();
    await d.looks(3);
    expect(d.fakes.standings.get(BUILDER)).toBe('live');
    d.fakes.leads.clear();
    await d.looks(3);
    expect(await d.state()).toBe('stopped');
    expect((await d.r.runs.get('F12'))?.reason).toContain('no longer exists');
    expect(d.fakes.standings.get(BUILDER)).toBe('ended');
    expect(d.toLead()).toHaveLength(0);
  });
});

describe('other-unknown: a ferret of another run is not read', () => {
  const beside = async (): Promise<Driven> => {
    const d = await drivenRig();
    d.fakes.leads.add('fy-other');
    await d.r.runs.start('fy-other', 'start-2', {
      task: 'F99',
      project: d.run.project,
      lead: 'fy-other',
      config: CONFIG,
      at: d.fakes.now,
    });
    await d.neighbour('fy-far', 0.5);
    d.unread.add('fy-far');
    await d.looks(2);
    return d;
  };
  test('the lead is told once whose spend it is, and it goes on when that is read', async () => {
    const d = await beside();
    await entered(d, 'other-unknown');
    expect(d.toLead()[0]).toContain('fy-far');
    await still(d, 'other-unknown', 5);
    d.unread.delete('fy-far');
    await woken(d, 'other-unknown');
  });
  test('it stays unread: THAT run stops, this one never does and goes on at the latest at the row’s time', async () => {
    const { end } = row('other-unknown');
    if (typeof end !== 'object' || end.becomes !== 'on') throw new Error('other-unknown does not end by going on');
    const d = await beside();
    const started = d.fakes.started.length;
    await d.looks(end.afterMs / LOOK_MS / 2 - 3);
    expect(await d.state('F99')).toBe('active');
    await d.looks(4);
    expect(await d.state('F99')).toBe('tripped');
    await entered(d, 'other-unknown');
    await d.looks(end.afterMs / LOOK_MS / 2);
    expect(d.waitOf()).not.toBe('other-unknown');
    expect(d.fakes.started.length).toBeGreaterThan(started);
    expect(await d.state()).toBe('active');
  });
});

test('every reason of the runner is driven here or stands in this list by name: a new row cannot come in without one of the two', () => {
  const driven = ['spend-unknown', 'others-reserve', 'own-idle', 'other-unknown', 'lead-unknown'];
  const elsewhere = {
    'money-doors.test.ts': ['left-unread', 'task-unread', 'runs-of-day', 'money-says-no'],
    'rounds-waits.test.ts': ['launch-burnt', 'head-unread-at-start'],
    'rounds-launch-refusals.test.ts': ['start-refused', 'start-refused-certain'],
    'not driven yet': [
      'gate-shut',
      'machine-full',
      'project-full',
      'worker-runs',
      'reviewers-run',
      'verifier-runs',
      'quick-fix-runs',
      'design-runs',
      'head-unread',
      'head-moving',
      'ci-unread',
      'checks-pending',
    ],
  };
  const runner = Object.entries(ROUND_WAITS).filter(([, each]) => each.where === 'runner');
  expect(runner.map(([key]) => key).sort()).toEqual([...driven, ...Object.values(elsewhere).flat()].sort());
});

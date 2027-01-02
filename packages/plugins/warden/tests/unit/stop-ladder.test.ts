import { describe, expect, test } from 'bun:test';
import { needsOwnerWords, StopSchema, type StopInput } from '../../contract/stops.ts';
import { StopLadderService, StopQuestionKept, type StopLadderPorts } from '../../daemon/lib/stop-ladder-service.ts';
import { ferretNameOf, ferretsNow, isAncestorOf, parentLine, parentStateOf } from '../../daemon/lib/stop-line.ts';
import {
  ackStops,
  EMPTY_STOPS,
  isLive,
  markAsked,
  isolateBadPoints,
  markPassedOver,
  parseStopsMemory,
  planLadder,
  pointRead,
  pruneStops,
  questionItems,
  readStops,
  reportStop,
  settleStop,
  STOP_CLOSED_KEPT_MS,
  STOP_POINTS_MAX,
  type StopsMemory,
} from '../../daemon/lib/stop-points.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { session } from './sweep-harness.ts';
import { StopPointSchema, StopsFileSchema } from '../../contract/stops-state.ts';
import { StateStops } from '../../daemon/adapters/stops-store.ts';
import { wardenState } from '../support/kernel.ts';
import { WARDEN_STOP_CHAINS, WARDEN_STOPS } from '../../contract/index.ts';

const MIN = 60_000;
const T0 = Date.parse('2026-12-24T20:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

type Spec = {
  readonly id: string;
  readonly parent?: string;
  readonly status?: WardenSessionView['state']['status'];
  readonly mode?: 'auto' | 'interactive';
  readonly teammate?: string;
  readonly turnState?: 'working' | 'your-turn' | 'needs-input';
  readonly revoked?: boolean;
};

const view = (spec: Spec): WardenSessionView => {
  const base = session({
    id: spec.id,
    status: spec.status ?? 'running',
    mode: spec.mode ?? 'auto',
    ...(spec.turnState === undefined ? {} : { state: { turnState: spec.turnState } }),
  });
  return {
    ...base,
    config: {
      ...base.config,
      ...(spec.parent === undefined ? {} : { parent: spec.parent }),
      ...(spec.teammate === undefined ? {} : { teammate: spec.teammate }),
      ...(spec.revoked === true ? { credentialRevoked: true } : {}),
    },
  };
};
const fleetOf = (...specs: readonly Spec[]): ReadonlyMap<string, WardenSessionView> =>
  new Map(specs.map(spec => [spec.id, view(spec)]));

const stopOf = (extra: Partial<StopInput> = {}): StopInput => ({
  key: 'warden:stuck:worker',
  kind: 'stopped',
  by: 'warden',
  at: iso(T0),
  ferrets: [{ id: 'worker', name: 'worker' }],
  sentence: 'worker was stuck for an hour.',
  canDo: ['start it again'],
  ...extra,
});

const open = (extra: Partial<StopInput> = {}, memory: StopsMemory = EMPTY_STOPS, nowMs = T0): StopsMemory =>
  reportStop(memory, StopSchema.parse(stopOf(extra)), nowMs).memory;

const lookOf = (fleet: ReadonlyMap<string, WardenSessionView>, nowMs: number) => ({
  nowMs,
  lineOf: (point: Parameters<typeof parentLine>[0]) => parentLine(point, fleet),
  ferretsNow: (point: Parameters<typeof ferretsNow>[0]) => ferretsNow(point, fleet),
});

const LINE = fleetOf(
  { id: 'worker', parent: 'lead', status: 'stopped' },
  { id: 'lead', parent: 'boss', teammate: 'Lead' },
  { id: 'boss', parent: 'top', teammate: 'Boss' },
  { id: 'top', teammate: 'Top' },
);

/** The same line with a ferret a person drives at the top: the chain line of a stop has one hearer. */
const PERSON_ABOVE = fleetOf(
  { id: 'worker', parent: 'lead', status: 'stopped' },
  { id: 'lead', parent: 'boss', teammate: 'Lead' },
  { id: 'boss', parent: 'top', teammate: 'Boss' },
  { id: 'top', teammate: 'Top', mode: 'interactive' },
);

describe('an open point', () => {
  test('is written once per key and numbered from 1, never reusing a number', () => {
    const first = reportStop(EMPTY_STOPS, StopSchema.parse(stopOf()), T0);
    expect(first).toMatchObject({ number: 1, created: true });
    const again = reportStop(first.memory, StopSchema.parse(stopOf()), T0 + MIN);
    expect(again).toMatchObject({ number: 1, created: false });
    expect(again.memory).toBe(first.memory);
    const other = reportStop(first.memory, StopSchema.parse(stopOf({ key: 'other' })), T0);
    expect(other.number).toBe(2);
    expect(other.memory.next).toBe(3);
  });
  test('stays settled when its key is reported again, and settling is idempotent', () => {
    let memory = open();
    memory = settleStop(memory, 'warden:stuck:worker', 'it did not happen', T0);
    expect(memory.points['warden:stuck:worker']?.state).toBe('settled');
    expect(reportStop(memory, StopSchema.parse(stopOf()), T0 + MIN).created).toBe(false);
    expect(settleStop(memory, 'warden:stuck:worker', 'again', T0)).toBe(memory);
    expect(settleStop(memory, 'never', 'x', T0)).toBe(memory);
  });
  test('reads as the page needs it: who was asked, who took it, why the owner is needed', () => {
    let memory = open({ ownerOnly: true });
    expect(readStops(memory, ['warden:stuck:worker', 'nothing'])).toEqual([
      expect.objectContaining({ key: 'warden:stuck:worker', id: 1, state: 'open', asked: [], ownerOnly: true }),
    ]);
    memory = ackStops(memory, { numbers: [1], outcome: 'handled', words: 'on it' }, { kind: 'owner' }, T0).memory;
    expect(pointRead(memory.points['warden:stuck:worker']!)).toMatchObject({
      state: 'acked',
      by: 'owner',
      byName: 'you',
      words: 'on it',
      outcome: 'handled',
    });
  });
  test('reads a damaged or missing store as no open point', () => {
    expect(parseStopsMemory(undefined)).toBe(EMPTY_STOPS);
    expect(parseStopsMemory({ format: 2 })).toBe(EMPTY_STOPS);
    expect(parseStopsMemory(open())).toEqual(open());
  });
  test('forgets old closed points and the oldest past the cap, never an open one', () => {
    let memory = open({ key: 'old' });
    memory = settleStop(memory, 'old', 'over', T0);
    memory = open({ key: 'live' }, memory);
    expect(pruneStops(memory, T0 + MIN)).toBe(memory);
    const later = pruneStops(memory, T0 + STOP_CLOSED_KEPT_MS + MIN);
    expect(Object.keys(later.points)).toEqual(['live']);
    let big = EMPTY_STOPS;
    for (let index = 0; index < STOP_POINTS_MAX + 5; index += 1) {
      big = open({ key: `k${String(index)}` }, big, T0 + index);
      big = settleStop(big, `k${String(index)}`, 'over', T0 + index);
    }
    big = open({ key: 'still-open' }, big);
    const cut = pruneStops(big, T0 + MIN);
    expect(Object.keys(cut.points)).toHaveLength(STOP_POINTS_MAX);
    expect(cut.points['still-open']).toBeDefined();
    expect(isLive(cut.points['still-open']!)).toBe(true);
  });
});

describe('the line of parents', () => {
  test('is the parents above the stopped ferret, nearest first, with what each can do', () => {
    const line = parentLine(open().points['warden:stuck:worker']!, LINE);
    expect(line?.endsAtPerson).toBe(false);
    expect(line?.parents.map(parent => [parent.id, parent.name, parent.state])).toEqual([
      ['lead', 'Lead', 'ready'],
      ['boss', 'Boss', 'ready'],
      ['top', 'Top', 'ready'],
    ]);
  });
  test('starts at the lead a plugin names, and a stop with neither lead nor ferret has no parent', () => {
    const named = parentLine(open({ lead: 'boss' }).points['warden:stuck:worker']!, LINE);
    expect(named?.parents.map(parent => parent.id)).toEqual(['boss', 'top']);
    const none = parentLine(open({ ferrets: [] }).points['warden:stuck:worker']!, LINE);
    expect(none).toEqual({ parents: [], endsAtPerson: false });
  });
  test('cannot be read when the stopped ferret is not in the records, and ends at a record that is gone', () => {
    expect(parentLine(open().points['warden:stuck:worker']!, fleetOf({ id: 'lead' }))).toBeUndefined();
    const gone = parentLine(open().points['warden:stuck:worker']!, fleetOf({ id: 'worker', parent: 'ghost' }));
    expect(gone?.parents).toEqual([{ id: 'ghost', name: 'ghost', state: 'ended' }]);
  });
  test('ends at a person driving a ferret: it is the LAST one asked, and the owner comes after it', () => {
    const fleet = fleetOf({ id: 'worker', parent: 'me' }, { id: 'me', mode: 'interactive' });
    expect(parentLine(open().points['warden:stuck:worker']!, fleet)).toEqual({
      parents: [{ id: 'me', name: 'me', state: 'ready', person: true }],
      endsAtPerson: true,
    });
  });
  test('ends where the records loop', () => {
    const fleet = fleetOf({ id: 'worker', parent: 'a' }, { id: 'a', parent: 'b' }, { id: 'b', parent: 'a' });
    expect(parentLine(open().points['warden:stuck:worker']!, fleet)?.parents.map(parent => parent.id)).toEqual([
      'a',
      'b',
    ]);
    const long = fleetOf(
      { id: 'worker', parent: 'g0' },
      ...Array.from({ length: 20 }, (_, index) => ({ id: `g${String(index)}`, parent: `g${String(index + 1)}` })),
    );
    expect(parentLine(open().points['warden:stuck:worker']!, long)?.parents).toHaveLength(16);
  });
  test('knows what each parent is: ended, stopped, at its limit, waiting, in the same stop', () => {
    const inStop = new Set(['x']);
    const state = (spec: Spec) => parentStateOf(view(spec), inStop);
    expect(state({ id: 'p' })).toBe('ready');
    expect(state({ id: 'x' })).toBe('in-this-stop');
    expect(state({ id: 'p', status: 'stopped' })).toBe('stopped');
    expect(state({ id: 'p', status: 'kill_failed' })).toBe('stopped');
    expect(state({ id: 'p', status: 'completed' })).toBe('ended');
    expect(state({ id: 'p', status: 'login_ended' })).toBe('ended');
    expect(state({ id: 'p', revoked: true })).toBe('stopped');
    expect(state({ id: 'p', status: 'rate_limited' })).toBe('at-its-limit');
    expect(state({ id: 'p', status: 'awaiting_user' })).toBe('waiting-for-an-answer');
    expect(state({ id: 'p', status: 'awaiting_question' })).toBe('waiting-for-an-answer');
    expect(state({ id: 'p', status: 'waiting' })).toBe('waiting-for-an-answer');
    expect(state({ id: 'p', turnState: 'needs-input' })).toBe('waiting-for-an-answer');
    const declared = view({ id: 'p' });
    expect(parentStateOf({ ...declared, state: { ...declared.state, waiting: { since: iso(T0) } } }, inStop)).toBe(
      'waiting-for-an-answer',
    );
    expect(ferretNameOf(view({ id: 'p', teammate: 'Pat' }))).toBe('Pat');
    expect(ferretNameOf(view({ id: 'p' }))).toBe('p');
  });
  test('says whether one ferret is above another, and what the stop ferrets are now', () => {
    expect(isAncestorOf('boss', 'worker', LINE)).toBe(true);
    expect(isAncestorOf('worker', 'boss', LINE)).toBe(false);
    expect(isAncestorOf('x', 'worker', LINE)).toBe(false);
    const loop = fleetOf({ id: 'worker', parent: 'a' }, { id: 'a', parent: 'worker' });
    expect(isAncestorOf('x', 'worker', loop)).toBe(false);
    const deep = fleetOf(
      ...Array.from({ length: 20 }, (_, index) => ({ id: `g${String(index)}`, parent: `g${String(index + 1)}` })),
    );
    expect(isAncestorOf('g19', 'g0', deep)).toBe(false);
    expect(isAncestorOf('g10', 'g0', deep)).toBe(true);
    const point = open().points['warden:stuck:worker']!;
    expect(ferretsNow(point, LINE)).toBe('stopped');
    expect(ferretsNow(point, fleetOf({ id: 'worker' }))).toBe('running');
    expect(ferretsNow(point, fleetOf({ id: 'lead' }))).toBe('mixed');
    expect(ferretsNow(open({ ferrets: [] }).points['warden:stuck:worker']!, LINE)).toBe('mixed');
    expect(ferretsNow(point, fleetOf({ id: 'worker', status: 'login_ended' }))).toBe('stopped');
    // still starting: neither running nor stopped
    expect(ferretsNow(point, fleetOf({ id: 'worker', status: 'starting' }))).toBe('mixed');
  });
});

describe('the ladder', () => {
  const point = (memory: StopsMemory) => memory.points['warden:stuck:worker']!;

  test('waits a minute so the stops of one moment are one message, then asks the nearest ready parent', () => {
    const memory = open();
    expect(planLadder(memory, lookOf(LINE, T0 + 30_000)).questions).toEqual([]);
    const plan = planLadder(memory, lookOf(LINE, T0 + MIN));
    expect(plan.questions).toEqual([{ parent: expect.objectContaining({ id: 'lead' }), numbers: [1] }]);
  });
  test('asks a parent ONCE about every stop that is due, in number order', () => {
    let memory = open();
    memory = open({ key: 'b', ferrets: [{ id: 'worker', name: 'worker' }] }, memory);
    memory = open({ key: 'c' }, memory);
    const plan = planLadder(memory, lookOf(LINE, T0 + MIN));
    expect(plan.questions).toHaveLength(1);
    expect(plan.questions[0]?.numbers).toEqual([1, 2, 3]);
  });
  test('counts the step from the ASKING: the next parent is asked 10 minutes later, not before', () => {
    let memory = open();
    memory = markAsked(memory, { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] }, T0 + MIN);
    expect(planLadder(memory, lookOf(LINE, T0 + 10 * MIN)).questions).toEqual([]);
    const next = planLadder(memory, lookOf(LINE, T0 + 11 * MIN));
    expect(next.questions).toEqual([{ parent: expect.objectContaining({ id: 'boss' }), numbers: [1] }]);
  });
  test('passes over a parent that cannot read at once, also one that was asked but ended since', () => {
    const fleet = fleetOf(
      { id: 'worker', parent: 'lead', status: 'stopped' },
      { id: 'lead', parent: 'boss', status: 'stopped' },
      { id: 'boss', parent: 'top', status: 'rate_limited', teammate: 'Boss' },
      { id: 'top', teammate: 'Top' },
    );
    const plan = planLadder(open(), lookOf(fleet, T0 + MIN));
    expect(plan.questions).toEqual([{ parent: expect.objectContaining({ id: 'top' }), numbers: [1] }]);
    expect(point(plan.memory).passedOver).toEqual([
      { name: 'lead', state: 'stopped' },
      { name: 'Boss', state: 'at-its-limit' },
    ]);
    // asked, still inside its step, but it ended meanwhile: the next one is asked at once
    let memory = markAsked(open(), { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] }, T0 + MIN);
    const ended = fleetOf(
      { id: 'worker', parent: 'lead', status: 'stopped' },
      { id: 'lead', parent: 'boss', status: 'completed' },
      { id: 'boss' },
    );
    memory = planLadder(memory, lookOf(ended, T0 + 2 * MIN)).memory;
    expect(planLadder(memory, lookOf(ended, T0 + 2 * MIN)).questions).toEqual([
      { parent: expect.objectContaining({ id: 'boss' }), numbers: [1] },
    ]);
  });
  test('goes to the owner at once when nobody can be asked, or there is no parent, or a person drives it', () => {
    const none = fleetOf({ id: 'worker', status: 'stopped' });
    expect(point(planLadder(open(), lookOf(none, T0 + MIN)).memory)).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'no-parent' },
    });
    const dead = fleetOf(
      { id: 'worker', parent: 'lead', status: 'stopped' },
      { id: 'lead', status: 'stopped', teammate: 'Lead' },
    );
    expect(point(planLadder(open(), lookOf(dead, T0 + MIN)).memory).needsOwner).toEqual({
      by: 'nobody-can',
      passedOver: [{ name: 'Lead', state: 'stopped' }],
    });
  });
  test('asks a person-driven ferret last, and goes on at once when it cannot be written to', () => {
    const person = fleetOf({ id: 'worker', parent: 'me', status: 'stopped' }, { id: 'me', mode: 'interactive' });
    const plan = planLadder(open(), lookOf(person, T0 + MIN));
    expect(plan.questions).toEqual([{ parent: { id: 'me', name: 'me', state: 'ready', person: true }, numbers: [1] }]);
    expect(point(plan.memory).state).toBe('open');
    // its surface was held: passed over, so the owner's item does not wait a step
    const passed = markPassedOver(plan.memory, plan.questions[0]!);
    expect(markPassedOver(passed, plan.questions[0]!)).toEqual(passed);
    expect(markPassedOver(passed, { parent: plan.questions[0]!.parent, numbers: [7] })).toEqual(passed);
    const again = planLadder(passed, lookOf(person, T0 + MIN + 1));
    expect(again.questions).toEqual([]);
    expect(point(again.memory).needsOwner).toEqual({
      by: 'nobody-can',
      passedOver: [{ name: 'me', state: 'waiting-for-an-answer' }],
    });
  });
  test('goes to the owner when everybody asked ran out of their step, after at most three', () => {
    let memory = open();
    const names = ['lead', 'boss', 'top'];
    names.forEach((id, index) => {
      memory = markAsked(
        memory,
        { parent: { id, name: id, state: 'ready' }, numbers: [1] },
        T0 + (index * 10 + 1) * MIN,
      );
    });
    expect(point(planLadder(memory, lookOf(LINE, T0 + 30 * MIN - 1)).memory).state).toBe('open');
    const done = planLadder(memory, lookOf(LINE, T0 + 31 * MIN + 1));
    expect(point(done.memory)).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'nobody-acked', asked: names },
    });
  });
  test('goes to the owner at the hard end whatever the steps did: a parent in one long turn cannot make it longer', () => {
    const memory = markAsked(
      open(),
      { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] },
      T0 + 25 * MIN,
    );
    expect(point(planLadder(memory, lookOf(LINE, T0 + 29 * MIN)).memory).state).toBe('open');
    expect(point(planLadder(memory, lookOf(LINE, T0 + 30 * MIN)).memory)).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'nobody-acked', asked: ['Lead'] },
    });
    // even when the fleet cannot be read
    const unread = { nowMs: T0 + 31 * MIN, lineOf: () => undefined, ferretsNow: () => 'mixed' as const };
    expect(point(planLadder(open(), unread).memory).state).toBe('needs-owner');
  });
  test('goes to the owner after the third step even when the hard end is later than the stop was written (a stop dated ahead)', () => {
    let memory = open({ at: iso(T0 + 10 * MIN) });
    ['lead', 'boss', 'top'].forEach((id, index) => {
      memory = markAsked(
        memory,
        { parent: { id, name: id, state: 'ready' }, numbers: [1] },
        T0 + (index * 10 + 1) * MIN,
      );
    });
    expect(point(planLadder(memory, lookOf(LINE, T0 + 30 * MIN)).memory).state).toBe('open');
    expect(point(planLadder(memory, lookOf(LINE, T0 + 32 * MIN)).memory)).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'nobody-acked', asked: ['lead', 'boss', 'top'] },
    });
    // finished work is never sent up
    let told = open({ key: 'f', finished: true, at: iso(T0 + 10 * MIN) });
    ['lead', 'boss', 'top'].forEach((id, index) => {
      told = markAsked(told, { parent: { id, name: id, state: 'ready' }, numbers: [1] }, T0 + (index * 10 + 1) * MIN);
    });
    expect(planLadder(told, lookOf(LINE, T0 + 32 * MIN)).memory.points.f?.state).toBe('settled');
  });
  test('goes to the owner at once when the parent asked has ended and nobody else is left', () => {
    const lonely = fleetOf(
      { id: 'worker', parent: 'lead', status: 'stopped' },
      { id: 'lead', status: 'completed', teammate: 'Lead' },
    );
    const asked = markAsked(open(), { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] }, T0 + MIN);
    expect(point(planLadder(asked, lookOf(lonely, T0 + 2 * MIN)).memory)).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'nobody-acked', asked: ['Lead'] },
    });
  });
  test('a stop reported late goes to the owner at once, saying who could not be asked, or that nobody took it in time', () => {
    const late = (extra: Partial<StopInput> = {}) => open({ at: iso(T0 - 40 * MIN), ...extra });
    expect(point(planLadder(late(), lookOf(LINE, T0)).memory).needsOwner).toEqual({ by: 'nobody-acked', asked: [] });
    const ended = fleetOf(
      { id: 'worker', parent: 'lead', status: 'stopped' },
      { id: 'lead', status: 'stopped', teammate: 'Lead' },
    );
    expect(point(planLadder(late(), lookOf(ended, T0)).memory).needsOwner).toEqual({
      by: 'nobody-can',
      passedOver: [{ name: 'Lead', state: 'stopped' }],
    });
    const orphan = fleetOf({ id: 'worker', status: 'stopped' });
    expect(point(planLadder(late(), lookOf(orphan, T0)).memory).needsOwner).toEqual({ by: 'no-parent' });
    const unread = { nowMs: T0, lineOf: () => undefined, ferretsNow: () => 'mixed' as const };
    expect(point(planLadder(late(), unread).memory).needsOwner).toEqual({ by: 'no-parent' });
  });
  test('does nothing while the fleet cannot be read and nobody is late', () => {
    const unread = { nowMs: T0 + 2 * MIN, lineOf: () => undefined, ferretsNow: () => 'mixed' as const };
    const memory = open();
    expect(planLadder(memory, unread)).toEqual({ memory, questions: [] });
  });
  test('waits for the last asked parent when nobody is left, then goes to the owner', () => {
    const fleet = fleetOf({ id: 'worker', parent: 'lead', status: 'stopped' }, { id: 'lead', teammate: 'Lead' });
    const asked = markAsked(open(), { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] }, T0 + MIN);
    expect(planLadder(asked, lookOf(fleet, T0 + 5 * MIN)).questions).toEqual([]);
    expect(point(planLadder(asked, lookOf(fleet, T0 + 5 * MIN)).memory).state).toBe('open');
    expect(point(planLadder(asked, lookOf(fleet, T0 + 12 * MIN)).memory)).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'nobody-acked', asked: ['Lead'] },
    });
  });
  test('tells finished work once, never climbs, and ends it', () => {
    const finished = open({ key: 'f', finished: true });
    const plan = planLadder(finished, lookOf(LINE, T0 + MIN));
    expect(plan.questions).toHaveLength(1);
    const asked = markAsked(plan.memory, plan.questions[0]!, T0 + MIN);
    const after = planLadder(asked, lookOf(LINE, T0 + 90 * MIN));
    expect(after.memory.points.f).toMatchObject({ state: 'settled', settled: 'told once' });
    // nobody to tell: over, not climbing; and the hard end does not apply to it
    const nobody = planLadder(
      open({ key: 'f', finished: true }),
      lookOf(fleetOf({ id: 'worker', status: 'stopped' }), T0 + 90 * MIN),
    );
    expect(nobody.memory.points.f).toMatchObject({ state: 'settled', settled: 'nobody to tell' });
  });
  test('a stops file kept for hours: a ferret that runs again is settled at the first look and nobody is asked; one still ended is one line for the owner', () => {
    const stale = open();
    const running = fleetOf({ id: 'worker', parent: 'lead' }, { id: 'lead' });
    const late = T0 + 5 * 60 * MIN;
    const settled = planLadder(stale, lookOf(running, late));
    expect(point(settled.memory)).toMatchObject({ state: 'settled', settled: 'it runs again' });
    expect(settled.questions).toEqual([]);
    const still = planLadder(stale, lookOf(LINE, late));
    expect(point(still.memory).state).toBe('needs-owner');
    expect(still.questions).toEqual([]);
  });
  test('takes a stop over when its ferret is started again, but only once it was seen stopped', () => {
    const memory = open();
    const running = fleetOf({ id: 'worker', parent: 'lead' }, { id: 'lead' });
    // still running at the first look: the act may be under way
    expect(point(planLadder(memory, lookOf(running, T0 + 10_000)).memory).state).toBe('open');
    const seen = planLadder(memory, lookOf(LINE, T0 + 20_000)).memory;
    expect(point(seen).sawStopped).toBe(true);
    expect(point(planLadder(seen, lookOf(running, T0 + 30_000)).memory)).toMatchObject({
      state: 'settled',
      settled: 'it runs again',
    });
    // a pause or a close is not taken over by a ferret running
    const paused = open({ key: 'p', kind: 'paused' });
    expect(planLadder(paused, lookOf(running, T0 + 30_000)).memory.points.p?.state).toBe('open');
  });
  test('leaves a point that is not open alone', () => {
    const memory = ackStops(open(), { numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'owner' }, T0).memory;
    expect(planLadder(memory, lookOf(LINE, T0 + 99 * MIN))).toEqual({ memory, questions: [] });
  });
  test('words the question with names only, the points it is about', () => {
    const memory = open({ moreFerrets: 2, subject: 'the loop', canDo: ['restart it'] });
    const [item] = questionItems(memory, [1, 9]);
    expect(item).toMatchObject({
      id: 1,
      kind: 'stopped',
      by: 'warden',
      ferrets: ['worker'],
      moreFerrets: 2,
      subject: 'the loop',
    });
    expect(questionItems(memory, [9])).toEqual([]);
    const card = open({ ownerCard: 'loops.money', ownerOnly: true, finished: true });
    expect(questionItems(card, [1])[0]).toMatchObject({ aboutMoney: true, ownerOnly: true, finished: true });
  });
});

describe('a stop whose ferret goes on again', () => {
  const key = 'warden:stuck:worker';
  const running = fleetOf({ id: 'worker', parent: 'lead' }, { id: 'lead', parent: 'boss', teammate: 'Lead' });
  const atOwner = () => planLadder(open(), lookOf(LINE, T0 + 31 * MIN)).memory;
  test('closes at the owner too, when it was SEEN stopped and runs again', () => {
    const waiting = atOwner();
    expect(waiting.points[key]).toMatchObject({ state: 'needs-owner', sawStopped: true });
    const after = planLadder(waiting, lookOf(running, T0 + 32 * MIN));
    expect(after.memory.points[key]).toMatchObject({ state: 'settled', settled: 'it runs again' });
    expect(after.questions).toEqual([]);
  });
  test('closes at a lead: nobody is asked further', () => {
    const plan = planLadder(open(), lookOf(LINE, T0 + MIN));
    const asked = markAsked(plan.memory, plan.questions[0]!, T0 + MIN);
    const after = planLadder(asked, lookOf(running, T0 + 2 * MIN));
    expect(after.memory.points[key]).toMatchObject({ state: 'settled', settled: 'it runs again' });
    expect(after.questions).toEqual([]);
  });
  test('a ferret that only blinks (one look) closes nothing', () => {
    const blink = { ...lookOf(running, T0 + 32 * MIN), runningSteady: () => false };
    expect(planLadder(atOwner(), blink).memory.points[key]?.state).toBe('needs-owner');
    const plan = planLadder(open(), lookOf(LINE, T0 + MIN));
    const asked = markAsked(plan.memory, plan.questions[0]!, T0 + MIN);
    expect(
      planLadder(asked, { ...lookOf(running, T0 + 2 * MIN), runningSteady: () => false }).memory.points[key]?.state,
    ).toBe('open');
  });
  test('one never seen stopped waits a whole step before it closes at the owner: a polite stop takes seconds to land', () => {
    const alone = fleetOf({ id: 'worker' });
    const waiting = planLadder(open(), lookOf(alone, T0 + 10_000)).memory;
    expect(waiting.points[key]).toMatchObject({ state: 'needs-owner' });
    expect(waiting.points[key]?.sawStopped).toBeUndefined();
    const stillRunning = planLadder(waiting, lookOf(alone, T0 + 20_000)).memory;
    expect(stillRunning.points[key]?.state).toBe('needs-owner');
    // then the stop lands: it is seen stopped and stays at the owner
    const landed = planLadder(stillRunning, lookOf(fleetOf({ id: 'worker', status: 'stopped' }), T0 + 30_000)).memory;
    expect(landed.points[key]).toMatchObject({ state: 'needs-owner', sawStopped: true });
    // never seen: a whole step later no act can still be under way
    expect(planLadder(stillRunning, lookOf(alone, T0 + 11 * MIN)).memory.points[key]).toMatchObject({
      state: 'settled',
      settled: 'it runs again',
    });
  });
  test('one never seen stopped (the act may be under way) and one the owner answered stay as they are', () => {
    const unseen = planLadder(open(), lookOf(running, T0 + 10_000));
    expect(unseen.memory.points[key]?.state).toBe('open');
    const answered = ackStops(
      atOwner(),
      { numbers: [1], outcome: 'handled', words: 'kept it stopped' },
      { kind: 'owner' },
      T0 + 32 * MIN,
    ).memory;
    expect(planLadder(answered, lookOf(running, T0 + 33 * MIN)).memory.points[key]).toMatchObject({
      state: 'acked',
      words: 'kept it stopped',
    });
  });
  test('a ferret that stands still on a usage limit is seen stopped, and its limit ending is its going on', () => {
    const limited = fleetOf({ id: 'worker', parent: 'lead', status: 'rate_limited' }, { id: 'lead', teammate: 'Lead' });
    expect(ferretsNow(planLadder(open(), lookOf(limited, T0 + MIN)).memory.points[key]!, limited)).toBe('stopped');
    const seen = planLadder(open(), lookOf(limited, T0 + 20_000)).memory;
    expect(seen.points[key]?.sawStopped).toBe(true);
    expect(planLadder(seen, lookOf(running, T0 + 40_000)).memory.points[key]).toMatchObject({
      state: 'settled',
      settled: 'it runs again',
    });
  });
});

describe('the answer', () => {
  const asked = (): StopsMemory =>
    markAsked(open(), { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] }, T0 + MIN);
  const ferret = (id: string, above: readonly string[] = []) =>
    ({
      kind: 'ferret',
      id,
      name: id,
      isAbove: (askedFerret: string) => askedFerret === 'lead' && above.includes(id),
    }) as const;
  const ack = { numbers: [1], outcome: 'handled', words: 'I started it again' } as const;

  test('is taken from the ferret asked, with its words, and nobody has to be told', () => {
    const done = ackStops(asked(), ack, ferret('lead'), T0 + 2 * MIN);
    expect(done.taken).toEqual([1]);
    expect(done.memory.points['warden:stuck:worker']).toMatchObject({
      state: 'acked',
      by: 'lead',
      byName: 'lead',
      outcome: 'handled',
      words: 'I started it again',
    });
  });
  test('is taken from one above the ferret asked, and from the owner, and refused from anybody else', () => {
    expect(ackStops(asked(), ack, ferret('boss', ['boss']), T0).taken).toEqual([1]);
    expect(ackStops(asked(), ack, { kind: 'owner' }, T0).taken).toEqual([1]);
    const stranger = ackStops(asked(), ack, ferret('stranger'), T0);
    expect(stranger.taken).toEqual([]);
    expect(stranger.refused).toEqual([{ id: 1, why: 'it was not asked of you' }]);
  });
  test('a late "needs the owner" of one not asked gets its own entry; the step of the one still asked stays and he can take it', () => {
    const memory = markAsked(
      open({ lead: 'boss' }),
      { parent: { id: 'lead', name: 'Lead', state: 'ready' }, numbers: [1] },
      T0 + MIN,
    );
    const late = ackStops(
      memory,
      { numbers: [1], outcome: 'needs-owner', words: 'cannot decide' },
      ferret('boss'),
      T0 + 2 * MIN,
    );
    const asked = late.memory.points['warden:stuck:worker']!.asked;
    expect(asked.map(each => each.name)).toEqual(['boss', 'Lead']);
    expect(asked[0]?.passedUp).toMatchObject({ words: 'cannot decide' });
    expect(asked[1]?.passedUp).toBeUndefined();
    expect(String(asked[1]?.at)).toBe(iso(T0 + MIN));
    const taken = ackStops(late.memory, ack, ferret('lead'), T0 + 3 * MIN);
    expect(taken.memory.points['warden:stuck:worker']).toMatchObject({ state: 'acked', by: 'lead' });
  });
  test('is taken from the lead a plugin named, even before anybody was asked', () => {
    const memory = open({ lead: 'boss' });
    expect(ackStops(memory, ack, ferret('boss'), T0).taken).toEqual([1]);
    expect(ackStops(memory, ack, ferret('top', ['top']), T0).taken).toEqual([]);
  });
  test('refuses an unknown stop, one already taken, one that is over, and finished work', () => {
    expect(ackStops(asked(), { ...ack, numbers: [7] }, { kind: 'owner' }, T0).refused).toEqual([
      { id: 7, why: 'there is no such stop' },
    ]);
    const taken = ackStops(asked(), ack, ferret('lead'), T0).memory;
    expect(ackStops(taken, ack, { kind: 'owner' }, T0).refused).toEqual([
      { id: 1, why: 'it is taken over already by lead' },
    ]);
    const owner = ackStops(asked(), ack, { kind: 'owner' }, T0).memory;
    expect(ackStops(owner, ack, { kind: 'owner' }, T0).refused[0]?.why).toBe('it is taken over already by you');
    const over = settleStop(asked(), 'warden:stuck:worker', 'over', T0);
    expect(ackStops(over, ack, { kind: 'owner' }, T0).refused).toEqual([{ id: 1, why: 'it is over already' }]);
    const finished = open({ finished: true });
    expect(ackStops(finished, ack, { kind: 'owner' }, T0).refused[0]?.why).toContain('finished work');
  });
  test('says the owner is needed when the ferret asked says so, with how much it asks for, and a late ack of a parent still counts', () => {
    const needs = ackStops(
      asked(),
      { numbers: [1], outcome: 'needs-owner', words: 'only you can raise it', amountUsd: 25 },
      ferret('lead'),
      T0 + 2 * MIN,
    );
    // a ferret never reaches the owner itself: it passes the stop UP, its step is over, the next above is asked at once
    expect(needs.taken).toEqual([1]);
    expect(needs.memory.points['warden:stuck:worker']).toMatchObject({
      state: 'open',
      asked: [{ ferret: 'lead', passedUp: { words: 'only you can raise it', amountUsd: 25 } }],
    });
    const up = planLadder(needs.memory, lookOf(LINE, T0 + 2 * MIN + 1));
    expect(up.questions.map(question => question.parent.id)).toEqual(['boss']);
    // nobody above: the program raises the item, with the words of the one that passed it up
    const alone = fleetOf({ id: 'worker', parent: 'lead', status: 'stopped' }, { id: 'lead', teammate: 'Lead' });
    const owner = planLadder(needs.memory, lookOf(alone, T0 + 2 * MIN + 1)).memory;
    expect(owner.points['warden:stuck:worker']).toMatchObject({
      state: 'needs-owner',
      needsOwner: { by: 'asked', ferret: 'lead', name: 'Lead', words: 'only you can raise it', amountUsd: 25 },
    });
    // at the hard end, and after the last step, the same words are the reason
    const hard = planLadder(needs.memory, lookOf(LINE, T0 + 31 * MIN)).memory;
    expect(hard.points['warden:stuck:worker']?.needsOwner).toMatchObject({
      by: 'asked',
      words: 'only you can raise it',
    });
    let three = needs.memory;
    for (const id of ['boss', 'top'])
      three = markAsked(three, { parent: { id, name: id, state: 'ready' }, numbers: [1] }, T0 + 3 * MIN);
    expect(
      planLadder(three, lookOf(LINE, T0 + 14 * MIN)).memory.points['warden:stuck:worker']?.needsOwner,
    ).toMatchObject({
      by: 'asked',
      words: 'only you can raise it',
    });
    // one that was not asked (the named lead) passes it up too: the last asked, or itself when none was
    const plain = ackStops(
      asked(),
      { numbers: [1], outcome: 'needs-owner', words: 'look' },
      ferret('boss', ['boss']),
      T0,
    ).memory;
    expect(plain.points['warden:stuck:worker']?.asked).toMatchObject([{ ferret: 'lead', passedUp: { words: 'look' } }]);
    const none = ackStops(
      open({ lead: 'lead' } as never),
      { numbers: [1], outcome: 'needs-owner', words: 'look' },
      ferret('lead'),
      T0,
    ).memory;
    expect(none.points['warden:stuck:worker']?.asked).toMatchObject([{ ferret: 'lead', passedUp: { words: 'look' } }]);
    // nobody acked in time: it waits for the owner; then the parent asked before answers late: the item closes
    const late = planLadder(asked(), lookOf(LINE, T0 + 31 * MIN)).memory;
    expect(late.points['warden:stuck:worker']?.state).toBe('needs-owner');
    expect(ackStops(late, ack, ferret('lead'), T0 + 32 * MIN).memory.points['warden:stuck:worker']?.state).toBe(
      'acked',
    );
    // the owner answering what waits for them closes it too
    const byOwner = ackStops(owner, { ...ack, words: 'raised it' }, { kind: 'owner' }, T0 + 40 * MIN);
    expect(byOwner.memory.points['warden:stuck:worker']).toMatchObject({ state: 'acked', by: 'owner' });
    // the owner asking for the owner is a plain take-over
    const ownerSays = ackStops(asked(), { numbers: [1], outcome: 'needs-owner', words: 'mine' }, { kind: 'owner' }, T0);
    expect(ownerSays.memory.points['warden:stuck:worker']).toMatchObject({ state: 'acked', outcome: 'handled' });
  });
});

// ── the service ───────────────────────────────────────────────────────────────────────────────────────────────────

interface Rig {
  readonly service: StopLadderService;
  readonly asked: { parent: string; message: string; sendId: string }[];
  readonly acked: unknown[];
  readonly needs: { key: string; ownerCard?: string; amountUsd?: number; words: string }[];
  readonly listed: { number: number; line: string }[][];
  readonly plain: { key: string; line: string }[];
  readonly journal: string[];
  /** The chain lines (`tellLeads`) sent: the ONE hearer, and whether it is a ferret a person drives (no passive road for it). */
  readonly told: { lead: string; message: string; sendId: string; person: boolean }[];
  readonly store: { memory: unknown; writes: number };
  clock: { now: number };
  fleet: ReadonlyMap<string, WardenSessionView> | 'broken';
  fail: {
    ask?: boolean;
    /** The passive chain line is refused. */
    tell?: boolean;
    /** The machine has no internet: nobody's fault, the time of a failed send does not count. */
    offline?: boolean;
    /** The mailbox kept the question (accepted / queued) but has not delivered it. */
    keep?: boolean;
    mask?: boolean;
    strict?: boolean;
    item?: 'closed' | 'unread';
    write?: boolean;
    emit?: boolean;
    list?: boolean;
    card?: 'open' | 'closed' | 'unread';
    wardenOff?: boolean;
    plain?: boolean;
  };
}

function rig(fleet: ReadonlyMap<string, WardenSessionView> = LINE, stored?: StopLadderPorts['memory']): Rig {
  const asked: Rig['asked'] = [];
  const acked: unknown[] = [];
  const needs: Rig['needs'] = [];
  const listed: Rig['listed'] = [];
  const plain: Rig['plain'] = [];
  const journal: string[] = [];
  const told: Rig['told'] = [];
  const store = { memory: undefined as unknown, writes: 0 };
  const state: Pick<Rig, 'clock' | 'fleet' | 'fail'> = { clock: { now: T0 }, fleet, fail: {} };
  const ports: StopLadderPorts = {
    fleet: async () => {
      if (state.fleet === 'broken') throw new Error('unreadable');
      return [...state.fleet.values()];
    },
    ask: async (parent, message, sendId) => {
      if (state.fail.ask === true) throw new Error('not delivered');
      if (state.fail.keep === true) {
        asked.push({ parent, message, sendId });
        throw new StopQuestionKept('kept');
      }
      asked.push({ parent, message, sendId });
    },
    mask: async text => {
      if (state.fail.mask === true) throw new Error('masking failed');
      return text.replaceAll('sk-secret', '***');
    },
    wardenOn: async () => state.fail.wardenOff !== true,
    offline: () => state.fail.offline === true,
    tell: async (lead, message, sendId, person) => {
      if (state.fail.tell === true) throw new Error('lead surface held');
      told.push({ lead, message, sendId, person });
    },
    ownerList: async stops => {
      if (state.fail.list === true) throw new Error('agenda down');
      listed.push(stops.map(each => ({ number: each.number, line: each.line })));
    },
    ownerItem: async () => {
      if (state.fail.item === 'unread') throw new Error('unreadable');
      return { raised: true, open: state.fail.item !== 'closed' };
    },
    cardOpen: async () => {
      if (state.fail.card === 'unread') throw new Error('unreadable');
      return state.fail.card === 'open';
    },
    plainItem: async (key, stop) => {
      if (state.fail.plain === true) throw new Error('refused');
      plain.push({ key, line: stop.line });
    },
    emit: {
      acked: async payload => {
        if (state.fail.emit === true) throw new Error('no bus');
        acked.push(payload);
      },
      needsOwner: async payload => {
        if (state.fail.emit === true) throw new Error('no bus');
        needs.push(payload);
      },
    },
    memory: stored ?? {
      read: async () => store.memory,
      write: async memory => {
        if (state.fail.write === true) throw new Error('disk full');
        if (state.fail.strict === true && !StopsFileSchema.safeParse(memory).success)
          throw new Error('refused by the store');
        store.writes += 1;
        store.memory = memory;
      },
    },
    journal: { record: type => journal.push(type) },
    nowMs: () => state.clock.now,
  };
  return Object.assign(state, {
    service: new StopLadderService(ports),
    asked,
    acked,
    needs,
    listed,
    plain,
    journal,
    told,
    store,
  }) as Rig;
}

describe('a line of many parents', () => {
  const chain = (count: number, name: (index: number) => string) =>
    fleetOf(
      { id: 'worker', parent: 'p0', status: 'stopped' },
      { id: 'other', parent: 'lead' },
      { id: 'lead', teammate: 'Lead' },
      ...Array.from({ length: count }, (_, index) => ({
        id: `p${String(index)}`,
        ...(index + 1 < count ? { parent: `p${String(index + 1)}` } : {}),
        status: 'stopped' as const,
        teammate: name(index),
      })),
    );
  test('keeps the first ten and every point writable, whatever the line: one stop does not hold another', () => {
    const second = open(
      { key: 'second', ferrets: [{ id: 'other', name: 'other' }], sentence: 'other was stuck.' },
      open(),
    );
    const plan = planLadder(
      second,
      lookOf(
        chain(12, index => `Parent ${String(index)}`),
        T0 + MIN,
      ),
    );
    expect(StopsFileSchema.safeParse(plan.memory).success).toBe(true);
    const long = plan.memory.points['warden:stuck:worker']!;
    expect(long).toMatchObject({ state: 'needs-owner' });
    expect(long.needsOwner).toMatchObject({ by: 'nobody-can' });
    expect(plan.questions.map(question => question.parent.id)).toEqual(['lead']);
  });
  test('holds one entry per parent, with its newest state, not one per state', () => {
    const plan = planLadder(
      open(),
      lookOf(
        chain(12, () => 'Lead the same'),
        T0 + MIN,
      ),
    );
    expect(point(plan.memory).needsOwner).toEqual({
      by: 'nobody-can',
      passedOver: [{ name: 'Lead the same', state: 'stopped' }],
    });
  });
  test('cuts a long name so no write is refused', () => {
    expect(ferretNameOf(fleetOf({ id: 'a', teammate: 'x'.repeat(200) }).get('a')!)).toHaveLength(80);
  });
  const point = (memory: StopsMemory) => memory.points['warden:stuck:worker']!;
});

describe('the service', () => {
  test('writes the point before the act, masked, and answers the same number twice', async () => {
    const r = rig();
    expect(
      await r.service.report(
        stopOf({ sentence: 'the key sk-secret leaked', canDo: ['rotate sk-secret'], subject: 'sk-secret job' }),
      ),
    ).toEqual({
      id: 1,
    });
    expect(await r.service.report(stopOf())).toEqual({ id: 1 });
    const [read] = await r.service.read(['warden:stuck:worker']);
    expect(read?.state).toBe('open');
    const stored = parseStopsMemory(r.store.memory).points['warden:stuck:worker']!;
    expect(stored.stop.sentence).toBe('the key *** leaked');
    expect(stored.stop.canDo).toEqual(['rotate ***']);
    expect(stored.stop.subject).toBe('*** job');
    const withTask = stopOf({ key: 'other', ferrets: [{ id: 'worker', name: 'worker', task: 'task sk-secret' }] });
    await r.service.report(withTask);
    expect(parseStopsMemory(r.store.memory).points.other?.stop.ferrets[0]?.task).toBe('task ***');
  });
  test('refuses to open a point while the Warden is off, or the store cannot be written, or masking fails', async () => {
    const off = rig();
    off.fail.wardenOff = true;
    await expect(off.service.report(stopOf())).rejects.toThrow('the Warden is off');
    const broken = rig();
    broken.fail.write = true;
    await expect(broken.service.report(stopOf())).rejects.toThrow('disk full');
    const unmasked = rig();
    unmasked.fail.mask = true;
    await expect(unmasked.service.report(stopOf())).rejects.toThrow('masking failed');
    expect(unmasked.store.memory).toBeUndefined();
  });
  test('settles by key and lists newest first', async () => {
    const r = rig();
    await r.service.report(stopOf());
    await r.service.report(stopOf({ key: 'two' }));
    await r.service.settle('two', 'all runs settled');
    await r.service.settle('none', 'nothing');
    await r.service.settle('two', 'again');
    const list = await r.service.list();
    expect(list.map(each => [each.id, each.state])).toEqual([
      [2, 'settled'],
      [1, 'open'],
    ]);
    expect(list[1]?.sentence).toBe('worker was stuck for an hour.');
  });

  test('asks the nearest ready parent in ONE masked message after a minute, with its own send id, and records the asking', async () => {
    const r = rig();
    await r.service.report(stopOf({ sentence: 'sk-secret stopped it' }));
    await r.service.report(stopOf({ key: 'b' }));
    await r.service.tick();
    expect(r.asked).toEqual([]);
    r.clock.now = T0 + MIN;
    await r.service.tick();
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]?.parent).toBe('lead');
    expect(r.asked[0]?.message).toContain('Lead: 2 stops need your answer.');
    expect(r.asked[0]?.message).toContain('*** stopped it');
    expect(r.asked[0]?.message).toContain('fy warden ack 1 2 "<what happens now>"');
    expect(r.asked[0]?.sendId).toMatch(/^warden-stop-[0-9a-f]{64}$/u);
    const points = parseStopsMemory(r.store.memory).points;
    expect(points['warden:stuck:worker']?.asked.map(each => each.name)).toEqual(['Lead']);
    // a second look inside the step asks nobody again
    r.clock.now = T0 + 5 * MIN;
    await r.service.tick();
    expect(r.asked).toHaveLength(1);
    // ten minutes after the asking: the next parent, a different send id
    r.clock.now = T0 + 12 * MIN;
    await r.service.tick();
    expect(r.asked.map(each => each.parent)).toEqual(['lead', 'boss']);
    expect(r.asked[1]?.sendId).not.toBe(r.asked[0]?.sendId);
  });
  test('does not mark a parent asked when the question was not delivered, and tries again at the next look', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.ask = true;
    await r.service.tick();
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.asked).toEqual([]);
    expect(r.journal).toContain('fleet.warden_stop_question_unsent');
    r.fail.ask = false;
    await r.service.tick();
    expect(r.asked).toHaveLength(1);
  });
  test('a parent who cannot be asked is passed over after one step, and the next one is asked', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.ask = true;
    await r.service.tick();
    r.clock.now = T0 + 6 * MIN;
    await r.service.tick();
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.passedOver ?? []).toEqual([]);
    r.clock.now = T0 + 12 * MIN;
    await r.service.tick();
    r.fail.ask = false;
    r.clock.now = T0 + 13 * MIN;
    await r.service.tick();
    expect(r.asked.map(each => each.parent)).toEqual(['boss']);
    const asked = parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.asked ?? [];
    expect(asked.map(each => each.name)).toEqual(['Lead', 'Boss']);
    // his late answer still counts: the one passed over is in the stop as asked
    const late = await r.service.ack(
      { numbers: [1], outcome: 'handled', words: 'on it' },
      { kind: 'ferret', id: 'lead' },
    );
    expect(late.taken).toEqual([1]);
  });
  test('finished work keeps trying: twelve minutes of failures write nothing into the stop, and it is told when the parent can be asked', async () => {
    const r = rig();
    await r.service.report(stopOf({ finished: true }));
    r.fail.ask = true;
    for (const minute of [1, 5, 12, 13]) {
      r.clock.now = T0 + minute * MIN;
      await r.service.tick();
    }
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.asked).toEqual([]);
    r.fail.ask = false;
    r.clock.now = T0 + 14 * MIN;
    await r.service.tick();
    expect(r.asked.map(each => each.parent)).toEqual(['lead']);
  });
  const passedOverNames = (r: Rig, key = 'warden:stuck:worker') =>
    (parseStopsMemory(r.store.memory).points[key]?.asked ?? []).map(each => each.name);
  test('a lead that could not be reached for some minutes and then no internet: the ten minutes start anew, a later short gap does not pass him over at once', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.fail.ask = true;
    for (const minute of [1, 5]) {
      r.clock.now = T0 + minute * MIN;
      await r.service.tick();
    }
    // no internet for a look: nobody's fault, what was counted is forgotten
    r.fail.offline = true;
    r.clock.now = T0 + 6 * MIN;
    await r.service.tick();
    r.fail.offline = false;
    for (const minute of [7, 11.5]) {
      r.clock.now = T0 + minute * MIN;
      await r.service.tick();
    }
    // eleven minutes after the first failure, but only four after the new start of the count: not passed over
    expect(passedOverNames(r)).toEqual([]);
    r.clock.now = T0 + 17.5 * MIN;
    await r.service.tick();
    expect(passedOverNames(r)).toEqual(['Lead']);
  });
  test('a lead reached again starts a new count for the next stop: a later short gap does not pass him over at once', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.fail.ask = true;
    r.clock.now = T0 + MIN;
    await r.service.tick();
    r.fail.ask = false;
    r.clock.now = T0 + 2 * MIN;
    await r.service.tick();
    expect(r.asked.map(each => each.parent)).toEqual(['lead']);
    // a new stop of the same lead, and his surface fails again, later
    await r.service.report(stopOf({ key: 'other', at: iso(T0 + 6 * MIN) }));
    r.fail.ask = true;
    for (const minute of [7, 11.5]) {
      r.clock.now = T0 + minute * MIN;
      await r.service.tick();
    }
    expect(passedOverNames(r, 'other')).toEqual([]);
    r.clock.now = T0 + 17.5 * MIN;
    await r.service.tick();
    expect(passedOverNames(r, 'other')).toEqual(['Lead']);
  });
  test('a new stop after a give-up asks the same lead again', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.fail.ask = true;
    for (const minute of [1, 12]) {
      r.clock.now = T0 + minute * MIN;
      await r.service.tick();
    }
    r.fail.ask = false;
    await r.service.report(stopOf({ key: 'other', at: iso(T0 + 12 * MIN) }));
    r.clock.now = T0 + 14 * MIN;
    await r.service.tick();
    // the first stop goes up to boss; the new one is asked of the lead again (not given up for)
    expect(r.asked.map(each => each.parent).sort()).toEqual(['boss', 'lead']);
  });
  test('a failed send is forgotten when its point closed another way: two single failures two days apart give nobody up', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.ask = true;
    await r.service.tick();
    await r.service.ack({ numbers: [1], outcome: 'handled', words: 'done' }, { kind: 'owner' });
    r.clock.now = T0 + 2 * MIN;
    await r.service.tick();
    const later = T0 + 2 * 24 * 60 * MIN;
    r.clock.now = later;
    await r.service.report(stopOf({ key: 'later', at: iso(later) }));
    r.clock.now = later + 61_000;
    await r.service.tick();
    r.fail.ask = false;
    r.clock.now = later + 122_000;
    await r.service.tick();
    expect(r.asked.map(each => each.parent)).toEqual(['lead']);
  });
  test('masks a secret with a hidden character inside: the schema drops it, so the second mask finds the whole', async () => {
    const r = rig();
    await r.service.report(stopOf({ sentence: 'the key sk-sec\u200Bret leaked' }));
    const stored = JSON.stringify(parseStopsMemory(r.store.memory));
    expect(stored).not.toContain('sk-secret');
    expect(stored).toContain('***');
  });
  test('an old closed point of the same ferret silences nothing: the old message reaches the lead for a new hang', async () => {
    const r = rig();
    await r.service.report(stopOf({ key: 'warden:stuck:worker:old' }));
    await r.service.ack({ numbers: [1], outcome: 'handled', words: 'started it again' }, { kind: 'owner' });
    expect(await r.service.hasLivePoint('warden:stuck:worker:')).toBe(false);
    await r.service.report(stopOf({ key: 'warden:stuck:worker:new' }));
    expect(await r.service.hasLivePoint('warden:stuck:worker:')).toBe(true);
  });
  test('does nothing while the Warden is off, and survives an unreadable fleet and an unreadable store', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.wardenOff = true;
    await r.service.tick();
    expect(r.asked).toEqual([]);
    r.fail.wardenOff = false;
    r.fleet = 'broken';
    await r.service.tick();
    expect(r.asked).toEqual([]);
    r.clock.now = T0 + 31 * MIN;
    await r.service.tick();
    // the hard end does not need the fleet
    expect((await r.service.read(['warden:stuck:worker']))[0]?.state).toBe('needs-owner');
    const broken = rig();
    await broken.service.report(stopOf());
    broken.fail.write = true;
    broken.clock.now = T0 + 31 * MIN;
    await broken.service.tick();
    expect(broken.journal).toContain('fleet.warden_stops_unavailable');
  });
  test('says nothing when there is nothing open', async () => {
    const r = rig();
    await r.service.tick();
    expect(r.store.writes).toBe(0);
    expect(r.listed).toEqual([]);
  });

  test('takes the answer of the ferret asked, publishes it once, and the owner hears nothing', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    await r.service.tick();
    const done = await r.service.ack(
      { numbers: [1], outcome: 'handled', words: 'started it again' },
      { kind: 'ferret', id: 'lead' },
    );
    expect(done).toEqual({ taken: [1], refused: [] });
    await r.service.tick();
    await r.service.tick();
    expect(r.acked).toEqual([
      { key: 'warden:stuck:worker', by: 'lead', words: 'started it again', at: iso(T0 + MIN), outcome: 'handled' },
    ]);
    expect(r.listed.at(-1)).toEqual([]);
    expect((await r.service.read(['warden:stuck:worker']))[0]).toMatchObject({ state: 'acked', byName: 'Lead' });
  });
  test('masks a secret BEFORE the schema cuts it: across letter 400 and over several lines, in the stop and in the settle words', async () => {
    const r = rig();
    const secret = 'sk-secret';
    const long = `${'a'.repeat(395)}${secret}`;
    await r.service.report(stopOf({ sentence: long, canDo: [`line one\n${secret}\nline three`] }));
    await r.service.settle('warden:stuck:worker', `done with ${secret}`);
    const stored = JSON.stringify(parseStopsMemory(r.store.memory));
    expect(stored).not.toContain('sk-');
    expect(stored).not.toContain('secret');
    expect(stored).toContain('***');
  });
  test('masks the words of an answer, and keeps none that cannot be checked', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    await r.service.tick();
    await r.service.ack(
      { numbers: [1], outcome: 'handled', words: 'used sk-secret to start it' },
      { kind: 'ferret', id: 'lead' },
    );
    await r.service.tick();
    expect(r.acked[0]).toMatchObject({ words: 'used *** to start it' });
    // what the stops file holds (the point, read back whole) has no secret in any field
    expect(JSON.stringify(await r.service.read(['warden:stuck:worker']))).not.toContain('sk-secret');
    const other = rig();
    await other.service.report(stopOf());
    other.clock.now = T0 + MIN;
    await other.service.tick();
    other.fail.mask = true;
    await other.service.ack({ numbers: [1], outcome: 'handled', words: 'sk-secret' }, { kind: 'ferret', id: 'lead' });
    other.fail.mask = false;
    await other.service.tick();
    expect(JSON.stringify(other.acked)).not.toContain('sk-secret');
    expect(JSON.stringify(other.acked)).toContain('words withheld');
  });
  test('answers one above the asked ferret, by the fleet; an unreadable fleet answers only the owner and the asked', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    await r.service.tick();
    expect(
      (await r.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'ferret', id: 'stranger' }))
        .refused,
    ).toHaveLength(1);
    r.fleet = 'broken';
    expect(
      (await r.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'ferret', id: 'boss' })).taken,
    ).toEqual([]);
    expect(
      (await r.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'ferret', id: 'lead' })).taken,
    ).toEqual([1]);
    const r2 = rig();
    await r2.service.report(stopOf());
    r2.clock.now = T0 + MIN;
    await r2.service.tick();
    expect(
      (await r2.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'ferret', id: 'boss' })).taken,
    ).toEqual([1]);
    expect(
      (await r2.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'owner' })).refused[0]?.why,
    ).toContain('already');
  });
  test('names the asker by its callsign, or its id when the fleet cannot say', async () => {
    const r = rig();
    await r.service.report(stopOf({ lead: 'ghost' }));
    const done = await r.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'ferret', id: 'ghost' });
    expect(done.taken).toEqual([1]);
    expect((await r.service.read(['warden:stuck:worker']))[0]?.byName).toBe('ghost');
  });

  test('puts ONE item on the owner with a line per stop nobody took, then closes it when they are taken', async () => {
    const fleet = fleetOf({ id: 'worker', status: 'stopped' });
    const r = rig(fleet);
    await r.service.report(stopOf());
    await r.service.report(
      stopOf({ key: 'two', ferrets: [], subject: 'the nightly loop', kind: 'paused', by: 'loops' }),
    );
    r.clock.now = T0 + MIN;
    await r.service.tick();
    expect(r.asked).toEqual([]);
    expect(r.listed.at(-1)).toHaveLength(2);
    expect(r.listed.at(-1)?.[0]?.line).toContain('worker was stuck for an hour.');
    expect(r.listed.at(-1)?.[1]?.line).toContain('the nightly loop was paused by Loops');
    expect(r.listed.at(-1)?.[1]?.line).toContain('it has no parent to ask');
    expect(r.needs.map(each => each.key)).toEqual(['warden:stuck:worker', 'two']);
    expect(r.needs[0]?.words).toBe('it has no parent to ask');
    await r.service.ack({ numbers: [1, 2], outcome: 'handled', words: 'taken' }, { kind: 'owner' });
    await r.service.tick();
    expect(r.listed.at(-1)).toEqual([]);
    // the events are sent once
    await r.service.tick();
    expect(r.needs).toHaveLength(2);
    expect(r.acked).toHaveLength(2);
  });
  test('sends the amount a ferret asked for with the event, and the plugin card key', async () => {
    const r = rig(fleetOf({ id: 'worker', parent: 'lead', status: 'stopped' }, { id: 'lead', teammate: 'Lead' }));
    await r.service.report(stopOf({ ownerCard: 'loops.money', ownerOnly: true }));
    r.clock.now = T0 + MIN;
    await r.service.tick();
    await r.service.ack(
      { numbers: [1], outcome: 'needs-owner', words: 'more money please', amountUsd: 25 },
      { kind: 'ferret', id: 'lead' },
    );
    await r.service.tick();
    expect(r.needs).toEqual([
      expect.objectContaining({
        key: 'warden:stuck:worker',
        amountUsd: 25,
        ownerCard: 'loops.money',
        words: 'more money please',
      }),
    ]);
    expect(r.listed.at(-1)).toEqual([]);
  });
  test('a person-driven ferret that cannot be written to is passed over at once: the owner waits no step for it', async () => {
    const r = rig(fleetOf({ id: 'worker', parent: 'me', status: 'stopped' }, { id: 'me', mode: 'interactive' }));
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.ask = true;
    await r.service.tick();
    expect(r.journal).toContain('fleet.warden_stop_question_unsent');
    expect(r.listed.at(-1) ?? []).toEqual([]);
    await r.service.tick();
    expect(r.listed.at(-1)).toHaveLength(1);
    // an ordinary parent whose question failed is asked again at the next look, never passed over
    const ordinary = rig();
    await ordinary.service.report(stopOf());
    ordinary.clock.now = T0 + MIN;
    ordinary.fail.ask = true;
    await ordinary.service.tick();
    ordinary.fail.ask = false;
    await ordinary.service.tick();
    expect(ordinary.asked.map(each => each.parent)).toEqual(['lead']);
  });
  test('a ferret a person drives, whose question the mailbox only KEPT (accepted, then delivered on the repeat), is asked once, gets its ten minutes, and its answer is taken', async () => {
    const r = rig(fleetOf({ id: 'worker', parent: 'me', status: 'stopped' }, { id: 'me', mode: 'interactive' }));
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.keep = true;
    await r.service.tick();
    r.fail.keep = false;
    r.clock.now = T0 + 2 * MIN;
    await r.service.tick();
    await r.service.tick();
    expect(r.asked.map(each => each.parent)).toEqual(['me']);
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.asked.map(each => each.name)).toEqual([
      'me',
    ]);
    expect(r.listed.at(-1) ?? []).toEqual([]);
    const done = await r.service.ack(
      { numbers: [1], outcome: 'handled', words: 'on it' },
      { kind: 'ferret', id: 'me' },
    );
    expect(done.taken).toEqual([1]);
    // an ordinary parent whose question was only kept is asked again at the next look under the same send id, never passed over
    const ordinary = rig();
    await ordinary.service.report(stopOf());
    ordinary.clock.now = T0 + MIN;
    ordinary.fail.keep = true;
    await ordinary.service.tick();
    ordinary.fail.keep = false;
    await ordinary.service.tick();
    expect(ordinary.asked.map(each => each.parent)).toEqual(['lead', 'lead']);
    expect(ordinary.asked[0]?.sendId).toBe(ordinary.asked[1]?.sendId);
  });
  test('the owner item loses the line of a stop whose ferret runs again for two looks, and keeps it through a blink', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    await r.service.tick();
    r.clock.now = T0 + 31 * MIN;
    await r.service.tick();
    expect(r.listed.at(-1)).toHaveLength(1);
    const going = fleetOf({ id: 'worker', parent: 'lead' }, { id: 'lead', parent: 'boss', teammate: 'Lead' });
    const down = r.fleet;
    r.fleet = going;
    r.clock.now = T0 + 32 * MIN;
    await r.service.tick();
    r.fleet = down;
    r.clock.now = T0 + 33 * MIN;
    await r.service.tick();
    expect(r.listed.at(-1)).toHaveLength(1);
    r.fleet = going;
    for (const minute of [34, 35]) {
      r.clock.now = T0 + minute * MIN;
      await r.service.tick();
    }
    expect(r.listed.at(-1)).toEqual([]);
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']).toMatchObject({
      state: 'settled',
      settled: 'it runs again',
    });
  });
  test('Mark as done on the owner item answers its stops as the owner: they are not asked again and do not come back', async () => {
    const r = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    await r.service.tick();
    expect(r.listed.at(-1)).toHaveLength(1);
    // the item cannot be read: nothing is decided
    r.fail.item = 'unread';
    await r.service.tick();
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.state).toBe('needs-owner');
    // the owner closes it
    r.fail.item = 'closed';
    await r.service.tick();
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']).toMatchObject({
      state: 'acked',
      by: 'owner',
      byName: 'you',
      words: 'you closed the item',
    });
    expect(r.listed.at(-1)).toEqual([]);
    // only a stop that was LISTED is answered by it: a new one is not
    await r.service.report(stopOf({ key: 'second' }));
    await r.service.tick();
    expect(parseStopsMemory(r.store.memory).points['second']?.state).toBe('needs-owner');
    // the Warden's old message for a finished ferret stays quiet only where its point exists
    expect(await r.service.hasLivePoint('warden:finished:worker:')).toBe(false);
    // an acked (closed) point says nothing about a LATER stop of the same ferret: the old message must reach the lead then
    expect(await r.service.hasLivePoint('warden:stuck:worker')).toBe(false);
    expect(await r.service.hasLivePoint('second')).toBe(true);
  });
  test('the next one up sees why the one before passed the stop up', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    await r.service.tick();
    await r.service.ack(
      { numbers: [1], outcome: 'needs-owner', words: 'only you can raise it' },
      { kind: 'ferret', id: 'lead' },
    );
    expect(
      await r.service.ack({ numbers: [1], outcome: 'needs-owner', words: 'again' }, { kind: 'ferret', id: 'lead' }),
    ).toMatchObject({
      passedUp: [1],
    });
    r.clock.now = T0 + 2 * MIN;
    await r.service.tick();
    expect(r.asked.at(-1)?.parent).toBe('boss');
    expect(r.asked.at(-1)?.message).toContain('Lead passed it up: "again"');
  });
  test('a stored point the schema refuses is read as a point for the owner alone, and the others are kept', () => {
    const both = open({ key: 'second', sentence: 'worker was stuck again.' }, open());
    const bad = both.points['warden:stuck:worker']!;
    const names = Array.from({ length: 11 }, (_, index) => ({
      name: `parent ${String(index)}`,
      state: 'ended' as const,
    }));
    const raw = { ...both, points: { ...both.points, 'warden:stuck:worker': { ...bad, passedOver: names } } };
    const read = parseStopsMemory(raw);
    expect(read.points['warden:stuck:worker']).toMatchObject({ state: 'needs-owner', needsOwner: { by: 'no-parent' } });
    expect(read.points['second']?.state).toBe('open');
    expect(read.next).toBe(both.next);
    // nothing readable at all is the empty file; a point that cannot be cut down is dropped, the rest stays
    expect(parseStopsMemory('rubbish')).toEqual(EMPTY_STOPS);
    expect(parseStopsMemory({ ...raw, points: null })).toEqual(EMPTY_STOPS);
    const hopeless = parseStopsMemory({ ...both, points: { ...both.points, junk: { number: 'x' } } });
    expect(Object.keys(hopeless.points)).toEqual(['warden:stuck:worker', 'second']);
    // the write isolates what the store would refuse, and keeps what it would not
    const worse = {
      ...both,
      points: { ...both.points, 'warden:stuck:worker': { ...bad, passedOver: names } },
    } as never;
    expect(isolateBadPoints(worse, T0).points['warden:stuck:worker']).toMatchObject({ state: 'needs-owner' });
    expect(isolateBadPoints(worse, T0).points['second']).toEqual(both.points['second']);
  });
  test('one point the store refuses goes to the owner alone: the others are still asked, and nothing is held', async () => {
    const r = rig();
    const first = open();
    const both = open({ key: 'second', sentence: 'worker was stuck again.' }, first);
    const bad = both.points['warden:stuck:worker']!;
    const names = Array.from({ length: 11 }, (_, index) => ({
      name: `parent ${String(index)}`,
      state: 'ended' as const,
    }));
    r.store.memory = { ...both, points: { ...both.points, 'warden:stuck:worker': { ...bad, passedOver: names } } };
    expect(StopsFileSchema.safeParse(r.store.memory).success).toBe(false);
    r.fail.strict = true;
    r.clock.now = T0 + MIN;
    await r.service.tick();
    const stored = StopsFileSchema.safeParse(r.store.memory);
    expect(stored.success).toBe(true);
    const points = parseStopsMemory(r.store.memory).points;
    expect(points['warden:stuck:worker']).toMatchObject({ state: 'needs-owner', needsOwner: { by: 'no-parent' } });
    expect(points['second']?.asked).toHaveLength(1);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]?.message).toContain('stuck again');
    // a point that is fine is not touched, and a memory with nothing refused is the same memory
    expect(isolateBadPoints(both, T0)).toBe(both);
  });
  test('raises a plain item under the plugin card key only when the card is not open after two looks', async () => {
    const r = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await r.service.report(stopOf({ ownerCard: 'loops.money' }));
    r.clock.now = T0 + MIN;
    r.fail.card = 'closed';
    await r.service.tick();
    expect(r.plain).toEqual([]);
    await r.service.tick();
    expect(r.plain).toHaveLength(1);
    expect(r.plain[0]?.key).toBe('loops.money');
    // the card stands: nothing raised
    const open = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await open.service.report(stopOf({ ownerCard: 'loops.money' }));
    open.clock.now = T0 + MIN;
    open.fail.card = 'open';
    await open.service.tick();
    await open.service.tick();
    await open.service.tick();
    expect(open.plain).toEqual([]);
    // the card cannot be read: nothing raised, tried again
    const unread = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await unread.service.report(stopOf({ ownerCard: 'loops.money' }));
    unread.clock.now = T0 + MIN;
    unread.fail.card = 'unread';
    await unread.service.tick();
    await unread.service.tick();
    await unread.service.tick();
    expect(unread.plain).toEqual([]);
    // a refused plain item is journalled and tried again
    const refused = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await refused.service.report(stopOf({ ownerCard: 'loops.money' }));
    refused.clock.now = T0 + MIN;
    refused.fail.card = 'closed';
    refused.fail.plain = true;
    await refused.service.tick();
    await refused.service.tick();
    expect(refused.journal).toContain('fleet.warden_stop_item_unraised');
  });
  test('tries an event again at the next look when the bus failed, and the item when the agenda failed', async () => {
    const r = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await r.service.report(stopOf());
    r.clock.now = T0 + MIN;
    r.fail.emit = true;
    r.fail.list = true;
    await r.service.tick();
    expect(r.needs).toEqual([]);
    expect(r.journal).toContain('fleet.warden_stop_item_unraised');
    r.fail.emit = false;
    r.fail.list = false;
    await r.service.tick();
    expect(r.needs).toHaveLength(1);
    expect(r.listed.at(-1)).toHaveLength(1);
    // an acked stop whose event failed is published later
    await r.service.ack({ numbers: [1], outcome: 'handled', words: 'x' }, { kind: 'owner' });
    r.fail.emit = true;
    await r.service.tick();
    expect(r.acked).toEqual([]);
    r.fail.emit = false;
    await r.service.tick();
    expect(r.acked).toHaveLength(1);
  });
});

describe('no login has room: ONE ferret above hears it, once', () => {
  const chainStop = (extra: Partial<StopInput> = {}): StopInput => stopOf({ tellLeads: 'limit|claude-a|r1', ...extra });
  // Three levels above the stopped ferrets; the top one is a ferret a person drives unless said otherwise.
  const children = (count: number, autonomousTop = false) =>
    fleetOf(
      ...Array.from({ length: count }, (_, index) => ({
        id: `w${String(index)}`,
        parent: 'lead',
        status: 'stopped' as const,
      })),
      { id: 'lead', parent: 'boss', teammate: 'Lead' },
      { id: 'boss', parent: 'top', teammate: 'Boss' },
      { id: 'top', teammate: 'Top', ...(autonomousTop ? {} : { mode: 'interactive' as const }) },
    );
  const look = async (r: Rig, minutes: number) => {
    r.clock.now = T0 + minutes * MIN;
    await r.service.tick();
  };

  test('three levels: the parent is asked, the ferret a person drives above hears ONE line alone, and the next ten looks add nothing', async () => {
    const ada = fleetOf(
      { id: 'worker', parent: 'cy', status: 'stopped' },
      { id: 'cy', parent: 'ada', teammate: 'Cy' },
      { id: 'ada', teammate: 'Ada', mode: 'interactive' },
    );
    const r = rig(ada);
    await r.service.report(chainStop());
    for (const minute of [1, 2, 3, 4, 5, 6, 7, 8, 9]) await look(r, minute);
    expect(r.asked.map(each => each.parent)).toEqual(['cy']);
    expect(r.told.map(each => each.lead)).toEqual(['ada']);
    // a ferret a person drives has no passive road: it is told by the ordinary Warden message
    expect(r.told[0]?.person).toBe(true);
    expect(r.told[0]?.message).toContain('no answer is needed');
    expect(r.told[0]?.message).toContain('Cy is asked first');
    // a restart: a new service tells the same hearer with the SAME send id, so the mailbox's receipt keeps it once
    const again = rig(ada);
    await again.service.report(chainStop());
    await look(again, 1);
    expect(again.told.map(each => each.sendId)).toEqual(r.told.map(each => each.sendId));
  });

  test('with no person above: the nearest lead that is still there hears it alone, by the passive road', async () => {
    // cy waits for an answer, so the ladder asks dee; cy is still there, and is the nearest lead
    const line = fleetOf(
      { id: 'worker', parent: 'cy', status: 'stopped' },
      { id: 'cy', parent: 'dee', teammate: 'Cy', turnState: 'needs-input' },
      { id: 'dee', parent: 'eli', teammate: 'Dee' },
      { id: 'eli', teammate: 'Eli' },
    );
    const r = rig(line);
    await r.service.report(chainStop());
    await look(r, 1);
    expect(r.asked.map(each => each.parent)).toEqual(['dee']);
    expect(r.told.map(each => [each.lead, each.person])).toEqual([['cy', false]]);
  });

  test('with no person above and the nearest lead the one that is asked, nobody more is told: it has the question', async () => {
    const r = rig(children(1, true));
    await r.service.report(chainStop({ key: 'a', ferrets: [{ id: 'w0', name: 'w0' }] }));
    await look(r, 1);
    await look(r, 2);
    expect(r.asked.map(each => each.parent)).toEqual(['lead']);
    expect(r.told).toEqual([]);
  });

  test('a second ferret of the same project that a person drives is never told', async () => {
    const line = fleetOf(
      { id: 'worker', parent: 'cy', status: 'stopped' },
      { id: 'cy', parent: 'ada', teammate: 'Cy' },
      { id: 'ada', teammate: 'Ada', mode: 'interactive' },
      // beside the line, not on it: one under ada and one with nobody above
      { id: 'bo', parent: 'ada', teammate: 'Bo', mode: 'interactive' },
      { id: 'flo', teammate: 'Flo', mode: 'interactive' },
    );
    const r = rig(line);
    await r.service.report(chainStop());
    await look(r, 1);
    await look(r, 2);
    expect(r.told.map(each => each.lead)).toEqual(['ada']);
  });

  test('the ferret that is asked the real question is not told the line too, even when a person drives it', async () => {
    const line = fleetOf(
      { id: 'worker', parent: 'ada', status: 'stopped' },
      { id: 'ada', parent: 'cy', teammate: 'Ada', mode: 'interactive' },
      { id: 'cy', teammate: 'Cy' },
    );
    const r = rig(line);
    await r.service.report(chainStop());
    await look(r, 1);
    await look(r, 2);
    expect(r.asked.map(each => each.parent)).toEqual(['ada']);
    expect(r.told).toEqual([]);
  });

  test('a person above that has ended is not told: the nearest lead that is still there is', async () => {
    const line = fleetOf(
      { id: 'worker', parent: 'cy', status: 'stopped' },
      { id: 'cy', parent: 'dee', teammate: 'Cy', turnState: 'needs-input' },
      { id: 'dee', parent: 'ada', teammate: 'Dee' },
      { id: 'ada', teammate: 'Ada', mode: 'interactive', status: 'stopped' },
    );
    const r = rig(line);
    await r.service.report(chainStop());
    await look(r, 1);
    expect(r.told.map(each => each.lead)).toEqual(['cy']);
  });

  test('ten ferrets of one login are ONE line for the hearer, with the count named', async () => {
    const r = rig(children(10));
    for (let index = 0; index < 10; index += 1)
      await r.service.report(
        chainStop({
          key: `warden.limit:w${String(index)}:r1`,
          ferrets: [{ id: `w${String(index)}`, name: `w${String(index)}` }],
        }),
      );
    await look(r, 1);
    await look(r, 2);
    expect(r.told.map(each => each.lead)).toEqual(['top']);
    expect(r.told[0]?.message).toContain('10 ferrets under you cannot go on');
    // the question to the lead is one message too
    expect(r.asked).toHaveLength(1);
  });

  test('the same hearer and episode is the same send id, however many stops there are', async () => {
    const one = rig(children(3));
    await one.service.report(chainStop({ key: 'a', ferrets: [{ id: 'w0', name: 'w0' }] }));
    await look(one, 1);
    const many = rig(children(3));
    for (const id of ['w0', 'w1', 'w2'])
      await many.service.report(chainStop({ key: `k${id}`, ferrets: [{ id, name: id }] }));
    await look(many, 1);
    expect(one.told).toHaveLength(1);
    expect(many.told.map(each => each.sendId)).toEqual(one.told.map(each => each.sendId));
  });

  describe('over a day', () => {
    const DAY_MIN = 24 * 60;
    const ADA = fleetOf(
      { id: 'worker', parent: 'cy', status: 'stopped' },
      { id: 'cy', parent: 'ada', teammate: 'Cy' },
      { id: 'ada', teammate: 'Ada', mode: 'interactive' },
    );
    const lookEvery = async (r: Rig, from: number, to: number) => {
      for (let minute = from; minute <= to; minute += 1) await look(r, minute);
    };

    test('one limit episode, a look every minute for 24 hours: the ferret a person drives is told exactly once', async () => {
      const r = rig(ADA);
      await r.service.report(chainStop());
      await lookEvery(r, 1, DAY_MIN);
      // the ladder's own steps (ask cy, then ada after ten minutes, then the owner) happened on the way
      expect(r.asked.map(each => each.parent)).toEqual(['cy', 'ada']);
      expect(r.told.map(each => [each.lead, each.person])).toEqual([['ada', true]]);
    });

    test('a restart in the middle of that day sends the same send id, so the mailbox keeps the one line it has', async () => {
      const kept = { memory: undefined as unknown };
      const shared: StopLadderPorts['memory'] = {
        read: async () => kept.memory,
        write: async memory => {
          kept.memory = memory;
        },
      };
      const first = rig(ADA, shared);
      await first.service.report(chainStop());
      await lookEvery(first, 1, 600);
      const again = rig(ADA, shared);
      await lookEvery(again, 601, DAY_MIN);
      expect(first.told).toHaveLength(1);
      // the new process cannot know what the old one sent; it names the SAME id, and only once more
      expect(again.told.map(each => each.sendId)).toEqual(first.told.map(each => each.sendId));
    });

    test('a new episode after the first one ended is one more line, with its own send id', async () => {
      const r = rig(ADA);
      await r.service.report(chainStop());
      await lookEvery(r, 1, 30);
      await r.service.settle('warden:stuck:worker', 'its limit is over');
      await lookEvery(r, 31, 600);
      expect(r.told).toHaveLength(1);
      await r.service.report(chainStop({ key: 'warden:stuck:worker-2', tellLeads: 'limit|claude-a|r2' }));
      await lookEvery(r, 601, DAY_MIN);
      expect(r.told.map(each => each.lead)).toEqual(['ada', 'ada']);
      expect(new Set(r.told.map(each => each.sendId)).size).toBe(2);
    });

    test('a hearer that goes away after it was told is not replaced by the next lead: a stop is told once', async () => {
      const waiting = (cy: 'needs-input' | undefined) =>
        fleetOf(
          { id: 'worker', parent: 'cy', status: 'stopped' },
          {
            id: 'cy',
            parent: 'dee',
            teammate: 'Cy',
            ...(cy === undefined ? { status: 'stopped' as const } : { turnState: cy }),
          },
          { id: 'dee', parent: 'eli', teammate: 'Dee', turnState: 'needs-input' },
          { id: 'eli', teammate: 'Eli' },
        );
      const r = rig(waiting('needs-input'));
      await r.service.report(chainStop());
      await lookEvery(r, 1, 5);
      expect(r.told.map(each => each.lead)).toEqual(['cy']);
      r.fleet = waiting(undefined);
      await lookEvery(r, 6, DAY_MIN);
      expect(r.told.map(each => each.lead)).toEqual(['cy']);
    });

    test('a second stop of the same episode that comes after the line went out is not told again, and stays told when the hearer goes away', async () => {
      const waiting = (cy: 'needs-input' | undefined) =>
        fleetOf(
          { id: 'worker', parent: 'cy', status: 'stopped' },
          { id: 'worker2', parent: 'cy', status: 'stopped' },
          {
            id: 'cy',
            parent: 'dee',
            teammate: 'Cy',
            ...(cy === undefined ? { status: 'stopped' as const } : { turnState: cy }),
          },
          { id: 'dee', parent: 'eli', teammate: 'Dee', turnState: 'needs-input' },
          { id: 'eli', teammate: 'Eli' },
        );
      const r = rig(waiting('needs-input'));
      await r.service.report(chainStop());
      await lookEvery(r, 1, 5);
      expect(r.told.map(each => each.lead)).toEqual(['cy']);
      // the same login episode (the same chain key), one more ferret, five minutes after the line went out: cy already has the line
      await r.service.report(chainStop({ key: 'warden:stuck:worker2', ferrets: [{ id: 'worker2', name: 'worker2' }] }));
      await lookEvery(r, 6, 10);
      expect(r.told.map(each => each.lead)).toEqual(['cy']);
      // it was marked told: when cy goes away, the next lead above is not told for it either
      r.fleet = waiting(undefined);
      await lookEvery(r, 11, 60);
      expect(r.told.map(each => each.lead)).toEqual(['cy']);
    });
  });

  test('no internet: nobody is told, and nothing counts against the line', async () => {
    const r = rig(PERSON_ABOVE);
    await r.service.report(chainStop());
    r.fail.offline = true;
    await look(r, 1);
    await look(r, 2);
    expect(r.told).toEqual([]);
    expect(r.journal).not.toContain('fleet.warden_stop_chain_unsent');
    r.fail.offline = false;
    await look(r, 3);
    expect(r.told).toHaveLength(1);
  });

  test('a closed point tells nobody: the ferret moved before the first look', async () => {
    const r = rig(PERSON_ABOVE);
    await r.service.report(chainStop());
    await r.service.settle('warden:stuck:worker', 'its limit is over');
    await look(r, 1);
    await look(r, 2);
    expect(r.told).toEqual([]);
  });

  test('a stop that is not about room tells nobody above', async () => {
    const r = rig(PERSON_ABOVE);
    await r.service.report(stopOf());
    await look(r, 1);
    expect(r.told).toEqual([]);
  });

  test('a line a lead cannot take is tried once a minute while the point is open, and sent once it can', async () => {
    const r = rig(PERSON_ABOVE);
    await r.service.report(chainStop());
    r.fail.tell = true;
    await look(r, 1);
    await look(r, 1.5);
    await look(r, 2);
    // one try per minute, not one per look
    expect(r.journal.filter(type => type === 'fleet.warden_stop_chain_unsent')).toHaveLength(2);
    r.fail.tell = false;
    await look(r, 2.5);
    expect(r.told).toEqual([]);
    await look(r, 3.5);
    expect(r.told.map(each => each.lead)).toEqual(['top']);
    await look(r, 5);
    expect(r.told).toHaveLength(1);
  });

  test('a stop the owner already has an item for climbs but raises no second item', async () => {
    const r = rig(fleetOf({ id: 'worker', status: 'stopped' }));
    await r.service.report(chainStop({ ownerHasItem: true, tellLeads: undefined }));
    await look(r, 1);
    expect(parseStopsMemory(r.store.memory).points['warden:stuck:worker']?.state).toBe('needs-owner');
    expect(r.listed.at(-1) ?? []).toEqual([]);
  });
});

describe('the chain facts live in their own file: stops.json keeps the shape of the build before', () => {
  const chainStop = (extra: Partial<StopInput> = {}): StopInput =>
    stopOf({ tellLeads: 'ended|login-a|3', ownerHasItem: true, ...extra });
  const world = () => {
    const state = wardenState();
    const notes: string[] = [];
    return { state, notes, store: () => new StateStops(state, message => notes.push(message)) };
  };
  const fileOf = (state: ReturnType<typeof wardenState>, name: string): string | undefined =>
    [...state.folder.files].find(([path]) => path.endsWith(name))?.[1];
  const look = async (r: Rig, minute: number) => {
    r.clock.now = T0 + minute * MIN;
    await r.service.tick();
  };

  test('A: after a restart over the same files the facts are back: the same lines to the leads, and no second item for the owner', async () => {
    const { state, store } = world();
    const first = rig(PERSON_ABOVE, store());
    await first.service.report(chainStop());
    await look(first, 1);
    expect(first.told.map(each => each.lead)).toEqual(['top']);

    const again = rig(PERSON_ABOVE, store());
    await look(again, 2);
    expect(again.told.map(each => each.sendId).sort()).toEqual(first.told.map(each => each.sendId).sort());
    // the owner has an item of their own for it (ownerHasItem): the stop climbs, and the joint item holds no line for it
    await look(again, 3 + 40);
    expect(again.listed.flat()).toEqual([]);
    expect(parseStopsMemory(await store().read()).points['warden:stuck:worker']?.stop).toMatchObject({
      tellLeads: 'ended|login-a|3',
      ownerHasItem: true,
    });
    expect(fileOf(state, 'stop-chains.json')).toContain('ended|login-a|3');
  });

  test('B: the stops.json that was written is accepted by the LIVE strict schema, with no chain fact in it', async () => {
    const { state, store } = world();
    const r = rig(PERSON_ABOVE, store());
    await r.service.report(chainStop());
    await look(r, 1);

    const raw = fileOf(state, 'stops.json') ?? '';
    expect(raw).not.toContain('tellLeads');
    expect(raw).not.toContain('ownerHasItem');
    expect(StopsFileSchema.safeParse(JSON.parse(raw)).success).toBe(true);
  });

  test('C: a stop-chains.json that is rubbish never holds up a stop: it is opened, asked and climbs, with one line in the journal', async () => {
    const { state, notes, store } = world();
    await store().write(EMPTY_STOPS as never);
    state.folder.plant(WARDEN_STOP_CHAINS, 'rubbish');
    const r = rig(PERSON_ABOVE, store());

    await r.service.report(chainStop());
    await look(r, 1);
    await look(r, 12);

    expect(r.asked.map(each => each.parent)).toEqual(['lead', 'boss']);
    expect(notes.length).toBeGreaterThan(0);
    expect(Object.keys(parseStopsMemory(await store().read()).points)).toEqual(['warden:stuck:worker']);
  });

  test('D: a cut between the two writes, a stop with no entry, an entry with no stop', async () => {
    const { state, store } = world();
    // an entry with no stop (the cut: the small file was written, stops.json was not)
    const cut = new StateStops(state);
    const memory = open(chainStop());
    const realUpdate = state.update.bind(state);
    (state as { update: unknown }).update = async (file: { path: string }, ...rest: unknown[]) => {
      if (file.path === 'stops.json') throw new Error('cut');
      return await (realUpdate as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    };
    await expect(cut.write(memory)).rejects.toThrow();
    (state as { update: unknown }).update = realUpdate;
    expect(fileOf(state, 'stop-chains.json')).toContain('warden:stuck:worker');
    expect(parseStopsMemory(await store().read()).points).toEqual({});

    // a stop with no entry (opened by the build before): reported again with the facts, the entry is written then
    await store().write({
      ...EMPTY_STOPS,
      next: 2,
      points: { 'warden:stuck:worker': open().points['warden:stuck:worker']! },
    } as never);
    await new StateStops(state).write(EMPTY_STOPS as never);
    await store().write({
      ...EMPTY_STOPS,
      next: 2,
      points: { 'warden:stuck:worker': open().points['warden:stuck:worker']! },
    } as never);
    expect(fileOf(state, 'stop-chains.json')).not.toContain('warden:stuck:worker');
    const r = rig(PERSON_ABOVE, store());
    await r.service.report(chainStop());
    expect(fileOf(state, 'stop-chains.json')).toContain('ended|login-a|3');
    // ... and an entry whose stop is gone leaves at the next write
    await store().write(EMPTY_STOPS as never);
    expect(fileOf(state, 'stop-chains.json')).not.toContain('warden:stuck:worker');
  });

  test('E: a stops.json of the live build is read and written back with the same points and the same next', async () => {
    const { state, store } = world();
    const live = JSON.parse(JSON.stringify(open({}, EMPTY_STOPS, T0)));
    live.next = 7;
    expect(StopsFileSchema.safeParse(live).success).toBe(true);
    state.folder.plant(WARDEN_STOPS, JSON.stringify(live));

    const read = parseStopsMemory(await store().read());
    expect(read.next).toBe(7);
    expect(Object.keys(read.points)).toEqual(['warden:stuck:worker']);
    await store().write(read);
    expect(JSON.parse(fileOf(state, 'stops.json') ?? '{}')).toEqual(live);
  });
});

describe('A6: the ladder after a long pause, a stop that joins an older one, a late "the owner is needed", a parent nobody could reach', () => {
  const RUNNING = fleetOf(
    { id: 'worker', parent: 'lead' },
    { id: 'lead', parent: 'boss', teammate: 'Lead' },
    { id: 'boss', teammate: 'Boss' },
  );
  const stored = (r: Rig, key = 'warden:stuck:worker') => parseStopsMemory(r.store.memory).points[key];
  const tickAt = async (r: Rig, minutes: number) => {
    r.clock.now = T0 + minutes * MIN;
    await r.service.tick();
  };

  test('1: after a long pause a ferret that runs is not shown to the owner at the first look, and is settled at the second; one still stopped is', async () => {
    const running = rig(RUNNING);
    await running.service.report(stopOf());
    await tickAt(running, 5 * 60);
    expect(stored(running)?.state).toBe('open');
    expect(running.listed.flat()).toEqual([]);
    await tickAt(running, 5 * 60 + 0.5);
    expect(stored(running)).toMatchObject({ state: 'settled', settled: 'it runs again' });
    expect(running.listed.flat()).toEqual([]);

    const stopped = rig();
    await stopped.service.report(stopOf());
    await tickAt(stopped, 5 * 60);
    expect(stored(stopped)?.state).toBe('needs-owner');
  });

  test('2: a stop that joins an older one a lead cannot be asked about gets its own ten minutes', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.fail.ask = true;
    await tickAt(r, 1);
    r.clock.now = T0 + 8 * MIN;
    await r.service.report(stopOf({ key: 'second', at: iso(T0 + 8 * MIN) }));
    await tickAt(r, 9);
    await tickAt(r, 11.5);
    expect(stored(r)?.asked.map(each => each.name)).toEqual(['Lead']);
    expect(stored(r, 'second')?.asked).toEqual([]);
    await tickAt(r, 12.5);
    await tickAt(r, 23);
    expect(stored(r, 'second')?.asked.map(each => each.name)).toEqual(['Lead']);
  });

  test('3: a late "the owner is needed" with three asked is kept, and the point is one the store accepts', () => {
    let memory = open({ lead: 'boss' });
    for (const [id, name] of [
      ['p1', 'One'],
      ['p2', 'Two'],
      ['p3', 'Three'],
    ] as const)
      memory = markAsked(memory, { parent: { id, name, state: 'ready' }, numbers: [1] }, T0 + MIN);
    const who = { kind: 'ferret', id: 'boss', name: 'Boss', isAbove: () => false } as never;

    const late = ackStops(memory, { numbers: [1], outcome: 'needs-owner', words: 'cannot decide' }, who, T0 + 2 * MIN);

    const kept = late.memory.points['warden:stuck:worker']!;
    expect(StopPointSchema.safeParse(kept).success).toBe(true);
    expect(kept.asked.length).toBeLessThanOrEqual(3);
    expect(kept.asked.some(each => each.passedUp?.words === 'cannot decide')).toBe(true);
    expect(late.taken).toEqual([1]);
  });

  test('4: a parent nobody could write to is "could not be reached", not "no answer"', async () => {
    const r = rig();
    await r.service.report(stopOf());
    r.fail.ask = true;
    for (let minute = 1; minute <= 31; minute += 1) await tickAt(r, minute);
    expect(r.needs.at(0)?.words).toContain('could not be reached');
    expect(needsOwnerWords({ by: 'nobody-can', passedOver: [{ name: 'Lead', state: 'ended' }] })).toBe(
      'nobody could be asked (Lead: ended)',
    );
  });
});

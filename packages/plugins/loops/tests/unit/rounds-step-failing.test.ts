import { describe, expect, test } from 'bun:test';
import { inLine, lineFor } from '../../daemon/lib/rebuild/line-words.ts';
import {
  busyCauseOf,
  standstillLine,
  STEP_FAILING_AFTER_MS,
  StepFailing,
  STUCK_ITEM_AFTER_MS,
} from '../../daemon/lib/rounds/step-failing.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 0, 5, 0);
const run = { task: 'F1', generation: 1 };

const rig = (applied = true) => {
  let now = T0;
  const writes: (string | null)[] = [];
  const warnings: string[] = [];
  let broken = false;
  let accepts = applied;
  const failing = new StepFailing({
    nowMs: () => now,
    setReason: async (_run, reason) => {
      if (broken) throw new Error('the store is down');
      writes.push(reason);
      return accepts;
    },
    warn: what => warnings.push(what),
  });
  return {
    failing,
    writes,
    warnings,
    advance: (ms: number) => (now += ms),
    breakStore: () => (broken = true),
    otherWaitHoldsTheReason: () => (accepts = false),
    reasonFree: () => (accepts = true),
  };
};

describe('a step that fails every time says so on the run after five minutes', () => {
  test('nothing before five minutes, ONE line at five, in plain words with no raw error, and never again for the same standstill', async () => {
    const r = rig();
    await r.failing.failed(run);
    r.advance(STEP_FAILING_AFTER_MS - 1);
    await r.failing.failed(run);
    expect(r.writes).toEqual([]);
    r.advance(1);
    await r.failing.failed(run);
    expect(r.writes).toEqual([
      'Stuck since 4:05 PM: Ferretry could not carry out a step of this round. It keeps trying by itself.',
    ]);
    for (let i = 0; i < 5; i += 1) {
      r.advance(MIN);
      await r.failing.failed(run);
    }
    expect(r.writes).toHaveLength(1);
  });

  test('the five minutes run from the FIRST failure since a step last worked, whatever the failure was each time', async () => {
    const r = rig();
    await r.failing.failed(run);
    r.advance(MIN);
    await r.failing.busy(run, 'load');
    r.advance(STEP_FAILING_AFTER_MS - MIN);
    await r.failing.failed(run);
    expect(r.writes).toHaveLength(1);
    expect(r.writes[0]?.startsWith('Stuck since 4:05 PM')).toBe(true);
  });

  test('a line another wait refused is tried again at the next look and is written when the reason is free', async () => {
    const r = rig();
    r.otherWaitHoldsTheReason();
    await r.failing.failed(run);
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run);
    r.reasonFree();
    r.advance(MIN);
    await r.failing.failed(run);
    expect(r.writes).toHaveLength(2);
  });

  test('a step that works takes the line away, once', async () => {
    const r = rig();
    await r.failing.failed(run);
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run);
    await r.failing.worked(run);
    expect(r.writes.at(-1)).toBeNull();
    const count = r.writes.length;
    await r.failing.worked(run);
    expect(r.writes).toHaveLength(count);
  });

  test('the first step that works after a start clears a line an earlier daemon left, once', async () => {
    const r = rig();
    await r.failing.worked(run);
    await r.failing.worked(run);
    expect(r.writes).toEqual([null]);
  });

  test('a lead nobody can read: silent five minutes after a start, then the line, gone when the roster is complete', async () => {
    const r = rig();
    await r.failing.leadUnread(run);
    r.advance(STEP_FAILING_AFTER_MS - MIN);
    await r.failing.leadUnread(run);
    expect(r.writes).toEqual([]);
    r.advance(MIN);
    await r.failing.leadUnread(run);
    expect(r.writes).toEqual([
      'Stuck since 4:05 PM: Ferretry cannot read the record of the ferret that leads this task. It keeps trying by itself.',
    ]);
    await r.failing.worked(run);
    expect(r.writes.at(-1)).toBeNull();
  });

  test('a store that is down is a warning, never a throw', async () => {
    const r = rig();
    r.breakStore();
    await r.failing.failed(run);
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run);
    await r.failing.worked(run);
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});

describe('a computer with no room: a wait named by its cause, never a failed launch', () => {
  const real = {
    disk: 'The disk is nearly full; try again in a few minutes.',
    memory: 'Memory is low; try again in a few minutes.',
    'daemon-memory': 'Ferretry itself is using a lot of memory; try again in a few minutes.',
    load: 'The machine is overloaded; try again in a few minutes.',
  } as const;

  test('the four real sentences of the machine are told apart; anything else is not busy', () => {
    for (const [cause, sentence] of Object.entries(real)) expect(String(busyCauseOf(sentence))).toBe(cause);
    expect(busyCauseOf('no such runtime: claude-x')).toBeUndefined();
    expect(busyCauseOf('The provider is overloaded; try again later.')).toBeUndefined();
  });

  // The start line's own words, as Ferrets' `start-line.test.ts` holds them: a plugin may not import another package's daemon.
  test.each([
    ['memory', 'memory'],
    ['disk space', 'disk'],
    ['the machine to be less busy', 'load'],
    ['the machine to catch up', 'load'],
    ['Ferretry to free its memory', 'daemon-memory'],
  ] as const)('a ferret that stands in the start line for %s is a computer with no room (%s)', (waitsFor, cause) => {
    for (const place of ['it is next', '2 ahead of it'])
      expect(busyCauseOf(inLine(lineFor(`waits for ${waitsFor}, ${place}, starts by itself`)))).toBe(cause);
  });

  test('each cause says what is true: a full disk is not "it starts by itself" without the way out', () => {
    expect(standstillLine(T0, { kind: 'busy', cause: 'load' })).toBe(
      'Waiting since 4:05 PM: this computer is too busy to start another ferret. It starts by itself as soon as there is room.',
    );
    expect(standstillLine(T0, { kind: 'busy', cause: 'disk' })).toContain('Free some space');
    expect(standstillLine(T0, { kind: 'busy', cause: 'memory' })).toContain('low on memory');
    expect(standstillLine(T0, { kind: 'busy', cause: 'daemon-memory' })).toContain('Ferretry is using a lot of memory');
  });

  test('after five minutes the run says so; another refusal clears it, and so does a working step', async () => {
    const r = rig();
    await r.failing.busy(run, 'load');
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.busy(run, 'load');
    expect(r.writes).toHaveLength(1);
    await r.failing.notBusy(run);
    expect(r.writes.at(-1)).toBeNull();
    await r.failing.busy(run, 'disk');
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.busy(run, 'disk');
    await r.failing.worked(run);
    expect(r.writes.at(-1)).toBeNull();
  });
});

describe('after 45 minutes of the same standstill the run is named for an item, and recovery is proven by a step that worked', () => {
  test('stuckRuns names it only after 45 minutes and only once a line was written; recovered() names the task once', async () => {
    const r = rig();
    await r.failing.failed(run);
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run);
    expect(r.failing.stuckRuns()).toEqual([]);
    r.advance(STUCK_ITEM_AFTER_MS - STEP_FAILING_AFTER_MS);
    const stuck = r.failing.stuckRuns();
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toMatchObject({ task: 'F1', generation: 1, kind: 'step', sinceMs: T0 });
    expect(r.failing.recovered()).toEqual([]);
    await r.failing.worked(run);
    expect(r.failing.stuckRuns()).toEqual([]);
    // Reading does not empty it (an item is settled by its own look); the first step after a start counts too; standing still again takes it away.
    expect(r.failing.recovered()).toEqual(['F1']);
    expect(r.failing.recovered()).toEqual(['F1']);
    await r.failing.failed(run);
    expect(r.failing.recovered()).toEqual([]);
  });

  test('the next run of the task starts a clock of its own, and the end of the one before takes nothing from it', async () => {
    const r = rig();
    await r.failing.failed(run);
    r.advance(STUCK_ITEM_AFTER_MS);
    const next = { ...run, generation: run.generation + 1 };
    await r.failing.failed(next);
    expect(r.writes).toEqual([]);
    expect(r.failing.stuckRuns()).toEqual([]);

    r.failing.forget(run);
    r.advance(STUCK_ITEM_AFTER_MS);
    expect(r.failing.stuckRuns()).toMatchObject([{ generation: next.generation }]);
    r.failing.forget(next);
    expect(r.failing.stuckRuns()).toEqual([]);
  });

  test('the first step that works after a start names the task as moved, with no standstill remembered', async () => {
    const r = rig();
    await r.failing.worked(run);
    expect(r.failing.recovered()).toEqual(['F1']);
  });
});

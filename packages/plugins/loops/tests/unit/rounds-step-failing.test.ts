import { describe, expect, test } from 'bun:test';
import { waits } from '../../daemon/lib/rounds/step-outcome.ts';
import {
  busyCauseOf,
  busyToLead,
  standstillLine,
  STEP_FAILING_AFTER_MS,
  StepFailing,
  STUCK_ITEM_AFTER_MS,
} from '../../daemon/lib/rounds/step-failing.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 0, 5, 0);
const run = { task: 'F1', generation: 1, lead: 'lead-1', startedAt: T0 - 60_000, reason: null };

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
    await r.failing.looked(run, undefined);
    expect(r.writes.at(-1)).toBeNull();
    const count = r.writes.length;
    await r.failing.looked(run, undefined);
    expect(r.writes).toHaveLength(count);
  });

  test('the first step that works after a start clears a line an earlier daemon left, once', async () => {
    const r = rig();
    await r.failing.looked(run, undefined);
    await r.failing.looked(run, undefined);
    expect(r.writes).toEqual([null]);
  });

  test('a lead nobody can read: silent five minutes after a start, then the line, gone when the roster is complete', async () => {
    const r = rig();
    await r.failing.looked(run, waits('lead-unknown'));
    r.advance(STEP_FAILING_AFTER_MS - MIN);
    await r.failing.looked(run, waits('lead-unknown'));
    expect(r.writes).toEqual([]);
    r.advance(MIN);
    await r.failing.looked(run, waits('lead-unknown'));
    expect(r.writes).toEqual([
      'Stuck since 4:05 PM: Ferretry cannot read the record of the ferret that leads this task. It keeps trying by itself.',
    ]);
    await r.failing.looked(run, undefined);
    expect(r.writes.at(-1)).toBeNull();
  });

  test('a store that is down is a warning, never a throw', async () => {
    const r = rig();
    r.breakStore();
    await r.failing.failed(run);
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.failed(run);
    await r.failing.looked(run, undefined);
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
    // With the numbers of the disk in it, as a real one has them.
    expect(
      busyCauseOf('The disk is nearly full: 19 GB free, new ferrets wait for 24 GB; try again in a few minutes.'),
    ).toBe('disk');
    expect(busyCauseOf('no such runtime: claude-x')).toBeUndefined();
    expect(busyCauseOf('The provider is overloaded; try again later.')).toBeUndefined();
  });

  test('each cause says what is true: a full disk is not "it starts by itself" without the way out', () => {
    expect(standstillLine(T0, { kind: 'busy', cause: 'load' })).toBe(
      'Waiting since 4:05 PM: this computer is too busy to start another ferret. It starts by itself as soon as there is room.',
    );
    expect(standstillLine(T0, { kind: 'busy', cause: 'disk' })).toContain('Free some space');
    expect(standstillLine(T0, { kind: 'busy', cause: 'memory' })).toContain('low on memory');
    expect(standstillLine(T0, { kind: 'busy', cause: 'daemon-memory' })).toContain('Ferretry is using a lot of memory');
    expect(busyToLead(3, 'reviewer', 'load')).toBe(
      'Round 3: the reviewer waits: this computer is too busy. It starts by itself, and you are told.',
    );
  });

  test('after five minutes the run says so; the refused start itself does not clear it; another refusal does; a working step does', async () => {
    const r = rig();
    await r.failing.busy(run, 'load');
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.busy(run, 'load');
    expect(r.writes).toHaveLength(1);
    await r.failing.looked(run, waits('start-refused'));
    expect(r.writes).toHaveLength(1);
    await r.failing.notBusy(run);
    expect(r.writes.at(-1)).toBeNull();
    await r.failing.busy(run, 'disk');
    r.advance(STEP_FAILING_AFTER_MS);
    await r.failing.busy(run, 'disk');
    await r.failing.looked(run, undefined);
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
    expect(stuck[0]).toMatchObject({ task: 'F1', generation: 1, kind: 'step', sinceMs: T0, from: T0 });
    expect(r.failing.recovered()).toEqual([]);
    await r.failing.looked(run, undefined);
    expect(r.failing.stuckRuns()).toEqual([]);
    // Reading does not empty it (an item is settled by its own look); the first step after a start counts too; standing still again takes it away.
    expect(r.failing.recovered()).toEqual(['F1']);
    expect(r.failing.recovered()).toEqual(['F1']);
    const worked = T0 + STUCK_ITEM_AFTER_MS;
    r.advance(1000);
    await r.failing.failed(run);
    expect(r.failing.recovered()).toEqual([]);
    // The next standstill is another one: it began after the step that worked.
    r.advance(STUCK_ITEM_AFTER_MS);
    expect(r.failing.stuckRuns()[0]).toMatchObject({ sinceMs: worked + 1000, from: worked });
  });

  test('a standstill an earlier daemon wrote its line about is the same one after a restart; without that line it is a new one', async () => {
    for (const [reason, from] of [
      [standstillLine(T0 - 1000, { kind: 'step' }), run.startedAt],
      [standstillLine(T0 - 1000, { kind: 'busy', cause: 'load' }), run.startedAt],
      ['The limit of this login was reached.', T0],
    ] as const) {
      const r = rig();
      await r.failing.failed({ ...run, reason });
      r.advance(STUCK_ITEM_AFTER_MS);
      expect(r.failing.stuckRuns()[0]).toMatchObject({ from });
    }
  });

  test('the first step that works after a start names the task as moved, with no standstill remembered', async () => {
    const r = rig();
    await r.failing.looked(run, undefined);
    expect(r.failing.recovered()).toEqual(['F1']);
  });
});

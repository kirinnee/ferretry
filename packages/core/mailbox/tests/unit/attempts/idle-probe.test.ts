import { expect, test } from 'bun:test';
import type { FerretHarness, RunnerPaneObservation } from '@ferretry/core-ferrets/contract';
import { err, instantFromEpochMs, ok } from '@ferretry/std';
import { emptyIdle, idleFacts } from '../../../daemon/lib/attempts/idle-probe.ts';

const at = instantFromEpochMs(1_000);
const ready: RunnerPaneObservation = { alive: true, dead: false, promptReady: true, activeWork: false };
const candidates = [{ sendId: 'a', text: 'Invented raw words.' }];

function world() {
  let identity: string | undefined = 'invented-process';
  let observation = ready;
  let observations = 0;
  let heldReads = 0;
  let duringHold: (() => void) | undefined;
  const held = new Map<string, 'queue' | 'composer' | 'unreadable'>();
  const bound: Pick<FerretHarness, 'processIdentity' | 'observe' | 'heldAt'> = {
    processIdentity: async () => identity,
    observe: async () => {
      observations += 1;
      return ok(observation);
    },
    heldAt: async text => {
      heldReads += 1;
      duringHold?.();
      const where = held.get(text);
      if (where === 'unreadable') throw new Error('invented unreadable queue');
      return ok(where);
    },
  };
  return {
    bound,
    held,
    heldReads: () => heldReads,
    observations: () => observations,
    identity: (value: string | undefined) => {
      identity = value;
    },
    observation: (value: RunnerPaneObservation) => {
      observation = value;
    },
    duringHold: (work: () => void) => {
      duringHold = work;
    },
  };
}

test('a ready unchanged process proves only candidates whose actual words are absent', async () => {
  const w = world();
  w.held.set('Invented queued words.', 'queue');
  w.held.set('Invented composer words.', 'composer');
  expect(
    await idleFacts(
      w.bound,
      'invented-process',
      [
        ...candidates,
        { sendId: 'a2', text: candidates[0]!.text },
        { sendId: 'queued', text: 'Invented queued words.' },
        { sendId: 'draft', text: 'Invented composer words.' },
        { sendId: 'missing' },
      ],
      () => at,
    ),
  ).toEqual([
    { sendId: 'a', at },
    { sendId: 'a2', at },
  ]);
  expect(w.heldReads()).toBe(3);
  expect(w.observations()).toBe(2);
});

for (const observation of [
  { ...ready, alive: false },
  { ...ready, dead: true },
  { ...ready, promptReady: false },
  { ...ready, activeWork: true },
  { ...ready, blockingPrompt: 'Invented dialog.' },
  { ...ready, startupParked: true },
])
  test('a stopped, busy, parked or blocked pane is not an idle absence witness', async () => {
    const w = world();
    w.observation(observation);
    expect(await idleFacts(w.bound, 'invented-process', candidates, () => at)).toEqual([]);
    expect(w.heldReads()).toBe(0);
  });

test('unknown identity or missing capabilities prove nothing', async () => {
  const w = world();
  w.identity(undefined);
  expect(await idleFacts(w.bound, 'invented-process', candidates, () => at)).toEqual([]);
  expect(await idleFacts({}, 'invented-process', candidates, () => at)).toEqual([]);
  w.identity('invented-process');
  expect(await idleFacts({ ...w.bound, observe: undefined }, 'invented-process', candidates, () => at)).toEqual([]);
  expect(await idleFacts({ ...w.bound, heldAt: undefined }, 'invented-process', candidates, () => at)).toEqual([]);
});

test('an unreadable shortened queue or a refused heldAt call is never read as nowhere', async () => {
  const w = world();
  w.held.set(candidates[0]!.text, 'unreadable');
  expect(await idleFacts(w.bound, 'invented-process', candidates, () => at)).toEqual([]);
  expect(
    await idleFacts(
      { ...w.bound, heldAt: async () => err({ refused: 'plugin_unavailable' }) },
      'invented-process',
      candidates,
      () => at,
    ),
  ).toEqual([]);
  expect(
    await idleFacts(
      { ...w.bound, observe: async () => err({ refused: 'no_pane' }) },
      'invented-process',
      candidates,
      () => at,
    ),
  ).toEqual([]);
});

test('a changed process during the look invalidates all its absence readings', async () => {
  const w = world();
  w.duringHold(() => w.identity('invented-new-process'));
  expect(await idleFacts(w.bound, 'invented-process', candidates, () => at)).toEqual([]);
});

test('a turn that starts during the look invalidates all its absence readings', async () => {
  const w = world();
  w.duringHold(() => w.observation({ ...ready, activeWork: true }));
  expect(await idleFacts(w.bound, 'invented-process', candidates, () => at)).toEqual([]);
});

test('whole-empty idle needs a positive complete queue fact on both observations', async () => {
  const w = world();
  for (const queueEmpty of [undefined, false]) {
    w.observation({ ...ready, queueEmpty });
    expect(await emptyIdle(w.bound, 'invented-process', () => at)).toBeUndefined();
  }
  w.observation({ ...ready, queueEmpty: true });
  expect(await emptyIdle(w.bound, 'invented-process', () => at)).toEqual({
    processIdentity: 'invented-process',
    at,
    queueEmpty: true,
  });
  expect(w.heldReads()).toBe(0);
});

test('whole-empty idle rejects unknown identity, blocked or unreadable observations and changed process', async () => {
  const w = world();
  expect(await emptyIdle({}, 'invented-process', () => at)).toBeUndefined();
  w.observation({ ...ready, queueEmpty: true, activeWork: true });
  expect(await emptyIdle(w.bound, 'invented-process', () => at)).toBeUndefined();
  expect(
    await emptyIdle({ ...w.bound, observe: async () => err({ refused: 'no_pane' }) }, 'invented-process', () => at),
  ).toBeUndefined();
  expect(
    await emptyIdle(
      {
        ...w.bound,
        observe: async () => {
          throw new Error('invented read error');
        },
      },
      'invented-process',
      () => at,
    ),
  ).toBeUndefined();
  let reads = 0;
  const changing = {
    ...w.bound,
    observe: async () => {
      reads += 1;
      if (reads === 2) w.identity('invented-new-process');
      return ok({ ...ready, queueEmpty: true });
    },
  };
  expect(await emptyIdle(changing, 'invented-process', () => at)).toBeUndefined();
});

test('a queue or work that appears during a whole-empty look invalidates it', async () => {
  const w = world();
  let reads = 0;
  expect(
    await emptyIdle(
      {
        ...w.bound,
        observe: async () => {
          reads += 1;
          return ok({ ...ready, queueEmpty: reads === 1 });
        },
      },
      'invented-process',
      () => at,
    ),
  ).toBeUndefined();
});

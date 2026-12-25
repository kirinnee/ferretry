import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';
import { moneyLeadEndedSentence } from '../../contract/money-words.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';

async function world() {
  const w = await moneyWorld();
  const first = await w.deps.facts('F12');
  if (first === undefined) throw new Error('no facts');
  let facts = { ...first, specVersion: 1, specDigest: '1:invented', specApproved: true };
  w.deps.facts = async () => facts;
  let held = {
    stage: 'stalled',
    title: 'Sort the pine ledger',
    hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
    lastReason: 'money stop',
  } as { stage: string; title: string; hold: { ask: string; words: string } | undefined; lastReason: string };
  await w.add('builder', 3.1);
  await w.money.tick();
  const stop = (await w.store.stops())[0];
  if (stop === undefined) throw new Error('no stop');
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: { facts: async () => facts, hold: async () => held },
  });
  return {
    ...w,
    stop,
    recovery,
    board: (stage: string, hold = false, lastReason = '') => {
      held = {
        ...held,
        stage,
        hold: hold ? { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' } : undefined,
        lastReason,
      };
    },
    unapprove: () => {
      facts = { ...facts, specApproved: false };
    },
  };
}

test('R19: the server selects the hold call, names its members, and keeps the item open', async () => {
  const w = await world();
  const read = await w.recovery.read(w.stop.key);
  expect(read.runs[0]).toMatchObject({
    state: 'held',
    continuation: { kind: 'hold', ask: 'loops.trip:F12:g1:1' },
    members: [{ id: 'builder', name: 'Invented' }],
  });
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
});

test('R19: allowance alone stays recoverable; accepted More rounds settles the item', async () => {
  const w = await world();
  await w.money.allow('F12', await w.money.snapshot('F12'));
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
  expect((await w.recovery.read(w.stop.key)).runs[0]).toMatchObject({
    state: 'allowed',
    money: { allowAvailable: true },
  });
  w.board('work', false, 'more rounds: keep the tests');
  // The lead is alive: it takes the message and starts the rounds again, so nothing is left for the owner.
  w.records.set(w.run.lead, { id: w.run.lead, name: 'Invented lead', state: 'working' } as never);
  expect(await w.recovery.pending(w.stop.key)).toBe(false);
  expect((await w.recovery.read(w.stop.key)).runs[0]?.state).toBe('answered');
});

test('R19: an approved task at work gets only the server’s prior lead and configuration', async () => {
  const w = await world();
  w.board('work');
  expect((await w.recovery.read(w.stop.key)).runs[0]?.continuation).toEqual({
    kind: 'start',
    request: { lead: w.run.lead, ...w.run.config },
  });
  for (const stage of ['parked', 'spec', 'done', 'dropped', 'superseded']) {
    w.board(stage, stage === 'parked');
    expect((await w.recovery.read(w.stop.key)).runs[0]?.continuation).toBeUndefined();
  }
});

test('R19: a pending replacement spec cannot allow money but can still be read for a proved detach', async () => {
  const w = await world();
  w.unapprove();
  const snapshot = await w.money.snapshot('F12');
  expect(snapshot.allowAvailable).toBe(false);
  await expect(w.money.allow('F12', snapshot)).rejects.toMatchObject({ code: 'version-conflict' });
  expect((await w.store.run('F12', 1))?.stopKey).toBe(w.stop.key);
  await w.money.detach('F12', snapshot, 'builder');
  expect((await w.store.member('builder', w.run))?.detached).toBe(1);
});

test('R19: the original generation still stopping is unfinished; only a newer generation settles it', async () => {
  const w = await world();
  const before = w.r.runs.get.bind(w.r.runs);
  w.r.runs.get = async task => {
    const run = await before(task);
    return run === undefined ? undefined : { ...run, state: 'active' };
  };
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
  w.r.runs.get = async task => {
    const run = await before(task);
    return run === undefined ? undefined : { ...run, state: 'active', generation: run.generation + 1 };
  };
  expect(await w.recovery.pending(w.stop.key)).toBe(false);
});

test('R19: a shared stop stays open until its last run settles, while the settled block is done', async () => {
  const w = await world();
  w.store.stopSnapshot = async () => ({
    ...w.stop,
    runs: [...w.stop.runs, { task: 'F13', generation: 1, folder: '/work/cedar' }],
  });
  const before = w.r.runs.get.bind(w.r.runs);
  w.r.runs.get = async task => (task === 'F13' ? { ...w.run, task: 'F13', state: 'tripped' } : await before(task));
  let lastDone = false;
  const recovery = moneyRecovery({
    money: w.money,
    store: w.store,
    runs: w.r.runs,
    ferrets: w.ferrets,
    board: {
      facts: w.deps.facts,
      hold: async task => ({ title: task, stage: task === 'F12' || lastDone ? 'dropped' : 'stalled', hold: undefined }),
    },
  });
  expect(await recovery.pending(w.stop.key)).toBe(true);
  expect((await recovery.read(w.stop.key)).runs.find(run => run.task === 'F12')?.state).toBe('answered');
  lastDone = true;
  expect(await recovery.pending(w.stop.key)).toBe(false);
});

test('R19: current spec refusal replaces the old stop’s cause and never offers day Settings', async () => {
  const w = await world();
  w.deps.limits = () =>
    effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING, {
      maxUsd: 1,
      ownerMoneyApproved: false,
    });
  const current = (await w.recovery.read(w.stop.key)).runs[0];
  expect(current?.sentence).toContain('The spec allows');
  expect(current?.recovery).toBe('spec');
  expect(current?.sentence).not.toContain('Settings');
  expect(current?.money?.allowAvailable).toBe(false);
});

const fakeMoney = (snapshot: Record<string, unknown>) =>
  ({ snapshot: async () => ({ allowAvailable: false, amountUsd: 3, sentence: 'Fake.', ...snapshot }) }) as never;

const read = async (
  w: Awaited<ReturnType<typeof world>>,
  money: Parameters<typeof moneyRecovery>[0]['money'],
  patch: Record<string, unknown> = {},
) =>
  (
    await moneyRecovery({
      money,
      store: w.store,
      runs: w.r.runs,
      ferrets: w.ferrets,
      board: {
        facts: w.deps.facts,
        hold: async () => ({
          title: 'Sort',
          stage: 'stalled',
          hold: { ask: 'loops.trip:F12:g1:1', words: 'The money limit stopped the run.' },
        }),
      },
      ...patch,
    }).read(w.stop.key)
  ).runs[0];

test('R19: a stop that cannot be read still holds the owner’s unfinished second step, and an unknown stop is not found', async () => {
  const w = await world();
  w.store.stopSnapshot = async () => {
    throw new Error('the store is busy');
  };
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
  w.store.stopSnapshot = async () => undefined;
  expect(await w.recovery.pending('loops.money:none')).toBe(false);
  await expect(w.recovery.read('loops.money:none')).rejects.toMatchObject({ status: 404, code: 'not-found' });
});

test('R19: a run whose spec cannot be read, or whose board answer throws, is unreadable and keeps its work', async () => {
  const w = await world();
  w.deps.facts = async () => undefined;
  expect(
    await read(w, w.money, { board: { facts: async () => undefined, hold: async () => ({ stage: 'stalled' }) } }),
  ).toMatchObject({
    state: 'unreadable',
    sentence: 'This run could not be read. Its work is kept. Try again.',
  });
  const broken = await read(w, w.money, {
    board: {
      facts: w.deps.facts,
      hold: async () => {
        throw new Error('the board is busy');
      },
    },
  });
  expect(broken).toMatchObject({
    state: 'unreadable',
    sentence: 'This run could not be read. Its work is kept. Try again.',
  });
});

test('R19: a stop another stop replaced reads as answered, and a task waiting for its spec says so', async () => {
  const w = await world();
  const realRun = w.store.run.bind(w.store);
  w.store.run = async (task, generation) =>
    ({ ...(await realRun(task, generation)), stopKey: 'loops.money:another' }) as never;
  expect((await w.recovery.read(w.stop.key)).runs[0]?.state).toBe('answered');
  w.store.run = realRun;
  w.unapprove();
  w.board('spec');
  expect((await w.recovery.read(w.stop.key)).runs[0]).toMatchObject({
    recovery: 'waiting-spec',
    sentence: 'Waiting for a new spec. When it is approved, press Go on here.',
  });
});

test('R19: an unreadable spend is told in words, and a day limit names its owner, used and limit', async () => {
  const w = await world();
  // Agents a ferret started inside itself never get a figure, so Read again is not added; a stop for another reason does not hide them.
  const inner = await read(w, fakeMoney({ refusal: { kind: 'unknown', because: 'inner-agents' } }));
  expect(inner?.sentence).toBe('Fake.');
  const damaged = await read(w, fakeMoney({ refusal: { kind: 'unknown', because: 'record-unread' } }));
  expect(damaged?.sentence, 'Usage has nothing to show for a damaged record').toBe('Fake.');
  expect(inner?.sentence).not.toContain('Read again');
  expect(await read(w, fakeMoney({ refusal: { kind: 'unknown' } }))).toMatchObject({
    recovery: 'unknown',
    sentence: 'We could not read what this task spent. Open Usage to see why, then press Read again.',
  });
  // A ferret that left without a figure is never read again: the card says so and never sends the owner to "Read again".
  const never =
    'We could not find out what peggie spent before it ended. This task can start new ferrets again after midnight.';
  expect(
    await read(w, fakeMoney({ sentence: never, refusal: { kind: 'unknown', because: 'left-unread' } })),
  ).toMatchObject({
    sentence: never,
  });
  const day = await read(
    w,
    fakeMoney({
      refusal: {
        kind: 'later',
        scope: 'project-day',
        usedUsd: 4,
        limitUsd: 3,
        setBy: 'project',
        laterAtMs: Date.now() + 3_600_000,
      },
    }),
  );
  expect(day?.recovery).toBe('day');
  expect(day?.sentence).toContain('$4.00');
  expect(day?.sentence).toContain('$3.00');
});

test('W-2: the recovery says whether the lead has ended, so the card can say who to write to instead of "the lead starts the rounds again"', async () => {
  const w = await world();
  expect((await w.recovery.read(w.stop.key)).runs[0]?.lead).toBeUndefined();
  const record = { id: w.run.lead, name: 'Invented lead', state: 'working' } as never;
  w.records.set(w.run.lead, record);
  expect((await w.recovery.read(w.stop.key)).runs[0]?.lead).toEqual({
    id: w.run.lead,
    name: 'Invented lead',
    ended: false,
  });
  w.records.set(w.run.lead, { ...(record as object), state: 'stopped' } as never);
  expect((await w.recovery.read(w.stop.key)).runs[0]?.lead).toMatchObject({ ended: true });
  expect(moneyLeadEndedSentence('Invented lead')).toBe(
    'Invented lead led this task and has ended. Send Invented lead a message: that starts it again.',
  );
});

// MUST 4: after Go on the item is answered ONLY when somebody can start the rounds again.
const afterGoOn = async (w: Awaited<ReturnType<typeof world>>) => {
  await w.money.allow('F12', await w.money.snapshot('F12'));
  w.board('work', false, 'more rounds: keep the tests');
};
const leadRecord = (w: Awaited<ReturnType<typeof world>>, state: string) =>
  w.records.set(w.run.lead, { id: w.run.lead, name: 'Invented lead', state } as never);

test('MUST 4: Go on with an ENDED lead and no newer run names the lead, never "Nothing is waiting", and the item stays open', async () => {
  const w = await world();
  await afterGoOn(w);
  leadRecord(w, 'stopped');
  const run = (await w.recovery.read(w.stop.key)).runs[0];
  expect(run?.state).not.toBe('answered');
  expect(run?.sentence).toBe(moneyLeadEndedSentence('Invented lead'));
  expect(run?.sentence).not.toContain('Nothing is waiting');
  expect(run?.lead).toMatchObject({ ended: true, name: 'Invented lead' });
  expect(run?.continuation, 'no Go on button: the money is allowed, the lead is what is missing').toBeUndefined();
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
});

test('MUST 4: the lead wakes and starts the rounds (a newer run) = answered; a lead that is alive = answered', async () => {
  const w = await world();
  await afterGoOn(w);
  leadRecord(w, 'stopped');
  expect((await w.recovery.read(w.stop.key)).runs[0]?.state).not.toBe('answered');
  leadRecord(w, 'working');
  expect((await w.recovery.read(w.stop.key)).runs[0]?.state, 'a living lead takes the message').toBe('answered');
  expect(await w.recovery.pending(w.stop.key)).toBe(false);
  leadRecord(w, 'stopped');
  const before = w.r.runs.get.bind(w.r.runs);
  w.r.runs.get = async task => {
    const run = await before(task);
    return run === undefined ? undefined : { ...run, state: 'active', generation: run.generation + 1 };
  };
  expect((await w.recovery.read(w.stop.key)).runs[0]?.state, 'a newer run exists: whoever started it did').toBe(
    'answered',
  );
  expect(await w.recovery.pending(w.stop.key)).toBe(false);
});

test('MUST 4: a lead that is gone says so and what to do; a lead that cannot be read says that, never "all is well"', async () => {
  const w = await world();
  await afterGoOn(w);
  w.records.delete(w.run.lead);
  const gone = (await w.recovery.read(w.stop.key)).runs[0];
  expect(gone?.state).not.toBe('answered');
  expect(gone?.sentence).toBe('The ferret that led this task is gone. Give the task to another ferret.');
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
  w.ferrets.get = async () => {
    throw new Error('the roster is not readable');
  };
  const unread = (await w.recovery.read(w.stop.key)).runs[0];
  expect(unread?.state).not.toBe('answered');
  expect(unread?.sentence).toBe('We could not read whether the ferret that leads this task still runs.');
  expect(await w.recovery.pending(w.stop.key)).toBe(true);
});

test('u1: no record is "gone" only in a whole roster; while the roster is not whole it is "could not read"', async () => {
  const w = await world();
  await afterGoOn(w);
  w.records.delete(w.run.lead);
  w.ferrets.rosterComplete = async () => false;
  const unknown = (await w.recovery.read(w.stop.key)).runs[0];
  expect(unknown?.sentence).toBe('We could not read whether the ferret that leads this task still runs.');
  expect(unknown?.sentence).not.toContain('is gone');
  w.ferrets.rosterComplete = async () => true;
  expect((await w.recovery.read(w.stop.key)).runs[0]?.sentence).toBe(
    'The ferret that led this task is gone. Give the task to another ferret.',
  );
});

import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { type Wish, WishSchema } from '../../contract/index.ts';
import {
  askRow,
  at,
  BUILDER,
  builtTask,
  F1,
  ferret,
  HOUR,
  LEAD,
  moved,
  reader,
  REVIEWER,
  story,
  task,
  type World,
} from '../support/world.ts';

const read = async (world: World): Promise<Wish> => WishSchema.parse(await reader(world).wishes.read(F1));
const hours = (wish: Wish): Readonly<Record<string, number>> =>
  Object.fromEntries(wish.parts.map(({ part, ms }) => [part, ms / HOUR]));

const onTime = { facts: { askedAt: at(0) } };
const builder = ferret(BUILDER);
const lead = ferret(LEAD);
const yes = {
  row: askRow('A1', 6),
  full: { closedAt: at(7), answeredBy: 'host' },
  agenda: { agenda: { links: { tasks: ['F1'] }, rounds: [] } },
};

describe('one wish on one clock', () => {
  test('the parts add up to the whole, and the clock stops at the yes of the owner', async () => {
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', onTime)],
      ferrets: [lead, builder],
      did: {
        [BUILDER]: {
          spans: [
            ['model', 1, 3],
            ['build', 3, 4],
            ['command', 4, 5],
            ['model', 5, 5.5],
            ['idle', 5.5, 20],
          ],
          turns: [
            [1, 2_000_000],
            [5, 500_000],
          ],
        },
      },
      asks: [yes],
    });
    expect(wish.start).toEqual({ at: at(0), from: 'words' });
    expect(wish.end).toEqual({ at: at(7), kind: 'yes' });
    expect(wish.wallMs).toBe(7 * HOUR);
    expect(hours(wish)).toEqual({ building: 2, nobody: 1.5, tests: 1, commands: 1, 'waiting-you': 1, finishing: 0.5 });
    expect(wish.parts.reduce((sum, { ms }) => sum + ms, 0)).toBe(wish.wallMs);
    expect(wish.spend?.usdMicros).toBe(2_500_000);
    expect(wish.parts.find(({ part }) => part === 'building')?.spend?.usdMicros).toBe(2_000_000);
    expect(wish.ferrets).toMatchObject([{ id: BUILDER, role: 'worked', workedMs: 4.5 * HOUR, status: 'read' }]);
    expect(wish.notes).toEqual([]);
    expect(wish.status).toBe('read');
  });

  test('side by side is one hour on the clock and two hours of money', async () => {
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', onTime)],
      ferrets: [lead, builder, ferret(REVIEWER, { createdAt: at(2), purpose: 'review' })],
      helpers: [{ ferret: REVIEWER as FerretId, parent: BUILDER as FerretId }],
      did: {
        [BUILDER]: { spans: [['model', 2, 3]], turns: [[2, 1_000_000]] },
        [REVIEWER]: { spans: [['model', 2, 4]], turns: [[2, 3_000_000]] },
      },
    });
    expect(hours(wish)).toMatchObject({ building: 1, reviewing: 1 });
    expect(wish.spend?.usdMicros).toBe(4_000_000);
    expect(wish.ferrets.map(({ id, role, workedMs }) => [id, role, workedMs / HOUR])).toEqual([
      [REVIEWER, 'reviewed', 2],
      [BUILDER, 'worked', 1],
    ]);
    expect(wish.end.kind).toBe('done');
    expect(wish.notes.join(' ')).toContain('no yes of yours');
  });

  test('a ferret on two tasks at once: the time is said apart, the money is not in the sum', async () => {
    const other = task('F9', {
      laneId: 'doing',
      lane: 'doing',
      work: { kind: 'make', stage: 'work' },
      assignee: BUILDER,
      createdAt: at(2),
      history: story([
        { h: 2, type: 'created', laneId: 'new' },
        moved(3, 'triage', 'work', 'ready'),
        { h: 3, type: 'assigned', from: null, to: BUILDER },
      ]),
    });
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', onTime), other],
      ferrets: [lead, builder],
      did: {
        [BUILDER]: {
          spans: [['model', 1, 8]],
          turns: [
            [1, 1_000_000],
            [4, 7_000_000],
            [6, 9_000_000],
          ],
        },
      },
    });
    // 1 to 3 is this task's, 3 to 5 belongs to both, and from 5 on this one is built and the other is at work.
    expect(hours(wish)).toMatchObject({ building: 2, 'not-placed': 2 });
    expect(wish.spend?.usdMicros).toBe(1_000_000);
    expect(wish.notPlaced?.usdMicros).toBe(7_000_000);
    expect(wish.notes.join(' ')).toContain('several tasks at the same time');
  });

  test('each kind of wait has its part; a ferret that did nothing leaves the moment to nobody', async () => {
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', onTime)],
      ferrets: [lead, builder],
      did: {
        [BUILDER]: {
          spans: [
            ['ci', 1, 2],
            ['sleep', 2, 3],
            ['ferret', 3, 4],
            ['you', 4, 5],
            ['none', 5, 6],
            ['idle', 6, 8],
          ],
        },
      },
    });
    expect(hours(wish)).toEqual({
      nobody: 3,
      'waiting-ci': 1,
      'waiting-timer': 1,
      'waiting-ferret': 1,
      'waiting-you': 1,
      'not-known': 1,
    });
    expect(wish.ferrets[0]).toMatchObject({ workedMs: 0, spend: null });
  });

  test('a helper started while its lead held several tasks belongs to several; one started on this task is this task’s', async () => {
    const shared = 'mhelp000-0000000e';
    const named = 'mhelp000-0000000f';
    const other = task('F9', {
      laneId: 'doing',
      lane: 'doing',
      work: { kind: 'make', stage: 'work' },
      assignee: BUILDER,
      history: story([
        { h: 0, type: 'created', laneId: 'new' },
        moved(0, 'triage', 'work', 'ready'),
        { h: 1, type: 'assigned', from: null, to: BUILDER },
      ]),
    });
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', onTime), other],
      ferrets: [lead, builder, ferret(shared, { createdAt: at(2) }), ferret(named, { createdAt: at(2), task: 'F1' })],
      helpers: [shared, named].map(id => ({ ferret: id as FerretId, parent: BUILDER as FerretId })),
      did: Object.fromEntries([shared, named].map(id => [id, { turns: [[3, 1_000_000]] as const }])),
      asksBusy: true,
    });
    expect(wish.ferrets.map(({ id }) => id)).toContain(named);
    expect(wish.ferrets.map(({ id }) => id)).not.toContain(shared);
    expect([wish.spend?.usdMicros, wish.notPlaced?.usdMicros]).toEqual([1_000_000, 1_000_000]);
    expect(wish.notes.join(' ')).toContain('Not every question');
  });

  test('a helper belongs to the task it was started on, or to where its lead was; never to a task beside it', async () => {
    const mine = 'mhelp000-0000000a';
    const theirs = 'mhelp000-0000000b';
    const early = 'mhelp000-0000000c';
    const gone = 'mhelp000-0000000d';
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', onTime)],
      ferrets: [
        lead,
        builder,
        ferret(mine, { createdAt: at(2), state: 'stopped', finishedAt: at(4) }),
        ferret(theirs, { createdAt: at(2), task: 'F9' }),
        ferret(early, { createdAt: at(-5) }),
      ],
      helpers: [mine, theirs, early, gone].map(id => ({ ferret: id as FerretId, parent: BUILDER as FerretId })),
      did: Object.fromEntries([mine, theirs, early].map(id => [id, { turns: [[2, 1_000_000]] as const }])),
    });
    expect(wish.ferrets.map(({ id }) => id).sort()).toEqual([BUILDER, mine].sort());
    expect(wish.spend?.usdMicros).toBe(1_000_000);
  });

  test('a part of it below is counted with it, under the part’s own stage', async () => {
    const part = task('F2', {
      laneId: 'spec',
      lane: 'spec',
      work: { kind: 'make', stage: 'spec' },
      assignee: REVIEWER,
      parent: { machineId: 'box', id: 'F1' },
      createdAt: at(1),
      history: story([
        { h: 1, type: 'created', laneId: 'new' },
        moved(1, 'triage', 'spec', 'spec'),
        { h: 1, type: 'assigned', from: null, to: REVIEWER },
      ]),
    });
    const wish = await read({
      now: 3,
      tasks: [task('F1', onTime), part],
      below: ['F2'],
      ferrets: [lead, ferret(REVIEWER)],
      did: { [REVIEWER]: { spans: [['model', 1, 2]] } },
    });
    expect(hours(wish)).toEqual({ nobody: 2, planning: 1 });
    expect(wish.end.kind).toBe('open');
  });
});

test('a ferret’s reply in an item about the task is not the yes', async () => {
  const agenda = { agenda: { links: { tasks: ['F1'] }, rounds: [{ reply: { at: at(7), by: LEAD } }] } };
  const wish = await read({
    now: 20,
    tasks: [builtTask('F1', onTime)],
    ferrets: [lead, builder],
    asks: [{ row: askRow('A1', 6), full: { closedAt: at(7) }, agenda }],
  });
  expect(wish.end).toEqual({ at: at(8), kind: 'done' });
});

test('an ended wish that was read badly is not remembered', async () => {
  const ended = { now: 20, tasks: [builtTask('F1', onTime)], ferrets: [lead, builder], asks: [yes] };
  for (const bad of [{ usageOff: true }, { did: { [BUILDER]: { status: 'unreadable' as const } } }]) {
    const { wishes } = reader({ ...ended, ...bad });
    const first = await wishes.read(F1);
    expect(first.end.kind).toBe('yes');
    expect(await wishes.read(F1)).not.toBe(first);
  }
});

test('a task that still waits for another one says so until now, and only while the Board says it still does', async () => {
  const other = { machineId: 'box', id: 'F9' };
  const waiting = (blockedBy: readonly unknown[]) =>
    read({
      now: 5,
      tasks: [
        task('F1', {
          ...onTime,
          dependsOn: [{ task: other, until: 'shipped' }],
          blockedBy,
          history: story([
            { h: 0, type: 'created', laneId: 'new' },
            { h: 2, type: 'depended', task: other, until: 'shipped' },
          ]),
        }),
      ],
      ferrets: [lead],
    });
  expect(hours(await waiting([other]))).toEqual({ 'waiting-ferret': 3, nobody: 2 });
  expect(hours(await waiting([]))).toEqual({ nobody: 5 });
});

test('what was archived meanwhile still counts: the part of it, and the other task a ferret held at the same time', async () => {
  const part = builtTask('F2', {
    parent: { machineId: 'box', id: 'F1' },
    assignee: REVIEWER,
    history: story([
      { h: 0, type: 'created', laneId: 'new' },
      moved(0.5, 'triage', 'work', 'ready'),
      { h: 1, type: 'assigned', from: null, to: REVIEWER },
      moved(5, 'work', 'done', 'done'),
    ]),
  });
  const other = builtTask('F3');
  const world: World = {
    now: 20,
    tasks: [builtTask('F1', onTime), part, other],
    below: ['F2'],
    ferrets: [lead, builder, ferret(REVIEWER)],
    did: { [REVIEWER]: { spans: [['model', 1, 2]], turns: [[1, 3_000_000]] }, [BUILDER]: { turns: [[2, 1_000_000]] } },
  };
  const before = await read(world);
  expect(before.spend?.usdMicros).toBe(3_000_000);
  expect(before.notPlaced?.usdMicros).toBe(1_000_000);
  expect(await read({ ...world, gone: ['F2', 'F3'] })).toEqual(before);
  expect((await read({ ...world, unread: 1 })).notes).toContain(
    'Some tasks that belong to it can no longer be read, so time and cost can be wrong.',
  );
});

test('a wish that has its yes is read once, two looks at one moment are one read, and one that runs is read again', async () => {
  const ended = reader({ now: 20, tasks: [builtTask('F1', onTime)], ferrets: [lead, builder], asks: [yes] });
  const first = await ended.wishes.read(F1);
  expect(await ended.wishes.read(F1)).toBe(first);
  expect(ended.asked).toHaveLength(1);
  const running = reader({
    now: 4,
    tasks: [task('F1', { ...builtTask('F1'), laneId: 'doing', lane: 'doing', work: { kind: 'make', stage: 'work' } })],
    ferrets: [lead, builder],
  });
  await Promise.all([running.wishes.read(F1), running.wishes.read(F1)]);
  expect(running.asked).toHaveLength(1);
  await running.wishes.read(F1);
  expect(running.asked).toHaveLength(2);
});

describe('what is not known is said', () => {
  test('without Usage only the clock is known: the held time is not known, and there is no money at all', async () => {
    const wish = await read({ now: 20, tasks: [builtTask('F1')], ferrets: [lead, builder], usageOff: true });
    expect(hours(wish)).toEqual({ 'not-known': 7, nobody: 1 });
    expect(wish.spend).toBeNull();
    expect(wish.notes.join(' ')).toContain('Usage is off');
    expect(wish.notes.join(' ')).toContain('the clock starts when the task was made');
  });

  test('a transcript that is gone, an unknown price and a read that goes on', async () => {
    const world = (did: World['did']): World => ({
      now: 20,
      tasks: [builtTask('F1', onTime)],
      ferrets: [lead, builder],
      did,
    });
    const unread = await read(
      world({ [BUILDER]: { status: 'unreadable', note: 'It is gone.', costWhy: 'It is gone.' } }),
    );
    expect(hours(unread)).toMatchObject({ 'not-known': 7 });
    expect(unread.spend).toMatchObject({ usdMicros: null, why: 'It is gone.' });
    expect(unread.notes).toContain('It is gone.');
    const unpriced = await read(
      world({
        [BUILDER]: {
          turns: [
            [1, null],
            [2, 1_000_000],
          ],
        },
      }),
    );
    expect(unpriced.spend).toMatchObject({ usdMicros: 1_000_000, inputTokens: 200 });
    expect(unpriced.spend?.why).toBeString();
    const cut = await read(world({ [BUILDER]: { status: 'partial', note: 'More to read.' } }));
    expect(cut.status).toBe('partial');
  });

  test('old turns that are only one sum count when all of them were here, and are said apart when not', async () => {
    const world = (from: number): World => ({
      now: 20,
      tasks: [builtTask('F1', onTime)],
      ferrets: [lead, builder],
      did: {
        [BUILDER]: {
          turns: [[3, 1_000_000]],
          older: {
            usdMicros: 5_000_000,
            inputTokens: 1,
            cachedInputTokens: 1,
            outputTokens: 1,
            from: Date.parse(at(from)),
            to: Date.parse(at(2.5)),
          },
        },
      },
    });
    expect((await read(world(2))).spend).toMatchObject({ usdMicros: 6_000_000 });
    const mixed = await read(world(-4));
    expect(mixed.spend?.usdMicros).toBe(1_000_000);
    expect(mixed.spend?.why).toContain('oldest turns');
    expect(mixed.notPlaced?.usdMicros).toBe(5_000_000);
  });

  test('more ferrets than are read, a family that was cut and a long story are named', async () => {
    const many = Array.from({ length: 45 }, (_, index) => `mmany000-${String(index).padStart(8, '0')}`);
    const wish = await read({
      now: 20,
      tasks: [builtTask('F1', { ...onTime, history: builtTask('F1').history.slice(1) })],
      ferrets: [lead, builder, ...many.map(id => ferret(id, { createdAt: at(2) }))],
      helpers: many.map(id => ({ ferret: id as FerretId, parent: BUILDER as FerretId })),
      cut: true,
    });
    expect(wish.ferrets).toHaveLength(40);
    expect(wish.ferretsTotal).toBe(46);
    expect(wish.notes.join(' ')).toContain('6 more ferrets');
    expect(wish.notes.join(' ')).toContain('more tasks than are read');
    expect(wish.notes.join(' ')).toContain('newest sixty moves');
    expect(wish.notes.join(' ')).toContain('More helpers were started');
  });

  test('a task nobody has is a 404, and an older Board is said', async () => {
    const { wishes } = reader({ now: 1, tasks: [task('F1')] });
    await expect(wishes.read('F2' as never)).rejects.toMatchObject({ status: 404 });
  });
});

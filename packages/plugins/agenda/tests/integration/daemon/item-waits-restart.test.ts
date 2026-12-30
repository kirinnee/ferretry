import { describe, expect, test } from 'bun:test';
import type { AskFull } from '@ferretry/core-asks/contract/v2';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { WAITS } from '../../../contract/index.ts';
import type { BoardTaskFacts } from '../../../contract/others.ts';
import { StateWaitsStore } from '../../../daemon/adapters/state-stores.ts';
import { boardWaits, ferretWaits } from '../../../daemon/adapters/wait-sources.ts';
import { ItemWaits } from '../../../daemon/lib/waits.ts';

/** A wait over the agenda's own state folder: the computer is stopped and started while an item waits, and nothing is lost by it. */
const START = '2027-03-01T17:00:00.000Z';
const LAST = '2027-03-08T17:00:00.000Z';

function computer(
  folder = new MemoryStateFolder(),
  stage = { is: 'building' },
  item = { until: undefined as string | undefined },
) {
  const back: string[] = [];
  const store = new StateWaitsStore(folder.port([WAITS]));
  const waits = new ItemWaits({
    store,
    sources: [
      boardWaits(() => ({
        card: async id => ({
          id,
          title: 'Water the garden',
          dropped: null,
          work: { stage: stage.is },
          links: { prs: [] },
        }),
      })),
    ],
    show: async id =>
      ({
        id,
        type: 'agenda',
        state: 'open',
        about: { kind: 'task', ref: 'F12' },
        ...(item.until === undefined ? {} : { snoozedUntil: item.until }),
      }) as unknown as AskFull,
    bringBack: async ask => {
      back.push(ask.id);
      item.until = undefined;
    },
    now: () => START,
    warn: () => undefined,
  });
  return { folder, stage, item, waits, store, back };
}

describe('an item that waits while the computer is off', () => {
  test('its task is done in the meantime: the started computer brings it back, once, and still says why after one more start', async () => {
    const before = computer();
    await before.waits.put('A1', { kind: 'task-done', ref: 'F12' }, LAST, []);
    before.item.until = LAST;
    await before.waits.look();
    before.stage.is = 'done';

    const after = computer(before.folder, before.stage, before.item);
    expect((await after.waits.list()).waits.map(each => each.on.words)).toEqual(['“Water the garden” is done']);
    await after.waits.look();
    await after.waits.look();
    expect(after.back).toEqual(['A1']);

    const again = computer(before.folder, before.stage, before.item);
    await again.waits.look();
    expect(again.back).toEqual([]);
    expect(await again.waits.list()).toMatchObject({
      waits: [],
      backs: [{ ask: 'A1', said: 'Back: “Water the garden” is done.' }],
    });
  });

  test('stopped in the middle of a write, the wait stands as it was', async () => {
    const before = computer();
    await before.waits.put('A1', { kind: 'task-done', ref: 'F12' }, LAST, []);
    before.item.until = LAST;
    before.stage.is = 'done';
    before.folder.armCrash();
    await before.waits.look();
    before.folder.revive();

    const after = computer(before.folder, before.stage, before.item);
    await after.waits.look();
    expect(after.back).toEqual(['A1']);
    expect((await after.waits.list()).waits).toEqual([]);
  });
});

/** What the two sources say of a task, a pull request and a ferret in every state those can be in. */
const PULL_41 = 'https://github.com/octo/garden/pull/41';
const PULL_42 = 'https://github.com/octo/garden/pull/42';
type Pull = BoardTaskFacts['links']['prs'][number]['state'];
const task = (id: string, over: { title?: string; stage?: string; dropped?: unknown; pull?: Pull } = {}) => ({
  id,
  title: over.title ?? 'Water the garden',
  dropped: over.dropped ?? null,
  work: { stage: over.stage ?? 'building' },
  links: {
    prs: [
      { url: PULL_41, number: 41, state: over.pull ?? 'open' },
      { url: PULL_42, number: 42, state: 'merged' as const },
    ],
  },
});
const board = (...cards: readonly ReturnType<typeof task>[]) =>
  boardWaits(() => ({ card: async id => cards.find(each => each.id === id) }));

describe('a task and its pull request', () => {
  const DONE = { kind: 'task-done', ref: 'F12' } as const;
  const MERGED = { kind: 'pull-merged', ref: `F12 ${PULL_41}` } as const;

  test('one open task is offered in short words, with its open pull request', async () => {
    expect(await board(task('F12')).offers({ tasks: ['F12', 'F99'] })).toEqual([
      { kind: 'task-done', ref: 'F12', words: '“Water the garden” is done', short: 'its task is done' },
      { kind: 'pull-merged', ref: `F12 ${PULL_41}`, words: 'pull request 41 is merged', short: 'PR 41 is merged' },
    ]);
  });

  test('several are told apart, a long title is cut, and what is done or over is not offered', async () => {
    const offers = await board(
      task('F12', { title: 'Water the garden every morning before the sun stands over the wall', pull: 'closed' }),
      task('F13', { pull: 'unknown' }),
      task('F14', { stage: 'done' }),
      task('F15', { stage: 'failed' }),
      task('F16', { dropped: { at: START } }),
    ).offers({ tasks: ['F12', 'F13', 'F14', 'F15', 'F16'] });
    expect(offers.map(each => [each.ref, each.words, each.short])).toEqual([
      ['F12', '“Water the garden every morning before the sun s…” is done', '&F12 is done'],
      ['F13', '“Water the garden” is done', '&F13 is done'],
    ]);
  });

  test('a task: not yet, done, ended without being done, or not there', async () => {
    const look = (...cards: readonly ReturnType<typeof task>[]) => board(...cards).look(DONE, START);
    expect(await look(task('F12'))).toEqual({ seen: 'not-yet' });
    expect(await look(task('F12', { stage: 'done' }))).toEqual({ seen: 'yes', said: '“Water the garden” is done.' });
    for (const over of [{ stage: 'superseded' }, { dropped: { at: START }, stage: 'done' }])
      expect(await look(task('F12', over))).toEqual({
        seen: 'never',
        said: '“Water the garden” was ended without being done.',
      });
    expect(await look()).toBeUndefined();
  });

  test('a pull request: open, merged, closed, not read yet, or no longer named by its task', async () => {
    const look = (pull: Pull) => board(task('F12', { pull })).look(MERGED, START);
    expect(await look('open')).toEqual({ seen: 'not-yet' });
    expect(await look('merged')).toEqual({ seen: 'yes', said: 'pull request 41 was merged.' });
    expect(await look('closed')).toEqual({ seen: 'never', said: 'pull request 41 was closed without a merge.' });
    expect(await look('unknown')).toBeUndefined();
    expect(await board(task('F12')).look({ kind: 'pull-merged', ref: 'F12 https://x.test/9' }, START)).toBeUndefined();
  });

  test('no Board, a Board that throws, and a wait that is not its own', async () => {
    const off = boardWaits(() => undefined);
    expect(await off.offers({ tasks: ['F12'] })).toEqual([]);
    expect(await off.look(DONE, START)).toBeUndefined();
    expect(await board(task('F12')).look({ kind: 'ferret-rests', ref: 'f1' }, START)).toBeUndefined();
    const broken = boardWaits(() => ({ card: () => Promise.reject(new Error('the store is busy')) }));
    await expect(broken.look(DONE, START)).rejects.toThrow('the store is busy');
  });
});

describe('a ferret', () => {
  const RESTS = { kind: 'ferret-rests', ref: 'f1' } as const;
  const AT = '2027-03-01T16:00:00.000Z';
  const ferrets = (found: { name?: string; state: string; stateAt?: string } | undefined, purged?: boolean) =>
    ferretWaits({
      get: async (id: string) =>
        id === 'f1' && found !== undefined ? { id, name: 'Tal', stateAt: AT, ...found } : undefined,
      ...(purged === undefined ? {} : { purgeDone: async () => purged }),
    } as unknown as Pick<FerretsApi, 'get' | 'purgeDone'>);

  test('is offered only while it works', async () => {
    expect(await ferrets({ state: 'working' }).offers({ ferret: 'f1', tasks: [] })).toEqual([
      { kind: 'ferret-rests', ref: 'f1', words: 'Tal has finished or needs you', short: 'its ferret rests' },
    ]);
    const nameless = await ferrets({ state: 'working', name: undefined }).offers({ ferret: 'f1', tasks: [] });
    expect(nameless.map(each => each.words)).toEqual(['the ferret has finished or needs you']);
    expect(await ferrets({ state: 'idle' }).offers({ ferret: 'f1', tasks: [] })).toEqual([]);
    expect(await ferrets(undefined).offers({ ferret: 'f1', tasks: [] })).toEqual([]);
    expect(await ferrets({ state: 'working' }).offers({ tasks: [] })).toEqual([]);
  });

  test('still works, rests, worked again meanwhile, or has stopped', async () => {
    const look = (state: string, stateAt = AT) => ferrets({ state, stateAt }).look(RESTS, START);
    expect(await look('working')).toEqual({ seen: 'not-yet' });
    expect(await look('idle')).toEqual({ seen: 'yes', said: 'Tal has finished or needs you.' });
    expect(await look('working', LAST)).toEqual({ seen: 'yes', said: 'Tal has finished or needs you.' });
    expect(await look('stopped')).toEqual({ seen: 'yes', said: 'Tal has stopped.' });
    expect(await ferrets({ state: 'stopped', name: undefined }).look(RESTS, START)).toEqual({
      seen: 'yes',
      said: 'the ferret has stopped.',
    });
  });

  test('not there: deleted is an end, anything else is not known; a task is not its matter', async () => {
    expect(await ferrets(undefined, true).look(RESTS, START)).toEqual({
      seen: 'never',
      said: 'the ferret was deleted.',
    });
    expect(await ferrets(undefined, false).look(RESTS, START)).toBeUndefined();
    expect(await ferrets(undefined).look(RESTS, START)).toBeUndefined();
    expect(await ferrets({ state: 'idle' }).look({ kind: 'task-done', ref: 'F12' }, START)).toBeUndefined();
  });
});

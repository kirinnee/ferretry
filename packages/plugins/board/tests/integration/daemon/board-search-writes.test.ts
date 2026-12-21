/**
 * C65 E22 fix 12 (holistic 1): a board write starts the task index job, so the NEXT search finds what was written.
 * Every task here is written through the board's REAL write path (the daemon half's routes, retention and hooks on the test host), and the
 * only thing a test awaits after a write is the index job the board started itself (`settled()`): no test kicks it, and no test indexes by
 * hand. The suite therefore sees the class "a write marks the task and nothing runs the job".
 */
import { describe, expect, test } from 'bun:test';
import { deadlineIn } from '@ferretry/std';
import type { WorkSourceAnswer } from '@ferretry/plugin-conversation/contract';
import type { BoardWorkSource } from '../../../daemon/adapters/work-source.ts';
import { as, boot, makeTask } from './harness.ts';

type World = Awaited<ReturnType<typeof boot>>;

const sourceOf = (world: World): BoardWorkSource => {
  const found = world.contribution('search.sources') as readonly { id: string; item: BoardWorkSource }[];
  const board = found.find(entry => entry.id === 'board');
  if (board === undefined) throw new Error('the board offers no work source');
  return board.item;
};

/** What the next search answers, in the words of the tasks it found. A search that is not a plain answer fails the test. */
const search = async (world: World, q: string, state: 'open' | 'closed' | 'all' = 'all'): Promise<string[]> => {
  const source = sourceOf(world);
  if (source.search === undefined) throw new Error('the board work source has no indexed search');
  const answer: WorkSourceAnswer = await source.search({ q, state, limit: 10, deadline: deadlineIn(10_000) });
  expect(answer.building).toBeUndefined();
  expect(answer.partial).toBe(false);
  return answer.works.map(entry => entry.work.identity.title ?? '');
};

/** The plugin starts: the board's start-up job takes the first index (and any mark left from before). Nothing after this kicks the job but a write. */
const started = async (world: World): Promise<void> => {
  const job = world.jobs.get('board-search-index');
  expect(job).toBeDefined();
  await job?.run(new AbortController().signal);
  await sourceOf(world).settled();
};

const move = async (world: World, id: string, to: string) =>
  await world.host.request('POST', `/v1/board/tasks/${id}`, {
    body: { action: 'move', to, reason: 'for the test' },
    headers: as('owner'),
  });

describe('a board write starts the index job (no search and no test kick in between)', () => {
  test('creating a task: the next search finds it by its words', async () => {
    const world = await boot();
    await started(world);
    expect(await search(world, 'marigold')).toEqual([]);

    await makeTask(world.host, { title: 'Marigold plan' });
    await sourceOf(world).settled();

    expect(await search(world, 'marigold')).toEqual(['Marigold plan']);
  });

  test('retitling a task: the next search finds it by its NEW words and no longer by the old', async () => {
    const world = await boot();
    await started(world);
    const made = await makeTask(world.host, { title: 'Marigold plan' });
    await sourceOf(world).settled();
    expect(await search(world, 'marigold')).toEqual(['Marigold plan']);

    const edited = await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'edit', title: 'Quokka plan' },
      headers: as('owner'),
    });
    expect(edited.status).toBe(200);
    await sourceOf(world).settled();

    expect(await search(world, 'quokka')).toEqual(['Quokka plan']);
    expect(await search(world, 'marigold')).toEqual([]);
  });

  test('closing then reopening a task: the next search finds it in the state it is in now', async () => {
    const world = await boot();
    await started(world);
    const made = await makeTask(world.host, { title: 'Quokka plan' });
    await sourceOf(world).settled();
    expect(await search(world, 'quokka', 'open')).toEqual(['Quokka plan']);
    expect(await search(world, 'quokka', 'closed')).toEqual([]);

    expect((await move(world, made.id, 'doing')).status).toBe(200);
    expect((await move(world, made.id, 'closed')).status).toBe(200);
    await sourceOf(world).settled();
    expect(await search(world, 'quokka', 'closed')).toEqual(['Quokka plan']);
    expect(await search(world, 'quokka', 'open')).toEqual([]);

    const reopened = await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'reopen', to: 'doing', reason: 'for the test', ask: { text: 'Do it again.', source: 'owner' } },
      headers: as('owner'),
    });
    expect(reopened.status).toBe(200);
    await sourceOf(world).settled();
    expect(await search(world, 'quokka', 'open')).toEqual(['Quokka plan']);
    expect(await search(world, 'quokka', 'closed')).toEqual([]);
  });

  test('a note on a task: the next search finds the task by the note', async () => {
    const world = await boot();
    await started(world);
    const made = await makeTask(world.host, { title: 'Badge colour' });
    await sourceOf(world).settled();

    await world.host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'note', text: 'The kookaburra is the cause.' },
      headers: as('owner'),
    });
    await sourceOf(world).settled();

    expect(await search(world, 'kookaburra')).toEqual(['Badge colour']);
  });

  test("a task's archive by retention: the next search no longer finds the archived task", async () => {
    const world = await boot();
    await started(world);
    const made = await makeTask(world.host, { title: 'Quokka plan' });
    await move(world, made.id, 'doing');
    await move(world, made.id, 'closed');
    await sourceOf(world).settled();
    expect(await search(world, 'quokka')).toEqual(['Quokka plan']);

    expect(await world.host.retention.archive('task', made.id)).toEqual({ done: true });
    await sourceOf(world).settled();

    expect(await search(world, 'quokka')).toEqual([]);
  });

  test('an archive of a task that is not closed writes nothing and starts nothing', async () => {
    const world = await boot();
    await started(world);
    const made = await makeTask(world.host, { title: 'Quokka plan' });
    await sourceOf(world).settled();

    expect(await world.host.retention.archive('task', made.id)).toMatchObject({ done: false, why: 'refused' });
    await sourceOf(world).settled();

    expect(await search(world, 'quokka')).toEqual(['Quokka plan']);
  });
});

describe("a ferret's archive", () => {});

describe('the plugin starts with marks left from before (no write, no search)', () => {});

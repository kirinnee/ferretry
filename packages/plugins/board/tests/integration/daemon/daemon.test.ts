import { describe, expect, test } from 'bun:test';
import { sourceKey } from '@ferretry/core-asks/contract/testing';
import type { AskAnswer } from '@ferretry/core-asks/contract';
import { as, boot, makeTask, NEW_TASK } from './harness.ts';

describe('board daemon half', () => {
  test('the owner makes a card and the board lists it', async () => {
    const { host } = await boot();
    const made = await makeTask(host);
    const task = made;
    expect(task.id).toMatch(/^F[1-9][0-9]*$/);

    const board = await host.request('GET', '/v1/board', { headers: as('owner') });
    expect(board.status).toBe(200);
    expect(board.json<{ tasks: { id: string }[] }>().tasks.map(each => each.id)).toContain(task.id);

    const one = await host.request('GET', `/v1/board/tasks/${task.id}`, { headers: as('owner') });
    expect(one.json<{ task: { title: string } }>().task.title).toBe('Badge colour');
  });

  test('O18 the former /v1/board/cards paths answer exactly as the /v1/board/tasks paths do: one handler', async () => {
    const { host } = await boot();
    const owner = { headers: as('owner') };
    const made = await host.request('POST', '/v1/board/cards', { body: NEW_TASK, ...owner });
    expect(made.status).toBe(200);
    const id = made.json<{ task: { id: string } }>().task.id;

    const bothBoards = [
      await host.request('GET', '/v1/board/tasks', owner),
      await host.request('GET', '/v1/board/cards', owner),
    ];
    expect(bothBoards.map(each => each.status)).toEqual([200, 200]);
    expect(bothBoards[1]?.body).toBe(bothBoards[0]?.body ?? '');
    expect(bothBoards[0]?.json<{ tasks: { id: string }[] }>().tasks.map(each => each.id)).toContain(id);

    const oneByNew = await host.request('GET', `/v1/board/tasks/${id}`, owner);
    const oneByOld = await host.request('GET', `/v1/board/cards/${id}`, owner);
    expect([oneByNew.status, oneByOld.status]).toEqual([200, 200]);
    expect(oneByOld.body).toBe(oneByNew.body);
    expect(oneByOld.json<{ task: { id: string }; card?: unknown }>().card).toBeUndefined();

    const note = { body: { action: 'note', text: 'seen both ways' }, ...owner };
    const viaOld = await host.request('POST', `/v1/board/cards/${id}`, note);
    const viaNew = await host.request('POST', `/v1/board/tasks/${id}`, note);
    expect([viaOld.status, viaNew.status]).toEqual([200, 200]);
    expect(viaNew.json<{ task: { history: unknown[] } }>().task.history.length).toBe(
      viaOld.json<{ task: { history: unknown[] } }>().task.history.length + 1,
    );

    const gone = [
      await host.request('GET', '/v1/board/tasks/F999', owner),
      await host.request('GET', '/v1/board/cards/F999', owner),
    ];
    expect(gone.map(each => each.status)).toEqual([404, 404]);
    expect(gone[1]?.body).toBe(gone[0]?.body ?? '');
  });

  test('ids are never reused: the second card is a new number', async () => {
    const { host } = await boot();
    const first = await makeTask(host);
    const second = await makeTask(host);
    expect(first.id).not.toBe(second.id);
  });

  test('a card is a row of board.sqlite, format first', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host);
    expect((await store.get(made.id as never))?.format).toBe(1);
  });

  test('a body that is not a card is a 400 and writes nothing', async () => {
    const { host } = await boot();
    const refused = await host.request('POST', '/v1/board/tasks', { body: { kind: 'nope' }, headers: as('owner') });
    expect(refused.status).toBe(400);
    expect(refused.json<{ code: string }>().code).toBe('invalid');
  });

  test('an unknown card is a 404', async () => {
    const { host } = await boot();
    const missing = await host.request('GET', '/v1/board/tasks/F999', { headers: as('owner') });
    expect(missing.status).toBe(404);
  });

  test('a card id that is not an id is a 400', async () => {
    const { host } = await boot();
    const refused = await host.request('GET', '/v1/board/tasks/nonsense', { headers: as('owner') });
    expect(refused.status).toBe(400);
  });

  test('the task_progress tool writes the parts it names and keeps the rest; card_progress is its old name, on the same handler', async () => {
    const { host } = await boot();
    const made = await makeTask(host, { assignee: 'f1' });
    const id = made.id;
    const first = await host.tool('task_progress', { task: id, now: 'writing it', next: 'test it' });
    const second = await host.tool('card_progress', { card: id, doneSoFar: 'wrote it' });
    expect(first.isError).not.toBe(true);
    expect(second.isError).not.toBe(true);
    expect(first.text).toBe(`${id} progress written`);
    const read = await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') });
    expect(
      read.json<{ task: { progress?: { now: string; doneSoFar: string; next: string } } }>().task.progress,
    ).toEqual({ now: 'writing it', doneSoFar: 'wrote it', next: 'test it' });
    const neither = await host.tool('task_progress', { now: 'no id' });
    expect(neither.isError).toBe(true);
  });

  test('the card_progress tool writes the parts it names and keeps the rest', async () => {
    const { host } = await boot();
    const made = await makeTask(host, { assignee: 'f1' });
    const id = made.id;
    const first = await host.tool('card_progress', { card: id, now: 'writing it', next: 'test it' });
    const second = await host.tool('card_progress', { card: id, doneSoFar: 'wrote it' });
    expect(first.isError).not.toBe(true);
    expect(second.isError).not.toBe(true);
    const read = await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') });
    expect(
      read.json<{ task: { progress?: { now: string; doneSoFar: string; next: string } } }>().task.progress,
    ).toEqual({
      now: 'writing it',
      doneSoFar: 'wrote it',
      next: 'test it',
    });
  });

  test('a board is off until the owner switches it, and only the owner switches it', async () => {
    const { host } = await boot();
    const read = await host.request('GET', '/v1/board/projects/unfiled/switch', { headers: as('owner') });
    expect(read.json<{ on: boolean; setBy: string }>()).toMatchObject({ on: false, setBy: 'default' });

    const byFerret = await host.request('PUT', '/v1/board/projects/unfiled/switch', {
      body: { on: true },
      headers: as('ferret:f1'),
    });
    expect(byFerret.status).toBe(403);
    expect(byFerret.json<{ code: string }>().code).toBe('owner-only');

    const byOwner = await host.request('PUT', '/v1/board/projects/unfiled/switch', {
      body: { on: true },
      headers: as('owner'),
    });
    expect(byOwner.json<{ on: boolean; setBy: string }>()).toMatchObject({ on: true, setBy: 'owner' });
  });

  test('the Unfiled board has lanes, and a project that does not exist has none', async () => {
    const { host } = await boot();
    const lanes = await host.request('GET', '/v1/board/projects/unfiled/lanes', { headers: as('owner') });
    expect(lanes.status).toBe(200);
    const unknown = await host.request('GET', '/v1/board/projects/6f2c2f1e-0000-4000-8000-000000000000/lanes', {
      headers: as('owner'),
    });
    expect(unknown.status).toBe(404);
  });

  test('#1552 a card that reaches a gate lane raises ONE obligation through Asks, source card; a second write raises no more; leaving withdraws it', async () => {
    const { asks, host } = await boot();
    const made = await makeTask(host, { howToTest: 'Open the badge and look at its colour.' });
    const move = async (to: string) =>
      await host.request('POST', `/v1/board/tasks/${made.id}`, {
        body: { action: 'move', to, reason: 'for the test' },
        headers: as('owner'),
      });
    const toTest = await move('doing');
    expect(toTest.status).toBe(200);
    expect((await move('to-test')).status).toBe(200);
    await host.settle();
    const open = await asks.open({ source: sourceKey('card') });
    expect(open).toHaveLength(1);
    expect(open[0]?.entry.startsWith(`gate:${made.id}:to-test:`)).toBe(true);
    expect(open[0]?.kind).toBe('choice');

    // Another write of the same task, still at the gate, asks nothing new.
    await host.request('POST', `/v1/board/tasks/${made.id}`, {
      body: { action: 'note', text: 'still here' },
      headers: as('owner'),
    });
    await host.settle();
    expect(await asks.open({ source: sourceKey('card') })).toHaveLength(1);

    // The owner moving it on the board takes the question back, quietly.
    expect((await move('doing')).status).toBe(200);
    await host.settle();
    expect(await asks.open({ source: sourceKey('card') })).toHaveLength(0);
  });

  test('#1552 the owner Done moves the card FIRST (the source apply), and the same answer applied twice moves nothing more', async () => {
    const { asks, host, apply } = await boot();
    const made = await makeTask(host, { howToTest: 'Open the badge and look at its colour.' });
    const move = async (to: string) =>
      await host.request('POST', `/v1/board/tasks/${made.id}`, {
        body: { action: 'move', to, reason: 'for the test' },
        headers: as('owner'),
      });
    await move('doing');
    await move('to-test');
    await host.settle();
    const [ask] = await asks.open({ source: sourceKey('card') });
    if (ask === undefined) throw new Error('no ask was raised');
    const answer = (id: string, choice: string, text?: string): AskAnswer =>
      ({
        id,
        ferret: ask.ferret,
        ask: ask.id,
        source: 'card',
        entry: ask.entry,
        effect: 'choose',
        choice,
        ...(text === undefined ? {} : { text }),
        by: { kind: 'host' },
        at: '2026-11-07T09:00:00.000Z',
      }) as unknown as AskAnswer;

    expect(await apply(answer('an_000000000000000000000001', 'Done'))).toBe('applied');
    const after = await host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') });
    expect(after.json<{ task: { laneId: string } }>().task.laneId).toBe('closed');
    const history = after.json<{ task: { history: { type: string }[] } }>().task.history.length;

    // A replay of the same answer finds the task gone from that gate: nothing moves, nothing is written.
    await apply(answer('an_000000000000000000000001', 'Done'));
    const again = await host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') });
    expect(again.json<{ task: { history: unknown[] } }>().task.history.length).toBe(history);
  });

  test('#1552 an answer to a gate the card has left is refused in words, and the card is not moved', async () => {
    const { asks, host, apply } = await boot();
    const made = await makeTask(host, { howToTest: 'Open the badge and look at its colour.' });
    const move = async (to: string) =>
      await host.request('POST', `/v1/board/tasks/${made.id}`, {
        body: { action: 'move', to, reason: 'for the test' },
        headers: as('owner'),
      });
    await move('doing');
    await move('to-test');
    await host.settle();
    const [ask] = await asks.open({ source: sourceKey('card') });
    if (ask === undefined) throw new Error('no ask was raised');
    await move('doing');
    const refused = await apply({
      id: 'an_000000000000000000000002',
      ferret: ask.ferret,
      ask: ask.id,
      source: 'card',
      entry: ask.entry,
      effect: 'choose',
      choice: 'Done',
      by: { kind: 'host' },
      at: '2026-11-07T09:00:00.000Z',
    } as unknown as AskAnswer);
    expect(refused).toMatchObject({ refused: expect.stringContaining('no longer at that question') });
    const read = await host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') });
    expect(read.json<{ task: { laneId: string } }>().task.laneId).toBe('doing');
  });

  test('a card survives a restart, and a damaged task row is quarantined: listed, never served, never overwritten', async () => {
    const { host, db } = await boot();
    const kept = await makeTask(host);
    const broken = await db.mutate({
      request: { caller: 'test', requestId: 'break', digest: 'd', result: 'null' },
      statements: [
        {
          sql: `INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, version, body)
                VALUES ('F77', 'F000000077', 'unfiled', NULL, 'todo', 2147483647, 'private', 'lead', NULL, 'lead', NULL, 0, 'broken', '', '', '', 1, '{ this is not a card')`,
          expectChanges: 1,
        },
      ],
    });
    expect(broken.ok).toBe(true);
    const again = await host.restart();
    const board = await again.request('GET', '/v1/board', { headers: as('owner') });
    const body = board.json<{ tasks: { id: string }[]; quarantined: { id: string }[] }>();
    expect(body.tasks.map(each => each.id)).toContain(kept.id);
    expect(body.quarantined.map(each => each.id)).toEqual(['F77']);
    // The damaged row is left exactly where it is: a write to it is refused.
    const refused = await again.request('POST', '/v1/board/tasks/F77', {
      body: { action: 'note', text: 'x' },
      headers: as('owner'),
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const next = await again.request('POST', '/v1/board/tasks', { body: NEW_TASK, headers: as('owner') });
    expect(next.status).toBe(200);
    expect(next.json<{ task: { id: string } }>().task.id).not.toBe('F77');
  });

  test('the sweep and the GitHub watch are jobs of the kernel, and the gates reconcile once at start', async () => {
    const { host } = await boot();
    expect(host.jobIds()).toEqual(expect.arrayContaining(['board-sweep', 'board-gates', 'board-github-watch']));
  });
});

describe('the sitrep a lead reads a card from', () => {
  type TaskLine = { kind: string; ref?: string; lane?: string; pr?: Record<string, unknown> };
  const linesOf = async (world: Awaited<ReturnType<typeof boot>>, ferret: string): Promise<TaskLine[]> => {
    const [board] = world.contribution('sitrep.lines') as { item: { lines(ferret: string): Promise<TaskLine[]> } }[];
    return await (board as NonNullable<typeof board>).item.lines(ferret);
  };

  test('a card line names the lane the card sits in, and says nothing of a PR it does not have', async () => {
    const world = await boot();
    const task = await makeTask(world.host, { assignee: 'f1' });

    const [line] = await linesOf(world, 'f1');

    expect(line).toMatchObject({ kind: 'card', ref: `&${task.id}` });
    expect(typeof line?.lane).toBe('string');
    expect(line?.lane).not.toBe('');
    expect(line?.pr).toBeUndefined();
  });

  test('a card line carries the card’s PR as its board last read it, the newest live one', async () => {
    const world = await boot();
    const task = await makeTask(world.host, { assignee: 'f1' });
    for (const number of [940, 941]) {
      const linked = await world.host.request('POST', `/v1/board/tasks/${task.id}`, {
        body: { action: 'link', pr: `https://github.com/kirinnee/ferretry/pull/${String(number)}` },
        headers: as('owner'),
      });
      expect(linked.status).toBe(200);
    }

    const [line] = await linesOf(world, 'f1');

    // A PR nobody has polled yet is `unknown`: still live, so the newest live one (941) is the one shown.
    expect(line?.pr).toEqual({
      number: 941,
      url: 'https://github.com/kirinnee/ferretry/pull/941',
      state: 'unknown',
      draft: false,
      checks: 'none',
    });
  });
});

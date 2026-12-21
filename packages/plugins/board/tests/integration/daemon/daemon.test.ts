import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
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

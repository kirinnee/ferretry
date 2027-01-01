import { describe, expect, it, spyOn } from 'bun:test';
import { keepsAnswers } from '@ferretry/app/testing';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import {
  approveSpec,
  BoardReadError,
  clientBoardPort,
  REQUEST_ID_HEADER,
  specApprovalRefusal,
  UNANSWERED_MS,
} from '../../../app/lib/board-client.ts';
import { DESKTOP_PAGE, NO_BOARD_FILTERS, PHONE_PAGE, toServerQuery } from '../../../app/lib/board-model.ts';
import { BOARD_UNSURE_MESSAGE } from '../../../contract/unsure.ts';
import { boardTask, COUNTS, laptop, PROJECT } from './board-support.ts';

type Call = {
  route: string;
  init: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: unknown;
    headers?: Record<string, string>;
  };
};

const query = toServerQuery(NO_BOARD_FILTERS);
const refusal = (status: number, message: string, code?: string): Error =>
  Object.assign(new Error(message), { status, ...(code === undefined ? {} : { code }) });

/** A PluginClient whose routes answer from `answers` (a value, or a function that throws to refuse). */
const clientOf = (answers: Record<string, unknown | ((call: Call) => unknown)>) => {
  const calls: Call[] = [];
  return {
    calls,
    call: async <T>(route: string, init: Call['init'] = {}): Promise<T> => {
      calls.push({ route, init });
      const answer = answers[route];
      if (answer === undefined) throw refusal(404, `no ${route}`);
      return (typeof answer === 'function' ? (answer as (call: Call) => unknown)({ route, init }) : answer) as T;
    },
  };
};

const lane = { kind: 'lane', project: PROJECT, lane: 'implement', visibility: 'public' } as const;
const page = (ids: string[], extra: Record<string, unknown> = {}) => ({
  v: 1,
  tasks: ids.map(id => boardTask(id)),
  next: null,
  version: 4,
  category: 'active',
  ...extra,
});

describe('an answer this app cannot read', () => {
  const odd = { card: { laneId: 'a-lane-of-tomorrow' }, tasks: 7, projects: 7, ids: 7, events: 7 };
  const port = clientBoardPort(
    clientOf({
      'GET /v1/board/find': odd,
      'GET /v1/board/counts': odd,
      'GET /v1/board/ids': odd,
      'GET /v1/board/projects': odd,
      'GET /v1/board/tasks/:taskId': odd,
      'GET /v1/board/tasks/:taskId/history': odd,
    }),
  );
  const reads: readonly (readonly [string, () => Promise<unknown>])[] = [
    ['a page of tasks', () => port.find(laptop, query, lane)],
    ['changed tasks', () => port.changes(laptop, query, 1)],
    ['counts', () => port.counts(laptop, query)],
    ['a history', () => port.history(laptop, 'F1' as never)],
    ['a task', () => port.card(laptop, 'F1' as never)],
    ['a list of tasks', () => port.ids(laptop)],
    ['projects', () => port.projects(laptop)],
  ];
  it.each(reads)('is one sentence that names %s, not the raw list of what did not fit', async (what, ask) => {
    const failure = await ask().then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(failure).toBeInstanceOf(BoardReadError);
    expect((failure as Error).message).toBe(`the daemon answered with ${what} this app cannot read`);
  });
});

describe('the board read', () => {
  it('has no read that answers the whole board', () => {
    expect(Object.keys(clientBoardPort(clientOf({})))).not.toContain('board');
  });

  it('asks for one lane page and parses the answer', async () => {
    const client = clientOf({ 'GET /v1/board/find': page(['F1']) });
    const answer = await clientBoardPort(client).find(laptop, { ...query, project: PROJECT, limit: 25 }, lane, 'c1');
    expect(answer.tasks.map(entry => entry.id)).toEqual(['F1']);
    expect(answer.version).toBe(4);
    expect(client.calls[0]?.init.query).toMatchObject({
      project: PROJECT,
      lane: 'implement',
      visibility: 'public',
      cursor: 'c1',
      limit: '25',
      state: 'open',
    });
  });

  it('throws the daemon’s refusal with its status', async () => {
    const client = clientOf({
      'GET /v1/board/find': () => {
        throw refusal(500, 'nope', 'x');
      },
    });
    await expect(clientBoardPort(client).find(laptop, query, lane)).rejects.toMatchObject({
      status: 500,
      message: 'nope',
      code: 'x',
    });
    await expect(clientBoardPort(client).find(laptop, query, lane)).rejects.toBeInstanceOf(BoardReadError);
  });

  it('refuses an answer that is not a page', async () => {
    const client = clientOf({ 'GET /v1/board/find': { tasks: 1 } });
    await expect(clientBoardPort(client).find(laptop, query, lane)).rejects.toThrow();
  });

  it('reads a page as a held read: the tag it holds is sent, and a 304 answers the held page', async () => {
    const answers: unknown[] = [
      { status: 200, etag: '"a"', body: page(['F1']) },
      { status: 304, etag: '"a"' },
    ];
    const asked: unknown[] = [];
    const client = {
      ...clientOf({}),
      conditional: async (_route: string, _params: unknown, init: { ifNoneMatch?: string }) => {
        asked.push(init.ifNoneMatch);
        return answers.shift() as never;
      },
    };
    const port = clientBoardPort(client as never);
    expect(await port.peekFind(laptop, query, lane)).toBeUndefined();
    const first = await port.find(laptop, query, lane);
    const again = await port.find(laptop, query, lane);
    expect(asked).toEqual([undefined, '"a"']);
    expect(again.tasks.map(entry => entry.id)).toEqual(first.tasks.map(entry => entry.id));
    expect((await port.peekFind(laptop, query, lane))?.body.tasks.map(entry => entry.id)).toEqual(['F1']);
    // Another page of the same lane is another read: it holds nothing yet.
    expect(await port.peekFind(laptop, query, lane, 'c2')).toBeUndefined();
  });

  it('peeks the page the other width kept when its own was never read, and its own first', async () => {
    const answers = [page(['F1']), page(['F2'])];
    const client = {
      ...clientOf({}),
      conditional: async () => ({ status: 200, etag: '"a"', body: answers.shift() }) as never,
    };
    const port = clientBoardPort(client as never);
    const phone = { ...query, limit: PHONE_PAGE };
    const desktop = { ...query, limit: DESKTOP_PAGE };
    const peeked = async (asked: typeof phone) =>
      (await port.peekFind(laptop, asked, lane))?.body.tasks.map(entry => entry.id);
    await port.find(laptop, phone, lane);
    expect(await peeked(desktop)).toEqual(['F1']);
    await port.find(laptop, desktop, lane);
    expect(await peeked(desktop)).toEqual(['F2']);
    expect(await peeked(phone)).toEqual(['F1']);
  });

  it('peeks the held counts: nothing held is undefined, a held answer is parsed', async () => {
    const counts = { counts: COUNTS, lanes: { [PROJECT]: { implement: 3 } }, version: 4, quarantined: [] };
    const client = {
      ...clientOf({}),
      conditional: async () => ({ status: 200, etag: '"c"', body: counts }) as never,
    };
    const port = clientBoardPort(client as never);
    expect(await port.peekCounts(laptop, query)).toBeUndefined();
    await port.counts(laptop, query);
    expect((await port.peekCounts(laptop, query))?.body.lanes[PROJECT]).toEqual({ implement: 3 });
  });

  it('keeps only the projects’ ids and names, and forgets them when the device may no longer read them', async () => {
    const removed = '00000000-0000-4000-8000-00000000dead';
    const atlas = { id: PROJECT, name: 'atlas', path: '/srv/atlas', repoOrder: ['o/r'] };
    let listed = {
      projects: [atlas, { id: removed, name: 'shed', path: '/srv/shed', repoOrder: [] }],
      current: null,
    };
    const store = memoryHeldStore();
    const written: string[] = [];
    let refused = false;
    const client = {
      ...clientOf({}),
      call: async () => {
        if (refused) throw Object.assign(new Error('not granted'), { status: 403, code: 'grant_not_granted' });
        return listed as never;
      },
      conditional: async () => ({ status: 200, body: listed }) as never,
      keeps: () => true,
      heldStore: {
        ...store,
        put: async (key: string, held: { readonly etag: string; readonly body: unknown }) => {
          written.push(JSON.stringify(held));
          await store.put(key, held);
        },
      },
    };
    const port = clientBoardPort(client as never);
    expect(await port.peekProjectNames(laptop)).toEqual([]);
    expect(await port.projects(laptop)).toEqual(listed.projects as never);
    expect(await port.peekProjectNames(laptop)).toEqual([
      { id: PROJECT, name: 'atlas' },
      { id: removed, name: 'shed' },
    ] as never);
    expect(written).toHaveLength(1);
    expect(written[0]).not.toContain('/srv');
    expect(written[0]).not.toContain('o/r');
    // A project the machine no longer lists: its name leaves the device with that answer.
    listed = { projects: [atlas], current: null };
    await port.projects(laptop);
    expect(await port.peekProjectNames(laptop)).toEqual([{ id: PROJECT, name: 'atlas' }] as never);
    refused = true;
    await expect(port.projects(laptop)).rejects.toThrow('not granted');
    expect(await port.peekProjectNames(laptop)).toEqual([]);
  });

  it('reads a person’s press live: the held read has no way to ask for the passkey', async () => {
    const client = {
      ...clientOf({ 'GET /v1/board/find': page(['F1']) }),
      conditional: async () => {
        throw new Error('a press must not be a held read');
      },
    };
    await clientBoardPort(client as never).find(laptop, query, lane, undefined, { quiet: false });
    expect(client.calls[0]?.init).toMatchObject({ quiet: false });
  });

  it('reads what changed since a version, never held', async () => {
    const delta = { v: 1, tasks: [boardTask('F2')], gone: ['F9'], reset: false, version: 9 };
    const client = clientOf({ 'GET /v1/board/find': delta });
    const answer = await clientBoardPort(client).changes(laptop, { ...query, project: PROJECT }, 4);
    expect(answer.gone).toEqual(['F9']);
    expect(client.calls[0]?.init.query).toMatchObject({ project: PROJECT, since: '4', visibility: 'public' });
  });

  it('reads the counts and a task’s history page', async () => {
    const client = clientOf({
      'GET /v1/board/counts': { counts: COUNTS, lanes: { [PROJECT]: { implement: 3 } }, version: 4, quarantined: [] },
      'GET /v1/board/tasks/:taskId/history': { events: [], before: 7 },
    });
    const port = clientBoardPort(client);
    expect((await port.counts(laptop, query)).lanes[PROJECT]).toEqual({ implement: 3 });
    expect((await port.history(laptop, 'F1', 9)).before).toBe(7);
    expect(client.calls[1]?.init).toMatchObject({ params: { taskId: 'F1' }, query: { before: '9' } });
  });

  it('reads every card id of the machine in one request', async () => {
    const client = clientOf({ 'GET /v1/board/ids': { ids: ['F1', 'B2'] } });
    expect(await clientBoardPort(client).ids(laptop)).toEqual(['F1', 'B2']);
  });

  it('answers null for a card the daemon does not have, and throws for any other refusal', async () => {
    const missing = clientOf({});
    expect(await clientBoardPort(missing).card(laptop, 'F9')).toBeNull();
    const broken = clientOf({
      'GET /v1/board/tasks/:taskId': () => {
        throw refusal(500, 'boom');
      },
    });
    await expect(clientBoardPort(broken).card(laptop, 'F9')).rejects.toMatchObject({ status: 500 });
  });

  it('reads the daemon version from health, and null when health cannot be read', async () => {
    expect(await clientBoardPort(clientOf({ 'GET /v1/health': { version: '5.0.0' } })).version(laptop)).toBe('5.0.0');
    expect(await clientBoardPort(clientOf({})).version(laptop)).toBeNull();
  });

  it('reads the projects with their lane sets', async () => {
    const client = clientOf({
      'GET /v1/board/projects': {
        projects: [{ id: PROJECT, name: 'Ferretry', path: null }],
        current: null,
      },
    });
    const projects = await clientBoardPort(client).projects(laptop);
    expect(projects.map(project => project.id)).toEqual([PROJECT]);
  });
});

describe('the board writes', () => {
  it('never sends a malformed card and says why', async () => {
    const client = clientOf({});
    const answer = await clientBoardPort(client).create(laptop, { title: '' } as never);
    expect(client.calls).toEqual([]);
    expect(!answer.ok && answer.error).toMatchObject({ status: 0, boardCode: 'invalid' });
  });

  it('hands a refusal back as a value with the daemon’s code, and a dead network as status 0', async () => {
    const refused = clientOf({
      'POST /v1/board/tasks/:taskId': () => {
        throw refusal(409, 'needs a reason', 'reason-required');
      },
    });
    const answer = await clientBoardPort(refused).act(laptop, 'F1', { action: 'note', text: 'x' } as never);
    expect(!answer.ok && answer.error).toMatchObject({ status: 409, message: 'needs a reason' });
    const down = clientOf({
      'POST /v1/board/tasks/:taskId/start': () => {
        throw new Error('offline');
      },
    });
    const started = await clientBoardPort(down).start(laptop, 'F1');
    expect(!started.ok && started.error).toEqual({ status: 0, message: 'offline', boardCode: null });
  });

  it('hands the gate’s refusal of a card Start back in its own words (a device without fleet.configure, or a declined passkey)', async () => {
    // c58-sec3 r1: starting a task asks `fleet.configure`, so a `--limited` device is refused in words, never a blank failure.
    const NOT_GIVEN =
      'this device has not been given permission to change the settings for the fleet. Grant it at the machine with `fy device grant <device> fleet --configure`, or from a device that holds it and may manage devices.';
    const PASSKEY = 'changing the settings for the fleet needs a passkey confirmation from this device.';
    for (const [code, message] of [
      ['grant_device_not_granted', NOT_GIVEN],
      ['grant_step_up_required', PASSKEY],
    ] as const) {
      const refused = clientOf({
        'POST /v1/board/tasks/:taskId/start': () => {
          throw refusal(403, message, code);
        },
      });
      const started = await clientBoardPort(refused).start(laptop, 'F1');
      expect(!started.ok && started.error).toEqual({ status: 403, message, boardCode: null });
    }
  });

  it('sends an action key so a retried click is safe', async () => {
    const client = clientOf({ 'POST /v1/board/tasks/:taskId/start': { ok: true } });
    await clientBoardPort(client).start(laptop, 'F1', 'key-1');
    expect(client.calls[0]?.init.headers).toEqual({ [REQUEST_ID_HEADER]: 'key-1' });
  });

  it('says so when the daemon answers with a card it cannot read', async () => {
    const client = clientOf({ 'POST /v1/board/tasks': { nonsense: true } });
    const odd = await clientBoardPort(client).create(laptop, {
      title: 'A card',
      kind: 'feature',
      ask: { text: 'do it', source: 'owner' },
    } as never);
    expect(!odd.ok && odd.error.message).toContain('cannot read');
  });
});

describe('the owner’s yes to a spec, in place', () => {
  const answered = {
    task: boardTask('F1'),
    made: [],
    approval: { state: 'approved', approver: 'owner', reasons: [] },
    retriage: [],
  };

  it('should post the yes for the task, say the version when told, and read the answer', async () => {
    const client = clientOf({ 'POST /v1/board/tasks/:taskId/spec/approve': answered });

    const said = await approveSpec(client, 'F1' as never, 2, 'click-1');

    expect(said.ok).toBe(true);
    expect(client.calls[0]).toMatchObject({
      route: 'POST /v1/board/tasks/:taskId/spec/approve',
      init: { params: { taskId: 'F1' }, body: { version: 2 }, headers: { [REQUEST_ID_HEADER]: 'click-1' } },
    });
    await approveSpec(client, 'F1' as never);
    expect(client.calls[1]?.init.body).toEqual({});
    expect(client.calls[1]?.init.headers?.[REQUEST_ID_HEADER]).toBeTruthy();
  });

  it('should hand a refusal back as a value, and an answer it cannot read as one', async () => {
    const refused = clientOf({
      'POST /v1/board/tasks/:taskId/spec/approve': () => {
        throw refusal(403, 'only the owner approves', 'forbidden');
      },
    });
    const garbled = clientOf({ 'POST /v1/board/tasks/:taskId/spec/approve': { nonsense: true } });

    const no = await approveSpec(refused, 'F1' as never);
    const odd = await approveSpec(garbled, 'F1' as never);

    expect(no.ok).toBe(false);
    expect(no.ok ? undefined : no.error).toMatchObject({ status: 403, boardCode: 'forbidden' });
    expect(odd.ok ? undefined : odd.error.status).toBe(0);
  });

  it('should word each refusal for a button', () => {
    const error = (status: number, message = 'm') => ({ status, message, boardCode: null });

    expect(specApprovalRefusal(error(0))).toBe('Could not reach the daemon: m');
    expect(specApprovalRefusal(error(403))).toBe('Only the owner can say yes here: m');
    expect(specApprovalRefusal(error(409, 'the spec changed'))).toBe('the spec changed');
    expect(specApprovalRefusal(error(400, 'bad'))).toBe('bad');
    expect(specApprovalRefusal(error(422, 'odd'))).toBe('odd');
    expect(specApprovalRefusal(error(500))).toBe('The yes was not saved: m');
  });
});

describe('the Work detail reads and the yes, through the port', () => {
  const state = {
    task: { id: 'F1' },
    stage: 'spec',
    version: 2,
    state: 'waiting-owner',
    approver: 'owner',
    canApprove: true,
    reasons: [],
  };

  it('should read where the yes stands from the daemon, and say null when it cannot say or answers oddly', async () => {
    const client = clientOf({ 'GET /v1/board/tasks/:taskId/spec': state });
    const read = await clientBoardPort(client).specState(laptop, 'F1' as never);
    expect(read).toMatchObject({ version: 2, state: 'waiting-owner', canApprove: true });
    expect(client.calls[0]).toMatchObject({
      route: 'GET /v1/board/tasks/:taskId/spec',
      init: { params: { taskId: 'F1' } },
    });
    expect(
      await clientBoardPort(clientOf({ 'GET /v1/board/tasks/:taskId/spec': { nonsense: true } })).specState(
        laptop,
        'F1' as never,
      ),
    ).toBeNull();
    expect(await clientBoardPort(clientOf({})).specState(laptop, 'F1' as never)).toBeNull();
  });

  it('should post the yes through the port with the version', async () => {
    const client = clientOf({
      'POST /v1/board/tasks/:taskId/spec/approve': {
        task: boardTask('F1'),
        made: [],
        approval: { state: 'approved', approver: 'owner', reasons: [] },
        retriage: [],
      },
    });
    const said = await clientBoardPort(client).approveSpec(laptop, 'F1' as never, 3);
    expect(said.ok).toBe(true);
    expect(client.calls[0]?.init.body).toEqual({ version: 3 });
  });
});

describe('a task’s design', () => {
  const SHA = 'a'.repeat(64);
  const VIEW = {
    task: 'F1',
    version: 3,
    state: 'waits',
    at: '2026-08-01T09:00:00.000Z',
    pages: [{ id: 'rain', title: 'Rain', sha: SHA, bytes: 4 }],
    pictures: [],
    newest: 3,
    inForce: null,
    approver: 'owner',
    canApprove: true,
    reasons: [],
    reads: [],
  };
  const READ = 'GET /v1/board/tasks/:taskId/design';

  it('reads the version that counts, or the one asked for, and none where the task or the daemon has none', async () => {
    const client = clientOf({ [READ]: { design: VIEW } });
    expect((await clientBoardPort(client).designOf(laptop, 'F1' as never))?.version).toBe(3);
    expect(client.calls[0]?.init).toEqual({ params: { taskId: 'F1' } });
    await clientBoardPort(client).designOf(laptop, 'F1' as never, 2);
    expect(client.calls[1]?.init.query).toEqual({ version: '2' });
    expect(await clientBoardPort(clientOf({ [READ]: { design: null } })).designOf(laptop, 'F1' as never)).toBeNull();
    expect(await clientBoardPort(clientOf({})).designOf(laptop, 'F1' as never)).toBeNull();
  });

  it('throws the daemon’s sentence when the design cannot be read, and its own for an answer it cannot read', async () => {
    const damaged = clientOf({
      [READ]: () => {
        throw refusal(503, 'the designs of this machine are damaged', 'unavailable');
      },
    });
    const why = async (client: ReturnType<typeof clientOf>) =>
      await clientBoardPort(client)
        .designOf(laptop, 'F1' as never)
        .catch(reason => (reason instanceof BoardReadError ? reason.message : 'another error'));
    expect(await why(damaged)).toBe('the designs of this machine are damaged');
    expect(await why(clientOf({ [READ]: { design: { version: 'x' } } }))).toBe(
      'the daemon answered with a design this app cannot read',
    );
  });

  it('answers what this device keeps of a design with no request, and asks for no part twice: its checksum names the text', async () => {
    const PART = 'GET /v1/board/tasks/:taskId/design/parts/:sha';
    const client = clientOf({ [READ]: { design: VIEW }, [PART]: { kind: 'page', text: 'rain' } });
    keepsAnswers(client);
    const port = clientBoardPort(client);
    expect(await port.peekDesign?.(laptop, 'F1' as never)).toBeNull();
    await port.designOf(laptop, 'F1' as never);
    await port.designPart(laptop, 'F1' as never, SHA);
    const asked = client.calls.length;
    expect((await port.peekDesign?.(laptop, 'F1' as never))?.version).toBe(3);
    expect(await port.designPart(laptop, 'F1' as never, SHA)).toEqual({ kind: 'page', text: 'rain' });
    expect(client.calls.length).toBe(asked);
    // The state of a design is asked for each time.
    await port.designOf(laptop, 'F1' as never);
    expect(client.calls.length).toBe(asked + 1);
    expect(await clientBoardPort(clientOf({})).peekDesign?.(laptop, 'F1' as never)).toBeNull();
  });

  it('reads one part by its checksum', async () => {
    const PART = 'GET /v1/board/tasks/:taskId/design/parts/:sha';
    const client = clientOf({ [PART]: { kind: 'page', text: 'rain' } });
    expect(await clientBoardPort(client).designPart(laptop, 'F1' as never, SHA)).toEqual({
      kind: 'page',
      text: 'rain',
    });
    expect(client.calls[0]?.init).toEqual({ params: { taskId: 'F1', sha: SHA } });
    const odd = clientBoardPort(clientOf({ [PART]: { kind: 'film' } })).designPart(laptop, 'F1' as never, SHA);
    expect(await odd.catch(reason => (reason as Error).message)).toBe(
      'the daemon answered with a page this app cannot read',
    );
  });

  it('says which text of a page was read', async () => {
    const DONE = 'POST /v1/board/tasks/:taskId/design/read';
    const client = clientOf({ [DONE]: { ok: true } });
    await clientBoardPort(client).readDesignPage(laptop, 'F1' as never, 'rain', SHA);
    expect(client.calls).toEqual([
      { route: DONE, init: { params: { taskId: 'F1' }, body: { page: 'rain', sha: SHA } } },
    ]);
  });

  it('reads the comments, and none where the daemon keeps none', async () => {
    const LIST = 'GET /v1/board/tasks/:taskId/design/comments';
    const ONE = {
      number: 1,
      page: 'rain',
      sha: SHA,
      version: 3,
      says: [{ by: 'owner', words: 'Twice.', at: VIEW.at, sent: false }],
      state: 'draft',
    };
    const listed = await clientBoardPort(clientOf({ [LIST]: { comments: [ONE] } })).designComments(
      laptop,
      'F1' as never,
    );
    expect(listed).toEqual([ONE] as never);
    expect(await clientBoardPort(clientOf({})).designComments(laptop, 'F1' as never)).toBeNull();
  });

  const COMMENTS = 'POST /v1/board/tasks/:taskId/design/comments';
  const SAW = { words: 'earlier', at: '2026-08-01T09:00:00.000Z' };
  it.each([
    [{ kind: 'say', comment: { page: 'rain', sha: SHA, words: 'x' } }, '', { page: 'rain', sha: SHA, words: 'x' }],
    [{ kind: 'write', number: 4, words: 'x', unsent: null }, '/:number/write', { words: 'x', unsent: null }],
    [{ kind: 'write', number: 4, words: 'x', unsent: SAW }, '/:number/write', { words: 'x', unsent: SAW }],
    [{ kind: 'drop', number: 4, unsent: SAW }, '/:number/drop', { unsent: SAW }],
    [{ kind: 'settle', number: 4 }, '/:number/settle', {}],
    [{ kind: 'send' }, '/send', {}],
  ])('sends %j to its own route', async (act, end, body) => {
    const answer = end === '/send' ? { sent: 2, next: 'It waits.' } : { comment: null };
    const client = clientOf({ [`${COMMENTS}${end}`]: answer });
    const done = await clientBoardPort(client).commentDesign(laptop, 'F1' as never, act as never);
    expect(done).toEqual({ ok: true, value: { kind: end === '/send' ? 'sent' : 'comment', ...answer } } as never);
    expect(client.calls[0]?.init.body).toEqual(body as never);
    expect(client.calls[0]?.init.params).toEqual({
      taskId: 'F1',
      ...((end as string).includes(':number') ? { number: '4' } : {}),
    });
    const odd = await clientBoardPort(clientOf({ [`${COMMENTS}${end}`]: { odd: 1 } })).commentDesign(
      laptop,
      'F1' as never,
      act as never,
    );
    expect(odd.ok).toBe(false);
  });

  it('sends the same words again as the same request until the machine has said what became of them', async () => {
    let status: number | undefined = 503;
    const client = clientOf({
      [COMMENTS]: () => {
        if (status !== undefined) throw refusal(status, 'no');
        return { comment: null };
      },
    });
    const say = async (words: string, last?: number): Promise<string | undefined> => {
      status = last;
      const act = { kind: 'say', comment: { page: 'rain', sha: SHA, words } } as const;
      await clientBoardPort(client).commentDesign(laptop, 'F1' as never, act as never);
      return client.calls.at(-1)?.init.headers?.[REQUEST_ID_HEADER];
    };
    const first = await say('water it', 503);
    expect(first).toBeTruthy();
    // No answer at all leaves it as open as a failure of the machine does; other words are another request.
    expect(await say('water it', 0)).toBe(first);
    expect(await say('water it twice', 503)).not.toBe(first);
    expect(await say('water it', 503)).toBe(first);
    expect(await say('water it')).toBe(first);
    // Done: the same words once more are meant once more. Refused: nothing was made, so the next is a new request too.
    const second = await say('water it', 409);
    expect(second).not.toBe(first);
    expect(await say('water it', 503)).not.toBe(second);
  });

  it('takes the same words for a new request once the task moved on, or after two minutes', async () => {
    const ACT = 'POST /v1/board/tasks/:taskId';
    let status: number | undefined;
    const client = clientOf({
      [ACT]: () => {
        if (status !== undefined) throw refusal(status, 'no');
        return { odd: 1 };
      },
    });
    const rename = async (title: string, gone: boolean | number, task = 'F1'): Promise<string | undefined> => {
      status = gone === true ? 503 : gone === false ? undefined : gone;
      await clientBoardPort(client).act(laptop, task as never, { action: 'edit', title } as never);
      return client.calls.at(-1)?.init.headers?.[REQUEST_ID_HEADER];
    };
    // Renamed to B, and the answer was lost; back to A; to B once more is a third change, not the first one again.
    const first = await rename('B', true);
    expect(first).toBeTruthy();
    // Neither a write on another task nor one that was refused moved it on.
    await rename('A', false, 'F2');
    await rename('A', 409);
    expect(await rename('B', true)).toBe(first);
    await rename('A', false);
    const third = await rename('B', true);
    expect(third).not.toBe(first);
    const now = Date.now();
    const clock = spyOn(Date, 'now');
    try {
      clock.mockReturnValue(now + UNANSWERED_MS - 1_000);
      expect(await rename('B', true)).toBe(third);
      clock.mockReturnValue(now + UNANSWERED_MS + 1_000);
      expect(await rename('B', true)).not.toBe(third);
    } finally {
      clock.mockRestore();
    }
  });

  it('posts the yes with the version that was read, and gives a refusal back as a value', async () => {
    const YES = 'POST /v1/board/tasks/:taskId/design/approve';
    const client = clientOf({ [YES]: { design: { ...VIEW, state: 'approved', canApprove: false } } });
    expect((await clientBoardPort(client).approveDesign(laptop, 'F1' as never, 3)).ok).toBe(true);
    expect(client.calls[0]?.init.body).toEqual({ version: 3 });
    expect(client.calls[0]?.init.headers?.[REQUEST_ID_HEADER]).toBeDefined();
    const refused = clientOf({
      [YES]: () => {
        throw refusal(409, 'F1 holds version 4, not 3: read it again', 'version-conflict');
      },
    });
    const no = await clientBoardPort(refused).approveDesign(laptop, 'F1' as never, 3);
    expect(no.ok ? '' : no.error.message).toBe('F1 holds version 4, not 3: read it again');
    const odd = await clientBoardPort(clientOf({ [YES]: { nonsense: true } })).approveDesign(laptop, 'F1' as never, 3);
    expect(odd.ok).toBe(false);
  });
});

it('a yes that may be saved is never called not saved', () => {
  const said = (message: string) => specApprovalRefusal({ status: 503, message, boardCode: null });
  expect(said(BOARD_UNSURE_MESSAGE)).toBe(BOARD_UNSURE_MESSAGE);
  expect(said('the board cannot be reached right now')).toBe(
    'The yes was not saved: the board cannot be reached right now',
  );
});

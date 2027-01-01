import { afterAll, beforeAll, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { MAX_OPEN_PER_FERRET } from '../../../../daemon/lib/store/statements.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { write } from '../../../support/daemon/find-rig.ts';
import { human, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;
const serviceOf = (activity: never) =>
  new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity,
  });

beforeAll(async () => {
  rig = await asksRig({ now: NOW, applyDeadlineMs: 200 });
  topics = serviceOf(idle);
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, body?: unknown, requestId?: string) =>
  await call({
    method,
    path,
    query: [],
    headers: (requestId === undefined ? human : { ...(human as object), 'x-fy-request-id': requestId }) as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const num = (id: string) => Number(id.slice(1));

const REFUSAL =
  'An input is answered in its own form: open the input and type the value there. It is never sent as an answer.';
const applied: string[] = [];
const refusing = async ({ ask }: { readonly ask: string }): Promise<{ readonly refused: string }> => {
  applied.push(ask);
  return { refused: REFUSAL };
};

// ─── HOLISTIC 1: a reply to a one-off agenda is the owner's acknowledgement, whatever its raiser's `apply` does ────────────

for (const producer of [
  { raiser: 'vault', key: 'vault.input:req-r12', title: 'Enter the 6-digit code GitHub just sent' },
  { raiser: 'accounts', key: 'accounts.phone-approval:pa-r12', title: 'Approve the sign-in on your phone' },
  { raiser: 'logins', key: 'logins.notice:n-r12', title: 'A login needs your attention' },
] as const) {
  test(`the owner's got-it on a one-off agenda raised by ${producer.raiser} is recorded without its apply (it refuses every answer)`, async () => {
    applied.length = 0;
    rig
      .service()
      .view(producer.raiser)
      .registerSource({ apply: refusing } as never);
    const ref = await topics.oneOff(producer.raiser, {
      key: producer.key,
      title: producer.title,
      premise: 'Something waits for you.',
      after: 'Ferretry closes this when the request ends.',
    });
    const read = JSON.parse((await send('GET', `/v1/agendas/${ref.agenda}`)).body as string) as {
      etag: string;
      action: { type: string };
    };
    expect(read.action.type).toBe('got-it');
    const reply = await send(
      'POST',
      `/v1/agendas/${ref.agenda}/answer`,
      { etag: read.etag, reply: { type: 'got-it' } },
      `r12-gotit-${producer.raiser}`,
    );
    expect(reply.status).toBe(200);
    expect(applied).toEqual([]);
    const after = JSON.parse((await send('GET', `/v1/agendas/${ref.agenda}`)).body as string) as { state: string };
    expect(after.state).toBe('answered');
  });
}

test('an input CARD (not a one-off agenda) is still refused by its raiser: the answer is never recorded', async () => {
  applied.length = 0;
  const vault = rig.service().view('vault');
  vault.registerSource({ apply: refusing } as never);
  const ref = await vault.raise(
    { kind: 'yesno', title: 'Password', why: 'A ferret waits.', raisedBy: 'daemon' } as never,
    { requestId: 'r12-card', raiseKey: 'vault.input:card-r12' } as never,
  );
  const failure = await rig
    .service()
    .view('agenda')
    .answer(ref, { effect: 'approve' }, { requestId: 'r12-card-answer', by: 'host' })
    .then(
      () => undefined,
      (error: unknown) => error as { code?: string },
    );
  expect(failure?.code).toBe('source_refused');
  expect(applied).toHaveLength(1);
});

// ─── HOLISTIC 2: a mark is cleared only by the reader of THAT mark ───────────────────────────────────────────────────────────

const markOf = async (id: string): Promise<string | null> => {
  const read = await rig
    .db()
    .read<{ m: string | null }>('SELECT verify_pending AS m FROM ask_objects WHERE ask_id = ?', [num(id)]);
  if (!read.ok) throw new Error('the mark could not be read');
  return read.value[0]?.m ?? null;
};
const stateOf = async (id: string) => (await topics.readTopic(id as never, { existing: false }))?.state;
const CUTOFF = () => new Date(Date.now() - 7 * 86_400_000).toISOString();
const aged = async (title: string, requestId: string) => {
  const t = await topics.createTopic(
    'asks',
    { topic: { title, premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId },
  );
  await write(rig, [
    { sql: 'UPDATE ask_objects SET updated_at = ? WHERE ask_id = ?', params: ['2026-11-01T00:00:00.000Z', num(t.id)] },
  ]);
  return t.id;
};

/** An activity whose NEXT Board read answers `seen` only once `release()` is called; every other read answers at once. */
const held = () => {
  const state = { running: new Set<string>(), loopsThrows: false, gate: undefined as Promise<void> | undefined };
  let release = (): void => undefined;
  let waiting: (() => void) | undefined;
  const arrived = new Promise<void>(resolve => (waiting = resolve));
  const activity = ((key: string) =>
    key === 'board'
      ? {
          runningOn: async (topic: string) => {
            const seen = state.running.has(topic) ? 1 : 0; // read BEFORE the work attached
            if (state.gate !== undefined) {
              const gate = state.gate;
              state.gate = undefined;
              waiting?.();
              await gate;
            }
            return seen;
          },
        }
      : {
          active: async () => {
            if (state.loopsThrows) throw new Error('loops restarting');
            return [];
          },
        }) as never;
  return {
    state,
    activity,
    arrived,
    hold: () => {
      state.gate = new Promise<void>(resolve => (release = resolve));
    },
    release: () => release(),
  };
};

test('a reconcile pass that read idle never clears the mark a concurrent touch wrote: the next pass reopens the topic', async () => {
  const id = await aged('P3', 'r12-p3');
  // An archive whose second read could not be answered: archived AND marked.
  let calls = 0;
  const flaky = serviceOf(((key: string) =>
    key === 'board'
      ? { runningOn: async () => 0 }
      : {
          active: async () => {
            calls += 1;
            if (calls > 1) throw new Error('loops restarting');
            return [];
          },
        }) as never);
  expect(await flaky.archiveTopic(id, CUTOFF())).toBe('archived');
  const first = await markOf(id);
  expect(first).not.toBeNull();
  const h = held();
  // The reconcile pass reads the topic idle, and its Board answer is held before it returns.
  h.hold();
  const pass = serviceOf(h.activity).reconcileArchivedTopics();
  await h.arrived;
  // Work attaches; Board touches the topic while Loops restarts: unknown, so it is marked again and left archived.
  h.state.running.add(id);
  h.state.loopsThrows = true;
  await serviceOf(h.activity).touch(id as never);
  const second = await markOf(id);
  expect(second).not.toBeNull();
  expect(second).not.toBe(first);
  // The held read returns its stale idle: it clears ITS mark, which is no longer there.
  h.release();
  await pass;
  expect(await markOf(id)).toBe(second);
  h.state.loopsThrows = false;
  await serviceOf(h.activity).reconcileArchivedTopics();
  expect(await stateOf(id)).toBe('open');
  expect(await markOf(id)).toBeNull();
});

test("archiveTopic's own second read never clears the mark a touch wrote between the archive and that read", async () => {
  const id = await aged('P3b', 'r12-p3b');
  const h = held();
  const svc = serviceOf(h.activity);
  // The first read (idle) answers at once; the SECOND read (inside `#verify`) is held.
  let reads = 0;
  const board = (h.activity as unknown as (key: string) => { runningOn: (topic: string) => Promise<number> })('board');
  const run = board.runningOn.bind(board);
  board.runningOn = async topic => {
    reads += 1;
    if (reads === 2) h.hold();
    return await run(topic);
  };
  const activity = ((key: string) =>
    key === 'board' ? board : (h.activity as never as (k: string) => unknown)(key)) as never;
  const archiving = serviceOf(activity).archiveTopic(id, CUTOFF());
  await h.arrived;
  const archivedMark = await markOf(id);
  expect(archivedMark).not.toBeNull();
  h.state.running.add(id);
  h.state.loopsThrows = true;
  await svc.touch(id as never);
  const touched = await markOf(id);
  expect(touched).not.toBe(archivedMark);
  h.release();
  expect(await archiving).toBe('archived');
  expect(await markOf(id)).toBe(touched);
  h.state.loopsThrows = false;
  await svc.reconcileArchivedTopics();
  expect(await stateOf(id)).toBe('open');
});

test('two marks written in one millisecond differ', async () => {
  const id = await aged('Same ms', 'r12-ms');
  expect(await topics.archiveTopic(id, CUTOFF())).toBe('archived');
  // Loops is off and the clock stands still: each touch is owed again under a mark no earlier one has.
  const fixed = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => '2026-12-18T00:00:00.000Z' },
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
  });
  await fixed.touch(id as never);
  const one = await markOf(id);
  await fixed.touch(id as never);
  const two = await markOf(id);
  expect(one?.startsWith('2026-12-18T00:00:00.000Z#')).toBe(true);
  expect(two).not.toBe(one);
});

// ─── the cap of open asks per ferret never applies to a topic ────────────────────────────────────────────────────────────────

test('a ferret that holds the most open asks can still create a topic', async () => {
  const raise = async (title: string, requestId: string) =>
    await rig.service().raise('asks', { kind: 'yesno', title, why: 'w', raisedBy: 'agent', from: 'f-cap' } as never, {
      requestId,
      by: 'f-cap',
    });
  for (let n = 0; n < MAX_OPEN_PER_FERRET; n += 1) await raise(`Ask ${n}`, `r12-cap-${n}`);
  await expect(raise('One more', 'r12-cap-more')).rejects.toThrow('most open asks');
  const made = await topics.createTopic(
    'asks',
    { topic: { title: 'Cap topic', premise: 'p', context: '', tabs: [] }, urgency: 1 },
    { requestId: 'r12-cap-topic', by: 'f-cap' },
  );
  expect(await stateOf(made.id)).toBe('open');
});

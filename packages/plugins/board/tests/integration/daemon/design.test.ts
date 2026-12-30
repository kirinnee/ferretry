/** A design through the Board's own routes, its database threads and the owner's committed answers. */
import { describe, expect, spyOn, test } from 'bun:test';
import { AskAnsweredV2, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import {
  DESIGN_PART_BODY_BYTES,
  type DesignCommentWritten,
  type DesignView,
  PICTURE_ALONE,
  type TriageRecord,
  UNREAD_KIND,
} from '../../../contract/index.ts';
import { DesignPartsState } from '../../../contract/designs-db.ts';
import { DroppedAsks } from '../../../daemon/adapters/dropped-asks.ts';
import { PNG, shaOf } from '../../support/design-world.ts';
import { as, boot, makeTask, triagedBefore } from './harness.ts';

const RECORD = {
  kind: 'make',
  size: 'large',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: false,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: ['survey'],
  risk: { level: 'low', tags: [] },
  emergency: false,
} as TriageRecord;
const owner = { headers: as('owner') };
const START = '# The garden\n\nHow it shall be.\n';
const RAIN = '# Rain\n\n## Decisions\n\n- a second tank [new]\n';

type World = Awaited<ReturnType<typeof boot>>;
type Answer = { design: DesignView; next?: string };

const through = (view: AsksApiV2): AsksApiV2 =>
  withAgendas(
    new Proxy(view, {
      get: (target, property) => {
        if (property === 'topicFields') return async () => ({ autonomy: 'ask', pinned: [], title: 'Garden' });
        if (property === 'readTopic') return async () => ({ state: 'open', topic: { autonomy: 'ask' } });
        const member = Reflect.get(target, property) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
      },
    }),
  );

const inDiscovery = async (world: World): Promise<string> => {
  const { id } = await makeTask(world.host, { title: 'Water the garden' });
  await world.store.write(id as never, async current => ({
    task: {
      ...(current as object),
      work: { kind: 'make', stage: 'triage', topic: { ferret: 'f1', id: 'A7' } },
    } as never,
    result: undefined,
  }));
  await triagedBefore(world.store, id, RECORD);
  return id;
};
const at = (id: string, rest = ''): string => `/v1/board/tasks/${id}/design${rest}`;
const send = async (world: World, id: string, body: object, bytes: string | Uint8Array) =>
  await world.host.request('PUT', at(id, `/parts/${shaOf(bytes)}`), { body, ...owner });
const page = (id: string, text: string) => ({
  id,
  title: id,
  sha: shaOf(text),
  bytes: new TextEncoder().encode(text).byteLength,
});
const hand = async (world: World, id: string, texts: Readonly<Record<string, string>>, extra: object = {}) => {
  for (const text of Object.values(texts)) await send(world, id, { kind: 'page', text }, text);
  return await world.host.request('PUT', at(id), {
    body: { content: { pages: Object.entries(texts).map(([name, text]) => page(name, text)), pictures: [] }, ...extra },
    ...owner,
  });
};
const view = async (world: World, id: string): Promise<DesignView | null> =>
  (await world.host.request('GET', at(id), owner)).json<{ design: DesignView | null }>().design;
const deliver = async (world: World, ask: string): Promise<void> => {
  const answer = world.asks.answers.filter(each => each.ask === ask).at(-1);
  if (answer === undefined) throw new Error('the owner has not answered that ask');
  world.host.emit(AskAnsweredV2, { ask: ask as never, answerId: answer.answerId, raiser: 'board' });
  await world.host.settle();
};
const item = (world: World, id: string, version: number) => {
  const found = world.openAsks().find(ask => ask.raiseKey === `board.design:${id}:v${String(version)}`);
  if (found === undefined) throw new Error(`no item for version ${String(version)}`);
  return found;
};

describe('a design over the wire', () => {
  test('sent, listed, read page by page, asked about, approved from the committed answer: the task is at its spec', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    expect(await view(world, id)).toBeNull();
    const missing = await world.host.request('POST', at(id, '/missing'), { body: { shas: [shaOf(START)] }, ...owner });
    expect(missing.json()).toEqual({ missing: [shaOf(START)] });

    const handed = await hand(world, id, { start: START, rain: RAIN });
    expect(handed.status).toBe(200);
    expect(handed.json<Answer>().next).toStartWith('Version 1 waits for the owner’s yes');
    expect(handed.json<Answer>().design).toMatchObject({
      version: 1,
      state: 'waits',
      approver: 'owner',
      canApprove: true,
    });
    const ask = item(world, id, 1);
    expect(ask.title).toBe('Approve the design: Water the garden');
    const read = await world.host.request('GET', at(id, `/parts/${shaOf(RAIN)}`), owner);
    expect(read.json()).toEqual({ kind: 'page', text: RAIN });
    expect(read.headers.get('content-type')).toContain('application/json');
    expect(read.headers.get('x-content-type-options')).toBe('nosniff');

    await world.ownerAnswer(ask.id, 'approve', undefined, 'host', 'click-1', ask.version);
    // Nothing is written before Asks has recorded the answer.
    expect((await view(world, id))?.state).toBe('waits');
    await deliver(world, ask.id);
    await deliver(world, ask.id);
    expect(await view(world, id)).toMatchObject({ state: 'approved', inForce: 1 });
    const stored = await world.store.get(id as never);
    expect(stored?.work?.stage).toBe('spec');
    expect(
      stored?.history.filter(event => event.type === 'note' && event.text.includes('approved design version')),
    ).toHaveLength(1);
  });

  test('"Change it" keeps the task in Discovery with the words; the next version closes the older item, and a yes to an older one moves nothing', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const first = item(world, id, 1);
    await world.ownerAnswer(first.id, 'change', 'less water');
    await deliver(world, first.id);
    expect(await view(world, id)).toMatchObject({ state: 'changes', words: 'less water' });
    expect((await world.store.get(id as never))?.work?.stage).toBe('discovery');

    await hand(world, id, { start: `${START}\nLess.\n` });
    const second = item(world, id, 2);
    await world.ownerAnswer(second.id, 'approve', undefined, 'host', undefined, second.version);
    await hand(world, id, { start: `${START}\nEven less.\n` });
    await deliver(world, second.id);
    expect(await view(world, id)).toMatchObject({ version: 3, state: 'waits', inForce: null });
    expect((await world.store.get(id as never))?.work?.stage).toBe('discovery');
  });

  test('a page changed on the disk behind the daemon’s back: the press is refused, nothing moves, and the item stays', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const ask = item(world, id, 1);
    world.host.state('board').plantBytes(DesignPartsState, new TextEncoder().encode('# Other words\n'), shaOf(START));
    // No `rejects` here: it holds the thread, and the answer of the database's worker never comes.
    const said = await world
      .ownerAnswer(ask.id, 'approve', undefined, 'host', undefined, ask.version)
      .then(() => 'taken', String);
    expect(said).toContain('not as it was handed over');
    expect(await view(world, id)).toMatchObject({ state: 'waits' });
    expect((await world.store.get(id as never))?.work?.stage).toBe('discovery');
    expect(item(world, id, 1).id).toBe(ask.id);
  });

  test('a dropped task takes its question back; its ferret brings the task back, the owner is asked anew, and that yes counts', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const first = item(world, id, 1);
    await world.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, ...owner });
    await world.store.write(id as never, async current => ({
      task: { ...(current as object), owner: 'f1' } as never,
      result: undefined,
    }));
    const act = async (path: string, body: object) => {
      const answer = await world.host.request('POST', `/v1/board/tasks/${id}${path}`, {
        body,
        headers: as('ferret:f1'),
      });
      expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
    };
    const asked = () => world.openAsks().filter(ask => ask.raiseKey?.startsWith(`board.design:${id}:`) === true);
    await act('', { action: 'drop', reason: 'no garden this year' });
    expect(asked()).toEqual([]);
    expect(await view(world, id)).toMatchObject({ state: 'waits', canApprove: false });

    await act('/stage', { stage: 'discovery', reason: 'a garden after all' });
    const [again, ...more] = asked();
    expect(more).toEqual([]);
    expect(again?.raiseKey).toBe(`board.design:${id}:v1:after-${first.id}`);
    await world.ownerAnswer(again?.id ?? '', 'approve', undefined, 'host', undefined, again?.version);
    await deliver(world, again?.id ?? '');
    expect(await view(world, id)).toMatchObject({ state: 'approved', inForce: 1 });
    expect((await world.store.get(id as never))?.work?.stage).toBe('spec');
  });

  test('dropped and brought back by the owner: the design is asked about anew, and that yes counts', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const act = async (body: object) =>
      expect((await world.host.request('POST', `/v1/board/tasks/${id}`, { body, ...owner })).status).toBe(200);
    await act({ action: 'drop', reason: 'no garden this year' });
    await act({ action: 'bring-back', reason: 'a garden after all' });
    const [again, ...more] = world.openAsks().filter(ask => ask.raiseKey?.startsWith(`board.design:${id}:`) === true);
    expect(more).toEqual([]);
    await world.ownerAnswer(again?.id ?? '', 'approve', undefined, 'host', undefined, again?.version);
    await deliver(world, again?.id ?? '');
    expect(await view(world, id)).toMatchObject({ state: 'approved', inForce: 1 });
  });

  test.each(['approve', 'change', 'not-now'])(
    '"%s" pressed in the moment of the drop brings nothing back',
    async choice => {
      const world = await boot({ through });
      const id = await inDiscovery(world);
      await hand(world, id, { start: START });
      const ask = item(world, id, 1);
      // The task is dropped, and the question is not taken back yet.
      const late = spyOn(DroppedAsks.prototype, 'over').mockImplementation(async () => undefined);
      await world.host.request('POST', `/v1/board/tasks/${id}`, { body: { action: 'drop', reason: 'no' }, ...owner });
      late.mockRestore();
      const said = await world
        .ownerAnswer(ask.id, choice, 'less', 'host', undefined, ask.version)
        .then(() => 'taken', String);
      expect(said).toContain('does not wait for a yes any more');
      expect((await world.store.get(id as never))?.work?.stage).toBe('dropped');
    },
  );

  test('"Not now" moves nothing: the task stays where it stands, and nothing on it waits for the owner', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const ask = item(world, id, 1);
    await world.ownerAnswer(ask.id, 'not-now');
    await deliver(world, ask.id);
    const task = await world.store.get(id as never);
    expect(task?.work?.stage).toBe('discovery');
    expect(task?.worldBlocks?.every(block => block.freedAt !== undefined)).toBe(true);
  });

  test('a ferret does not approve, and does not move the task past a design that waits', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const headers = as('ferret:f1');
    expect((await world.host.request('POST', at(id, '/approve'), { body: { version: 1 }, headers })).status).toBe(403);
    expect((await world.host.request('GET', at(id), { headers })).json<Answer>().design.canApprove).toBe(false);
    expect((await world.host.request('POST', at(id, '/approve'), { body: {}, ...owner })).status).toBe(400);
    expect((await world.host.request('POST', at(id, '/approve'), { body: { version: 7 }, ...owner })).status).toBe(404);
    expect((await world.host.request('POST', at(id, '/approve'), { body: { version: 1 }, ...owner })).status).toBe(200);
  });

  test('a page or a picture is given through the task whose version names it, and through no other', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    const other = await inDiscovery(world);
    const base64 = Buffer.from(PNG).toString('base64');
    expect((await send(world, id, { kind: 'picture', base64 }, PNG)).status).toBe(200);
    const shows = '# A\n\n![the bed](bed.png)\n';
    for (const text of [START, shows]) await send(world, id, { kind: 'page', text }, text);
    const sha = shaOf(PNG);
    expect((await world.host.request('GET', at(id, `/parts/${sha}`), owner)).status).toBe(404);
    const pictures = [{ path: 'bed.png', sha, bytes: PNG.byteLength, type: 'png' }];
    const give = async (text: string) =>
      await world.host.request('PUT', at(id), {
        body: { content: { pages: [page('start', text)], pictures }, draft: true },
        ...owner,
      });
    // The route refuses a picture nobody would see as fy does, and no version names it then.
    const refused = await give(START);
    expect([refused.status, refused.body.includes(PICTURE_ALONE)]).toEqual([400, true]);
    expect((await hand(world, id, { start: '# A\n![x](https://example.com/x.png)\n' })).status).toBe(400);
    expect(await view(world, id)).toBeNull();
    expect((await world.host.request('GET', at(id, `/parts/${sha}`), owner)).status).toBe(404);
    expect((await give(shows)).status).toBe(200);
    expect((await world.host.request('GET', at(id, `/parts/${sha}`), owner)).json()).toEqual({
      kind: 'picture',
      type: 'png',
      base64,
    });
    expect((await world.host.request('GET', at(other, `/parts/${sha}`), owner)).status).toBe(404);
    expect((await world.host.request('GET', at(id, '/parts/nonsense'), owner)).status).toBe(400);
    expect((await world.host.request('GET', at(id), { ...owner, query: { version: '0' } })).status).toBe(400);
    expect((await world.host.request('GET', at(id), { ...owner, query: { version: '9' } })).status).toBe(404);
  });

  test('what the owner read is kept and given to the owner alone', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START, rain: RAIN });
    const body = { page: 'start', sha: shaOf(START) };
    expect((await world.host.request('POST', at(id, '/read'), { body, headers: as('ferret:f1') })).status).toBe(403);
    expect(
      (await world.host.request('POST', at(id, '/read'), { body: { ...body, page: 'rain' }, ...owner })).status,
    ).toBe(404);
    expect((await world.host.request('POST', at(id, '/read'), { body, ...owner })).json()).toEqual({ ok: true });
    expect((await view(world, id))?.reads).toEqual([{ ...body, at: expect.any(String) }]);
    const seen = await world.host.request('GET', at(id), { headers: as('ferret:f1') });
    expect(seen.json<Answer>().design.reads).toEqual([]);
  });

  test('comments: written, sent as one message, answered by its ferret, settled by the owner', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const on = (rest: string) => at(id, `/comments${rest}`);
    const post = async (rest: string, body: object, who: object = owner) =>
      await world.host.request('POST', on(rest), { body, ...who });
    const ferret = { headers: as('ferret:f1') };
    const place = { page: 'start', sha: shaOf(START), quote: 'How it shall be.', nth: 0 };
    expect((await post('', { ...place, words: 'say when' })).json()).toMatchObject({
      comment: { number: 1, state: 'draft' },
    });
    expect((await post('', { page: 'start', sha: shaOf(START), nth: 1, words: 'x' })).status).toBe(400);
    expect((await post('', { ...place, words: 'x' }, ferret)).status).toBe(403);
    expect((await post('/send', {})).json()).toMatchObject({ sent: 1 });
    expect((await post('/1/settle', {})).json()).toMatchObject({ comment: { state: 'settled' } });
    expect((await post('/x/settle', {})).status).toBe(400);
    const nothing = { words: 'x', at: '2026-12-28T09:00:00.000Z' };
    expect((await post('/7/drop', { unsent: nothing })).status).toBe(404);
    expect((await post('/1/drop', {})).status).toBe(400);
    expect((await post('/1/write', { words: 'one thing more' })).status).toBe(400);
    const wrote = (await post('/1/write', { words: 'one thing more', unsent: null })).json<DesignCommentWritten>();
    expect(wrote).toMatchObject({ comment: { state: 'open' } });
    const { words, at: when } = wrote.comment?.says.at(-1) ?? nothing;
    const other = await post('/1/write', { words: 'ok', unsent: null });
    expect([other.status, other.json<DesignCommentWritten>()]).toEqual([
      200,
      { comment: wrote.comment, refused: expect.stringContaining('nothing was changed') },
    ]);
    expect((await post('/1/drop', { unsent: { words, at: when } })).json()).toEqual({
      comment: expect.objectContaining({ says: [expect.objectContaining({ words: 'say when', sent: true })] }),
    });
    const read = await world.host.request('GET', on(''), owner);
    expect(read.json<{ comments: object[] }>().comments).toHaveLength(1);
    const notes = (await world.store.get(id as never))?.history.flatMap(event =>
      event.type === 'note' ? event.text : [],
    );
    expect(notes).toContain('the owner sent 1 comment on the design');
    expect(notes).toContain('the owner settled comment 1 on the design');
  });

  test('comments larger together than one read: listed, approved, and its ferret is told', async () => {
    const told: string[] = [];
    const hearing = (view: AsksApiV2): AsksApiV2 =>
      new Proxy(through(view), {
        get: (target, property) => {
          if (property === 'tell') return async (_lead: string, line: string) => void told.push(line);
          const member = Reflect.get(target, property) as unknown;
          return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
        },
      });
    const world = await boot({ through: hearing });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    for (let nth = 0; nth < 15; nth += 1) {
      const body = { page: 'start', sha: shaOf(START), words: `${String(nth)} ${'"x" '.repeat(4_900)}` };
      expect((await world.host.request('POST', at(id, '/comments'), { body, ...owner })).status).toBe(200);
    }
    const states = async () =>
      (await world.host.request('GET', at(id, '/comments'), owner))
        .json<{ comments: { state: string }[] }>()
        .comments.map(each => each.state);
    expect(await states()).toEqual(Array.from({ length: 15 }, () => 'draft'));
    const said = await world.host.request('POST', at(id, '/approve'), { body: { version: 1 }, ...owner });
    expect(said.status).toBe(200);
    expect(await states()).toEqual(Array.from({ length: 15 }, () => 'open'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('They wrote 15 comments on its pages.');
  });

  test('a body over what a picture may be is refused before it is read whole', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    const refused = await send(world, id, { kind: 'picture', base64: 'A'.repeat(DESIGN_PART_BODY_BYTES) }, PNG);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
  });

  test('taken back: the item closes and the reason stands on the version', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    const taken = await world.host.request('POST', at(id, '/withdraw'), {
      body: { reason: 'smaller than I thought' },
      ...owner,
    });
    expect(taken.json<Answer>().design).toMatchObject({ state: 'withdrawn', words: 'smaller than I thought' });
    expect(world.openAsks()).toEqual([]);
  });

  test('a large task without a design leaves its Discovery as ever', async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    const moved = await world.host.request('POST', `/v1/board/tasks/${id}/stage`, {
      body: { stage: 'spec', discovery: { outcome: { outcome: 'clear' } } },
      ...owner,
    });
    expect(moved.status).toBe(200);
    expect(world.openAsks()).toEqual([]);
  });
});

describe('the line on the task that a design waits', () => {
  const LINE = 'A design waits for your yes. Approve is on this page.';
  /** A design that waits, and the line the road left on its task. */
  const marked = async () => {
    const world = await boot({ through });
    const id = await inDiscovery(world);
    await hand(world, id, { start: START });
    await world.store.write(id as never, async current => ({
      task: {
        ...(current as object),
        worldBlocks: [
          ...((current as { readonly worldBlocks?: readonly object[] }).worldBlocks ?? []),
          { kind: UNREAD_KIND, on: null, freedBy: 'by-hand', since: world.host.clock.now(), note: LINE },
        ],
      } as never,
      result: undefined,
    }));
    const lines = async () =>
      ((await world.store.get(id as never))?.worldBlocks ?? [])
        .filter(block => block.kind === UNREAD_KIND && block.freedAt === undefined)
        .map(block => block.note);
    expect(await lines()).toEqual([LINE]);
    return { world, id, lines };
  };

  test('ends with Approve on its page', async () => {
    const { world, id, lines } = await marked();
    const sent = await world.host.request('POST', at(id, '/approve'), { body: { version: 1 }, ...owner });
    expect([sent.status, await lines()]).toEqual([200, []]);
  });

  test.each(['approve', 'change', 'not-now'])('ends with "%s" on the agenda', async choice => {
    const { world, id, lines } = await marked();
    const ask = item(world, id, 1);
    await world.ownerAnswer(
      ask.id,
      choice,
      choice === 'change' ? 'less water' : undefined,
      'host',
      undefined,
      ask.version,
    );
    await deliver(world, ask.id);
    expect(await lines()).toEqual([]);
  });

  test('ends with the next version of it', async () => {
    const { world, id, lines } = await marked();
    expect((await hand(world, id, { start: `${START}\nLess.\n` })).status).toBe(200);
    expect(await lines()).toEqual([]);
  });
});

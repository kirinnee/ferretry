/**
 * Work wiring E22 end to end over BOTH real indexed sources: the board's `tasks_fts` (a real SQLite file in memory) and the
 * agenda's `asks_fts` (the real worker), through the real `BoardWorkSource`, `asksSource`, `AskSearch` and `WorkSearchService`.
 * What the reviewers' probes found (an id whatever its age, pages that repeat or skip, a count that tells what masking took,
 * a ferret reading what it may not, a qualified topic) is proved here on the stores themselves, not on stubs.
 */
import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { systemClock } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { AskSearch } from '../../../../../core/asks/daemon/find/search.ts';
import { asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { SECRET, seed, write } from '../../../../../core/asks/tests/support/daemon/find-rig.ts';
import { vaultLikeRedaction } from '../../../../../core/asks/tests/support/daemon/vault-like-scope.ts';
import { asksSource } from '../../../../conversation/daemon/search/adapters/asks-source.ts';
import { WorkSearchService } from '../../../../conversation/daemon/search/lib/service.ts';
import { buildSearch } from '../../../../conversation/daemon/search/index.ts';
import { FakeRedaction } from '../../../../conversation/tests/support/work.ts';
import { WorkSearchQuerySchema } from '../../../../conversation/contract/index.ts';
import type { Task } from '../../../contract/index.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { BoardWorkSource } from '../../../daemon/adapters/work-source.ts';
import { boardTask } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const NOW_MS = Date.parse('2026-12-10T12:00:00.000Z');
const DAY_MS = 86_400_000;
const iso = (daysAgo: number): string => new Date(NOW_MS - daysAgo * DAY_MS).toISOString();
const query = (q: string, rest: Record<string, unknown> = {}) => WorkSearchQuerySchema.parse({ q, ...rest });
const idNumber = (ref: string): number => Number(ref.slice(1));
const noBoard = { snapshot: async () => ({ cards: [], laneSets: new Map() }) };

/** A board in memory, with its tasks written the way the store writes them (the triggers keep `tasks_fts` current). */
const boardDb = (): Database => {
  const db = new Database(':memory:');
  for (const statement of BOARD_DB_SCHEMA) db.run(statement);
  return db;
};
const put = (db: Database, task: Task, touched = 0, category: 'active' | 'closed' = 'active'): void => {
  db.run(INSERT_TASK_SQL, cardParams(cardRow(task, category, () => true)) as never);
  db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', [iso(touched), task.id]);
};
const boardSource = (db: Database, latencyMs = 0) => {
  const search = new TaskSearch(
    {
      page: async (sql, params) => {
        if (latencyMs > 0) await new Promise(resolve => setTimeout(resolve, latencyMs));
        return ok(db.query(sql).all(...((params ?? []) as never[])) as never);
      },
      // The index of an empty in-memory file is built as it stands, so the first search never fills it.
      mutate: async () => err({ kind: 'failed', message: 'nothing to fill' }),
    },
    { clock: systemClock() },
  );
  return new BoardWorkSource(noBoard, {
    find: async request => await search.find(request),
    texts: async (ids, deadline) => await search.texts(ids, deadline),
    laneSets: async () => new Map(),
  });
};

const REACH = {
  // The ferret itself, or its lead (`lead` over `sub`): the rule of `mayTouch` in the agenda context.
  mayTouch: async (caller: string, target: string) => caller === target || (caller === 'lead' && target === 'sub'),
  startedByWarden: async () => false,
};
const asksPort = (secrets: readonly string[] = [SECRET]): Required<Pick<AsksApiV2, 'find' | 'show' | 'search'>> => {
  const view = rig.service().view('plugin-a');
  const search = new AskSearch({
    store: rig.store(),
    clock: { now: () => iso(0) },
    redaction: vaultLikeRedaction(secrets),
    reach: REACH as never,
  });
  return { ...view, search: (q: never, o?: never) => search.search(q, o) } as never;
};
const serviceOf = (db: Database, options: { redaction?: FakeRedaction; latencyMs?: number; budgetMs?: number } = {}) =>
  new WorkSearchService({
    sources: [asksSource(asksPort()), boardSource(db, options.latencyMs)],
    redaction: options.redaction ?? new FakeRedaction(),
    now: () => NOW_MS,
    warn: () => undefined,
    ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
  });
const close = (ref: string, raisedDaysAgo: number, closedDaysAgo: number) =>
  write(rig, [
    {
      sql: "UPDATE asks SET state = 'answered', raised_at = ?, closed_at = ? WHERE id = ?",
      params: [iso(raisedDaysAgo), iso(closedDaysAgo), idNumber(ref)],
    },
  ]);

describe('the agenda as a work source, through the real store', () => {
  test('lists every ask as work, and finds one by its id with a point read (an unknown id and a non-id find nothing)', async () => {
    // More than one page of the listing (200 a page): every page is read.
    const refs = await seed(rig, 205, n => ({ title: `Listed ${n}` }));
    const source = asksSource(asksPort());
    // A port with no search of its own is still a source: listed and looked up, with no search of its own.
    expect(asksSource({ ...asksPort(), search: undefined }).search).toBeUndefined();
    const works = (await source.list?.()) ?? [];
    expect(works.length).toBeGreaterThanOrEqual(205);
    expect(works.map(work => work.identity.id)).toEqual(expect.arrayContaining(refs as string[]));
    // The same row reads as the same work object: the service re-indexes by identity.
    expect(await source.list?.()).toEqual(works);
    const [one] = (await source.lookup?.(`^${String(refs[0])}`)) ?? [];
    expect(one?.identity.id).toBe(refs[0]);
    expect(await source.lookup?.('A9999999')).toEqual([]);
    expect(await source.lookup?.('listed')).toEqual([]);
  });
});

describe('an id names its item whatever its age, in each store', () => {
  test('a task closed 60 days ago is found by F291, &F291 and #F291; found by words only with `all`', async () => {
    const db = boardDb();
    put(db, boardTask({ id: 'F291', title: 'Ancient decision' }), 60, 'closed');
    const service = serviceOf(db);
    for (const q of ['F291', '&F291', '#F291', 'f291'])
      expect((await service.search(query(q))).hits.map(hit => hit.id)).toEqual(['F291']);
    expect((await service.search(query('ancient'))).hits).toEqual([]);
    expect((await service.search(query('ancient', { all: true }))).hits.map(hit => hit.id)).toEqual(['F291']);
  });

  test('an ask answered 60 days ago is found by A1, ^A1 and !A1, even though it was raised longer ago', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'Old decision about the zinc rollout' }));
    await close(ref as string, 200, 60);
    const service = serviceOf(boardDb());
    for (const q of [ref as string, `^${String(ref)}`, `!${String(ref)}`])
      expect((await service.search(query(q))).hits.map(hit => hit.id)).toEqual([ref as string]);
    expect((await service.search(query('zinc'))).hits).toEqual([]);
    expect((await service.search(query('zinc', { all: true }))).hits.map(hit => hit.id)).toEqual([ref as string]);
  });

  test('an id still honours the filters: it names the item, not a state', async () => {
    const db = boardDb();
    put(db, boardTask({ id: 'F292', title: 'Another ancient one' }), 60, 'closed');
    expect((await serviceOf(db).search(query('F292', { state: 'open' }))).hits).toEqual([]);
  });
});

describe('one stable ranking: the pages of a search are disjoint and complete', () => {
  test('three cards titled Relay, raised Oct 1, 10 and 29: three pages of one are the one page of three', async () => {
    const db = boardDb();
    put(db, boardTask({ id: 'F1', title: 'Relay' }), 40 - 30);
    put(db, boardTask({ id: 'F2', title: 'Relay' }), 20);
    put(db, boardTask({ id: 'F3', title: 'Relay' }), 1);
    const service = serviceOf(db);
    const whole = (await service.search(query('relay', { limit: 3 }))).hits.map(hit => hit.id);
    const pages: string[] = [];
    for (const offset of [0, 1, 2])
      pages.push(...(await service.search(query('relay', { limit: 1, offset }))).hits.map(hit => hit.id));
    expect(new Set(whole).size).toBe(3);
    expect(pages).toEqual(whole);
  });

  test('three asks (two answered yesterday, one open with a long title): paged limit 1 equals one page of 3', async () => {
    const refs = await seed(rig, 3, n => ({
      title: n === 3 ? 'Relay alpha beta gamma delta epsilon zeta eta theta' : 'Relay',
    }));
    await close(refs[0] as string, 5, 1);
    await close(refs[1] as string, 5, 1);
    const service = serviceOf(boardDb());
    const whole = (await service.search(query('relay', { limit: 3 }))).hits.map(hit => hit.id);
    const pages: string[] = [];
    for (const offset of [0, 1, 2])
      pages.push(...(await service.search(query('relay', { limit: 1, offset }))).hits.map(hit => hit.id));
    expect(whole).toHaveLength(3);
    expect(pages).toEqual(whole);
    expect(new Set(pages).size).toBe(3);
  });

  test('a cursor the answer named is accepted, and carries on where the page ended', async () => {
    const db = boardDb();
    for (const n of [1, 2, 3, 4]) put(db, boardTask({ id: `F${n}`, title: 'Cursor word' }), n);
    const service = serviceOf(db);
    const first = await service.search(query('cursor', { limit: 2 }));
    const second = await service.search(query('cursor', { limit: 2, cursor: first.next }));
    expect([...first.hits, ...second.hits].map(hit => hit.id).sort()).toEqual(['F1', 'F2', 'F3', 'F4']);
    expect(second).not.toHaveProperty('next');
  });
});

describe('the text the index holds is the text the ranking reads', () => {
  test('"alert staging" finds "Alerts staging", and a clarification’s words find the task', async () => {
    const db = boardDb();
    put(
      db,
      boardTask({
        id: 'F10',
        title: 'Alerts staging',
        clarifications: [{ text: 'wombat investigation', at: iso(1) }] as never,
      }),
    );
    const service = serviceOf(db);
    expect((await service.search(query('alert staging'))).hits.map(hit => hit.id)).toEqual(['F10']);
    expect((await service.search(query('wombat'))).hits.map(hit => hit.id)).toEqual(['F10']);
  });
});

describe('what masking took out is neither found, counted nor hinted at (G164, both indexes)', () => {
  const secret = 'sk-live-0123456789abcdef-secret-quokka';
  test('a term the vault removes answers exactly like a term nobody wrote', async () => {
    const db = boardDb();
    put(db, boardTask({ id: 'F20', title: 'Deploy keys', summary: `the key is ${secret}` }), 100, 'closed');
    await seed(rig, 1, () => ({ title: 'Rotate keys', why: `use ${secret} for the gateway` }));
    const redaction = new FakeRedaction();
    redaction.values = [secret];
    const asks = new AskSearch({
      store: rig.store(),
      clock: { now: () => iso(0) },
      redaction: vaultLikeRedaction([secret]),
    });
    const service = new WorkSearchService({
      sources: [
        asksSource({ ...rig.service().view('plugin-a'), search: (q: never, o?: never) => asks.search(q, o) } as never),
        boardSource(db),
      ],
      redaction,
      now: () => NOW_MS,
      warn: () => undefined,
    });
    for (const extra of [{ all: false }, { all: true }, { limit: 1 }, {}]) {
      const hidden = await service.search(query(secret, extra));
      const guess = await service.search(query(`${secret}x`.replace('quokka', 'quokkb'), extra));
      expect(hidden).toEqual(guess);
      expect(hidden).toMatchObject({ hits: [], total: 0 });
      expect(hidden).not.toHaveProperty('more');
    }
    // The words beside the secret still find their items, and the older closed one is counted only as masked.
    expect((await service.search(query('deploy', { all: false }))).olderHidden).toBe(1);
  });
});

describe('who may read an ask: the caller decides before anything is matched (both entry points)', () => {
  const WARDEN = 'FIXTURE investigator says the stranger spent $987.654 narwhalx';
  let flag = '';
  let own = '';
  let lines: ReturnType<typeof buildSearch>;
  const as = (ferret: string | undefined, call: object = {}) =>
    ({
      ...call,
      ...(ferret === undefined ? {} : { credential: { tokenClass: 'ferret', ferret } }),
    }) as never;
  const get = (q: string, ferret?: string) =>
    lines.routes['GET /v1/search'](
      as(ferret, {
        request: { query: new Map([['q', [q]]]), headers: new Map(), text: async () => '' },
        params: new Map(),
      }),
    );

  test('is arranged: a Warden flag about `sub`, an ask of its own, and a task with the same word', async () => {
    flag = await rig
      .service()
      .view('warden')
      .raise(
        {
          kind: 'notice',
          title: 'Warden flag for sub',
          why: WARDEN,
          howToResolve: 'FIXTURE remedy narwhalx',
          context: 'FIXTURE context narwhalx',
          about: { kind: 'ferret', ref: 'sub' },
          raisedBy: 'daemon',
        },
        { requestId: 'real-w1' },
      );
    own = (await seed(rig, 1, () => ({ title: 'narwhalx own ask', raisedBy: 'agent', from: 'sub' })))[0] as string;
    const db = boardDb();
    put(db, boardTask({ id: 'F30', title: 'narwhalx task' }));
    lines = buildSearch({
      asks: asksPort(),
      redaction: vaultLikeRedaction([SECRET]) as never,
      sources: () => [boardSource(db)],
      now: () => NOW_MS,
      warn: () => undefined,
    });
    expect(flag).toMatch(/^A/u);
  });

  const idsOf = async (q: string, ferret?: string): Promise<string[]> =>
    (JSON.parse((await get(q, ferret)).body) as { hits: { id: string }[] }).hits.map(hit => hit.id).sort();

  test('GET /v1/search: the owner reads everything; the ferret itself and its lead the flag as three sentences; a stranger neither', async () => {
    expect(await idsOf('narwhalx')).toEqual(['F30', flag, own].sort());
    expect(await idsOf('narwhalx', 'sub')).toEqual(['F30', own].sort());
    expect(await idsOf('narwhalx', 'lead')).toEqual(['F30', own].sort());
    expect(await idsOf('narwhalx', 'other')).toEqual(['F30']);
    const projected = JSON.parse((await get('warden', 'sub')).body) as { hits: { id: string; title: string }[] };
    expect(projected.hits.map(hit => hit.id)).toEqual([flag]);
    expect(projected.hits[0]?.title).toBe('The Warden has a flag on your work.');
    expect(JSON.stringify(projected)).not.toMatch(/987\.654|FIXTURE|Warden flag for sub/u);
  });

  test('GET /v1/search: a count or a snippet never says the stranger’s flag exists', async () => {
    const stranger = JSON.parse((await get('narwhalx', 'other')).body) as Record<string, unknown>;
    const absent = JSON.parse((await get('zzzzabsentword', 'other')).body) as Record<string, unknown>;
    expect(stranger.total).toBe(1);
    expect(JSON.stringify(stranger)).not.toMatch(/Warden|987\.654/u);
    expect(absent).toMatchObject({ hits: [], total: 0 });
  });

  test('the topic and the related check resolve through the same projection: a ferret that may not read an ask cannot name its topic or be offered it', async () => {
    const topic = (ferret?: string) =>
      lines.routes['GET /v1/search'](
        as(ferret, {
          request: {
            query: new Map([
              ['q', ['narwhalx']],
              ['topic', [`sub/${own}`]],
            ]),
            headers: new Map(),
            text: async () => '',
          },
          params: new Map(),
        }),
      );
    const byTopic = async (ferret?: string) =>
      (JSON.parse((await topic(ferret)).body) as { hits: { id: string }[] }).hits.map(hit => hit.id);
    // The bare id resolves to the key of the ask its caller may read; the item itself is on that ferret's board.
    const bare = (ferret: string | undefined, id: string) =>
      lines.routes['GET /v1/search'](
        as(ferret, {
          request: {
            query: new Map([
              ['q', ['narwhalx']],
              ['topic', [id]],
            ]),
            headers: new Map(),
            text: async () => '',
          },
          params: new Map(),
        }),
      );
    expect(
      (JSON.parse((await bare(undefined, own)).body) as { hits: { id: string }[] }).hits.map(hit => hit.id),
    ).toEqual([own]);
    expect((JSON.parse((await bare('other', own)).body) as { hits: { id: string }[] }).hits).toEqual([]);
    expect(await byTopic('sub')).toEqual([own]);
    // The related check offers a ferret only the asks it reads whole.
    const related = async (ferret: string) =>
      JSON.parse(
        (
          await lines.routes['POST /v1/search/related'](
            as(ferret, {
              request: {
                query: new Map(),
                headers: new Map(),
                text: async () => JSON.stringify({ kind: 'ask', title: 'narwhalx own ask', ask: 'narwhalx' }),
              },
              params: new Map(),
            }),
          )
        ).body,
      ) as { matches: { hit: { id: string } }[] };
    expect((await related('sub')).matches.map(match => match.hit.id)).toContain(own);
    expect((await related('other')).matches.map(match => match.hit.id)).not.toContain(own);
  });

  test('search_work: the same projection for an agent’s own tool call', async () => {
    const result = await lines.tools.search_work(as('sub'), { query: 'warden' });
    expect(result.text).toContain('The Warden has a flag on your work.');
    expect(result.text).not.toMatch(/987\.654|FIXTURE/u);
    const stranger = await lines.tools.search_work(as('other'), { query: 'narwhalx' });
    expect(stranger.text).not.toMatch(/Warden|987\.654/u);
    const owner = await lines.tools.search_work(as(undefined), { query: 'narwhalx' });
    expect(owner.text).toContain('Warden flag for sub');
  });
});

describe('a topic is the board’s own key, <ferret>/<ask id>, end to end', () => {
  test('two top tasks tagged lead/A7 and other/A7 are told apart; a bare id is resolved against the asks store', async () => {
    const [topicRef] = await seed(rig, 1, () => ({ title: 'Quartzite topic', raisedBy: 'agent', from: 'lead' }));
    const id = topicRef as string;
    const db = boardDb();
    put(db, workTask({ stage: 'spec', topic: { ferret: 'lead', id } }, { id: 'F40', title: 'Quartzite alpha' }));
    put(db, workTask({ stage: 'spec', topic: { ferret: 'other', id } }, { id: 'F41', title: 'Quartzite beta' }));
    put(
      db,
      boardTask({ id: 'F42', title: 'Quartzite child', parent: { id: 'F40', machineId: boardTask().machineId } }),
    );
    const service = new WorkSearchService({
      sources: [asksSource(asksPort()), boardSource(db)],
      redaction: new FakeRedaction(),
      now: () => NOW_MS,
      warn: () => undefined,
      resolveTopic: async (bare, caller) => {
        const found = await asksPort().search({
          q: bare,
          named: bare,
          state: 'all',
          limit: 1,
          ...(caller === undefined ? {} : { caller }),
        });
        return found.hits[0]?.ask.from === undefined
          ? ({ kind: 'missing' } as const)
          : ({ kind: 'found', key: `${found.hits[0].ask.from}/${bare}` } as const);
      },
    });
    const ids = async (topic: string) =>
      (await service.search(query('quartzite', { topic }))).hits.map(hit => hit.id).sort();
    expect(await ids(`lead/${id}`)).toEqual(['F40', 'F42', id].sort());
    expect(await ids(`other/${id}`)).toEqual(['F41']);
    expect(await ids(id)).toEqual(['F40', 'F42', id].sort());
    expect(await ids('lead/A99999')).toEqual([]);
    expect(await ids('A99999')).toEqual([]);
  });
});

describe('the older matches the window left out are counted from the authorized, masked ones', () => {
  test('an ask answered Aug 2 and found by its title is counted when `all` is false; an id finds it anyway', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'Marmot housing decision' }));
    await close(ref as string, 120, 100);
    const service = serviceOf(boardDb());
    const hidden = await service.search(query('marmot', { all: false }));
    expect(hidden).toMatchObject({ hits: [], total: 0, olderHidden: 1 });
    expect((await service.search(query('marmot'))).olderHidden).toBeUndefined();
    expect((await service.search(query('marmot', { all: true }))).hits.map(hit => hit.id)).toEqual([ref as string]);
    expect((await service.search(query(String(ref), { all: false }))).hits.map(hit => hit.id)).toEqual([ref as string]);
  });

  test('an ask raised Aug 1 and answered Oct 28 is IN the window (it was touched when it closed)', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'Ibex pasture decision' }));
    await close(ref as string, 130, 3);
    const answer = await serviceOf(boardDb()).search(query('ibex', { all: false }));
    expect(answer.hits.map(hit => hit.id)).toEqual([ref as string]);
    expect(answer.olderHidden).toBe(0);
    expect(answer.hits[0]?.updatedAt as string).toBe(iso(3));
  });
});

describe('one deadline carries every read, and what was read before is kept', () => {
  test('a slow board does not hold the answer: the agenda’s hits arrive with `partial`, and the CLI-visible flags say so', async () => {
    await seed(rig, 1, () => ({ title: 'Gharial deadline ask' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F50', title: 'Gharial deadline task' }));
    const service = serviceOf(db, { latencyMs: 80, budgetMs: 60 });
    const answer = await service.search(query('gharial'));
    expect(answer.hits.some(hit => hit.kind === 'ask')).toBe(true);
    expect(answer).toMatchObject({ partial: true });
  });

  test('an answer that was not late says neither', async () => {
    const db = boardDb();
    put(db, boardTask({ id: 'F51', title: 'Okapi prompt task' }));
    const answer = await serviceOf(db).search(query('okapi'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['F51']);
    expect(answer).not.toHaveProperty('partial');
  });
});

describe('a ferret finds its own ask when hundreds it may not read rank above it (WorkSearchService, with a caller)', () => {
  const refs: { own: string[] } = { own: [] };

  test('is arranged: 305 machine asks and 305 asks of other ferrets that rank first, and two asks of `sub` that rank last', async () => {
    await seed(rig, 305, () => ({ title: 'zibelline zibelline zibelline' }));
    await seed(rig, 305, n => ({
      title: 'zibelline zibelline zibelline',
      raisedBy: 'agent',
      from: `crowd${Math.floor(n / 10)}`,
    }));
    refs.own = await seed(rig, 2, n => ({
      title: `other words ${n}`,
      why: 'the zibelline of mine and many more words here to pad it',
      raisedBy: 'agent',
      from: 'sub',
    }));
    expect(refs.own).toHaveLength(2);
  });

  test('the ferret and its lead find both; the owner finds the first 300 and is told there is more; a stranger finds none', async () => {
    const service = serviceOf(boardDb());
    const find = async (ferret?: string) =>
      await service.search(query('zibelline', { limit: 50 }), ferret === undefined ? {} : { ferret });
    expect((await find('sub')).hits.map(hit => hit.id).sort()).toEqual([...refs.own].sort());
    expect((await find('lead')).hits.map(hit => hit.id).sort()).toEqual([...refs.own].sort());
    const sub = await find('sub');
    expect(sub).toMatchObject({ total: 2 });
    expect(sub.more).toBeUndefined();
    const owner = await find();
    expect(owner.total).toBe(300);
    expect(owner.more).toBe(true);
    const stranger = await find('other');
    expect(stranger).toMatchObject({ hits: [], total: 0 });
    expect(stranger.more).toBeUndefined();
  });
});

describe('round 4: one matcher, the caller’s audience in the index, and one deadline (both real stores)', () => {
  const reachWith = (over: Partial<typeof REACH>) => ({ ...REACH, ...over });
  const serviceWithReach = (db: Database, reach: unknown, budgetMs?: number) => {
    const view = rig.service().view('plugin-a');
    const search = new AskSearch({
      store: rig.store(),
      clock: { now: () => iso(0) },
      redaction: vaultLikeRedaction([SECRET]),
      reach: reach as never,
    });
    const port = { ...view, search: (q: never, o?: never) => search.search(q, o) } as never;
    return new WorkSearchService({
      sources: [asksSource(port), boardSource(db)],
      redaction: new FakeRedaction(),
      now: () => NOW_MS,
      warn: () => undefined,
      ...(budgetMs === undefined ? {} : { budgetMs }),
    });
  };

  test('a Hangul title is found by its own words in both stores (the index and the query read one syllable the same way)', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: '배포 계획 r4hangul', why: 'plain' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F700', title: '배포 계획 r4hangul' }));
    const answer = await serviceOf(db).search(query('배포'));
    expect(answer.hits.map(hit => hit.id).sort()).toEqual(['F700', ref as string].sort());
  });

  test('a first word that only STARTS some words loses nothing: `art relay` finds the long title among 305 lookalikes, in each store', async () => {
    await seed(rig, 1, () => ({ title: 'art relay long ask title', why: 'plain' }));
    await seed(rig, 305, () => ({ title: 'artifact artifact artifact relay', why: 'plain' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F701', title: 'art relay long task title' }));
    for (let n = 0; n < 305; n += 1)
      put(db, boardTask({ id: `F${String(800 + n)}`, title: 'artifact artifact artifact relay' }));
    const service = serviceOf(db);
    for (const kind of ['ask', 'card'] as const) {
      const answer = await service.search(query('art relay', { kind, limit: 50 }));
      expect(answer.hits.length).toBe(50);
      expect(answer.total).toBeGreaterThan(50);
    }
  });

  test('a Warden notice is found by the words a ferret is shown, and by no word of the original', async () => {
    const flag = await rig
      .service()
      .view('warden')
      .raise(
        {
          kind: 'notice',
          title: 'Unusual activity r4notice',
          why: 'FIXTURE the investigator saw r4notice',
          howToResolve: 'FIXTURE remedy',
          about: { kind: 'ferret', ref: 'sub' },
          raisedBy: 'daemon',
        },
        { requestId: 'real-r4-flag' },
      );
    const service = serviceOf(boardDb());
    const find = async (q: string, ferret?: string) =>
      (await service.search(query(q), ferret === undefined ? {} : { ferret })).hits.map(hit => hit.id);
    expect(await find('flag', 'sub')).toContain(flag);
    expect(await find(flag, 'sub')).toEqual([flag]);
    expect(await find('r4notice', 'sub')).toEqual([]);
    expect(await find('unusual', 'sub')).toEqual([]);
    expect(await find('r4notice')).toContain(flag);
    expect(await find('flag', 'other')).not.toContain(flag);
  });

  test('a lineage lookup that takes 750 ms holds neither store past the budget: the board’s hit arrives with partial and more', async () => {
    await seed(rig, 1, () => ({ title: 'r4deadlineprobe ask', raisedBy: 'agent', from: 'sub' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F702', title: 'r4deadlineprobe task' }));
    const slow = reachWith({
      mayTouch: async () => await new Promise(resolve => setTimeout(() => resolve(true), 750)),
    });
    const answer = await serviceWithReach(db, slow, 150).search(query('r4deadlineprobe'), { ferret: 'sub' });
    expect(answer.hits.map(hit => hit.id)).toEqual(['F702']);
    expect(answer).toMatchObject({ partial: true });
  });

  test('a Warden-origin lookup that takes 750 ms is bounded too: its asks read as notices, and the answer says partial', async () => {
    await seed(rig, 1, () => ({ title: 'r4originprobe ask', raisedBy: 'agent', from: 'sub' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F703', title: 'r4originprobe task' }));
    const slow = reachWith({
      startedByWarden: async () => await new Promise(resolve => setTimeout(() => resolve(false), 750)),
    });
    const answer = await serviceWithReach(db, slow, 150).search(query('r4originprobe'), { ferret: 'sub' });
    expect(answer.hits.map(hit => hit.id)).toEqual(['F703']);
    expect(answer).toMatchObject({ partial: true });
  });
});

describe('round 5: honest paging, a resolver that cannot tell, and words as typed (both real stores)', () => {
  const walk = async (service: WorkSearchService, q: string, rest: Record<string, unknown>) => {
    const ids: string[] = [];
    const pages: Awaited<ReturnType<WorkSearchService['search']>>[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.search(query(q, { ...rest, ...(cursor === undefined ? {} : { cursor }) }));
      pages.push(page);
      ids.push(...page.hits.map(hit => hit.id));
      cursor = page.next;
      expect(page.more === true).toBe(cursor !== undefined);
    } while (cursor !== undefined && pages.length < 100);
    return { ids, pages };
  };

  test('a cursor walk reaches the last of exactly 300 tasks (one store), with no more and no next on the last page', async () => {
    const db = boardDb();
    for (let n = 1; n <= 300; n += 1) put(db, boardTask({ id: `F${String(n)}`, title: 'Saffron schedule' }), n % 20);
    const { ids, pages } = await walk(serviceOf(db), 'saffron', { kind: 'card', limit: 20 });
    expect(new Set(ids).size).toBe(300);
    expect(pages.every(page => page.total === 300)).toBe(true);
    expect(pages.at(-1)).not.toHaveProperty('more');
    expect(pages.at(-1)).not.toHaveProperty('truncated');
  });

  test('301 tasks: the window keeps 300, the answer says truncated, and the cursors still walk to the end', async () => {
    const db = boardDb();
    for (let n = 1; n <= 301; n += 1) put(db, boardTask({ id: `F${String(n)}`, title: 'Saffron schedule' }));
    const { ids, pages } = await walk(serviceOf(db), 'saffron', { kind: 'card', limit: 20 });
    expect(new Set(ids).size).toBe(300);
    expect(pages.every(page => page.truncated === true && page.total === 300)).toBe(true);
    expect(pages.at(-1)).not.toHaveProperty('next');
  });

  test('300 tasks and 300 asks (both stores): the walk reaches all 600', async () => {
    await seed(rig, 300, () => ({ title: 'Saffron schedule' }));
    const db = boardDb();
    for (let n = 1; n <= 300; n += 1) put(db, boardTask({ id: `F${String(n)}`, title: 'Saffron schedule' }));
    const { ids, pages } = await walk(serviceOf(db), 'saffron', { limit: 50 });
    expect(new Set(ids).size).toBe(600);
    expect(pages.every(page => page.total === 600)).toBe(true);
    expect(pages.at(-1)).not.toHaveProperty('next');
  });

  const cherokeeAndGeorgian = [
    ['Cherokee', 'ᎠᎡ'],
    ['Georgian', 'ᲐᲑ'],
  ] as const;
  test.each(cherokeeAndGeorgian)('%s: a title is found by its own letters in both stores', async (_script, word) => {
    const [ref] = await seed(rig, 1, () => ({ title: `${word} agenda`, why: 'plain' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F7000', title: `${word} task` }));
    const answer = await serviceOf(db).search(query(word));
    expect(answer.hits.map(hit => hit.id).sort()).toEqual(['F7000', ref as string].sort());
  });

  describe('a bare topic whose lookup cannot tell', () => {
    const topicWorld = async () => {
      const [ref] = await seed(rig, 1, () => ({ title: 'Marigold topic', raisedBy: 'agent', from: 'lead' }));
      const db = boardDb();
      put(
        db,
        workTask(
          { stage: 'spec', topic: { ferret: 'lead', id: ref as string } },
          { id: 'F7100', title: 'Marigold schedule' },
        ),
      );
      return { id: ref as string, db };
    };
    const production = (db: Database, search: (q: never, o?: never) => Promise<unknown>, budgetMs?: number) =>
      buildSearch({
        asks: { ...rig.service().view('plugin-a'), search } as never,
        redaction: vaultLikeRedaction([SECRET]) as never,
        sources: () => [boardSource(db)],
        now: () => NOW_MS,
        warn: () => undefined,
        ...(budgetMs === undefined ? {} : { budgetMs }),
      }).service;
    const real = (q: never, o?: never) =>
      new AskSearch({
        store: rig.store(),
        clock: { now: () => iso(0) },
        redaction: vaultLikeRedaction([SECRET]),
        reach: REACH as never,
      }).search(q, o);

    test('a healthy lookup finds the task; a genuinely missing topic is an empty answer that says nothing is partial', async () => {
      const { id, db } = await topicWorld();
      const service = production(db, real);
      expect((await service.search(query('marigold', { topic: id }))).hits.map(hit => hit.id)).toContain('F7100');
      const missing = await service.search(query('marigold', { topic: 'A99999' }));
      expect(missing).toMatchObject({ hits: [], total: 0 });
      expect(missing).not.toHaveProperty('partial');
    });

    test('a busy agenda, a lookup that never answers, and a slow lineage read all make the answer partial, never an empty one', async () => {
      const { id, db } = await topicWorld();
      const busy = await production(db, async () => ({ hits: [], more: true, partial: true })).search(
        query('marigold', { topic: id }),
      );
      expect(busy).toMatchObject({ hits: [], total: 0, partial: true });
      const hung = await production(db, () => new Promise(() => undefined), 100).search(
        query('marigold', { topic: id }),
      );
      expect(hung).toMatchObject({ hits: [], total: 0, partial: true });
      const slow = production(
        db,
        (q, o) =>
          new AskSearch({
            store: rig.store(),
            clock: { now: () => iso(0) },
            redaction: vaultLikeRedaction([SECRET]),
            reach: reachOf(async () => await new Promise(resolve => setTimeout(() => resolve(true), 750))) as never,
          }).search(q, o),
        150,
      );
      expect(await slow.search(query('marigold', { topic: id }), { ferret: 'sub' })).toMatchObject({
        hits: [],
        partial: true,
      });
      const absent = production(db, undefined as never);
      expect(await absent.search(query('marigold', { topic: id }))).toMatchObject({ partial: true });
    });
  });
});

const reachOf = (mayTouch: (caller: string, target: string) => Promise<boolean>) => ({ ...REACH, mayTouch });

describe('round 6: a partial page names no cursor, a cursor keeps its instant, and long agenda text is found (both real stores)', () => {
  /** The agenda as one that can be told to be busy: what a worker too busy to read answers. */
  const flaky = (state: { busy: boolean }): ReturnType<typeof asksPort> => {
    const real = asksPort();
    return {
      ...real,
      search: async (q: never, o?: never) =>
        state.busy ? { hits: [], more: true, partial: true } : await real.search(q, o),
    };
  };
  const walkIds = async (service: WorkSearchService, q: string): Promise<string[]> => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.search(query(q, { limit: 1, ...(cursor === undefined ? {} : { cursor }) }));
      expect(page).not.toHaveProperty('partial');
      ids.push(...page.hits.map(hit => hit.id));
      cursor = page.next;
    } while (cursor !== undefined && ids.length < 10);
    return ids;
  };

  test('a busy agenda makes a page partial with no cursor, and the same request once it is back walks every hit once', async () => {
    const [ask] = await seed(rig, 1, () => ({ title: 'Cardamom question', why: 'plain' }));
    const db = boardDb();
    put(db, boardTask({ id: 'F1', title: 'Cardamom plan' }), 3);
    put(db, boardTask({ id: 'F2', title: 'Cardamom plan' }), 2);
    const state = { busy: true };
    const service = new WorkSearchService({
      sources: [asksSource(flaky(state)), boardSource(db)],
      redaction: new FakeRedaction(),
      now: () => NOW_MS,
      warn: () => undefined,
    });
    const first = await service.search(query('cardamom', { limit: 1 }));
    expect(first).toMatchObject({ partial: true });
    expect(first.hits).toHaveLength(1);
    expect(first).not.toHaveProperty('next');
    expect(first).not.toHaveProperty('more');
    state.busy = false;
    const whole = (await service.search(query('cardamom', { limit: 50 }))).hits.map(hit => hit.id);
    expect(whole).toContain(ask as string);
    expect(await walkIds(service, 'cardamom')).toEqual(whole);
  });

  test('a cursor is judged at the instant its search began: a window edge crossed between pages moves nothing', async () => {
    const db = boardDb();
    // F1 was closed half a second inside the 30-day window, F2 a day inside it, and each holds the word.
    put(db, boardTask({ id: 'F1', title: 'Turmeric plan' }), 0, 'closed');
    put(db, boardTask({ id: 'F2', title: 'Other', brief: 'turmeric' }), 0, 'closed');
    db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', [new Date(NOW_MS - 30 * DAY_MS + 500).toISOString(), 'F1']);
    db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', [new Date(NOW_MS - 29 * DAY_MS).toISOString(), 'F2']);
    const clock = { ms: NOW_MS };
    const service = new WorkSearchService({
      sources: [boardSource(db)],
      redaction: new FakeRedaction(),
      now: () => clock.ms,
      warn: () => undefined,
    });
    const fresh = (await service.search(query('turmeric', { limit: 50 }))).hits.map(hit => hit.id);
    expect(fresh).toEqual(['F1', 'F2']);
    const first = await service.search(query('turmeric', { limit: 1 }));
    expect(first.hits.map(hit => hit.id)).toEqual(['F1']);
    clock.ms += 1_000;
    const second = await service.search(query('turmeric', { limit: 1, cursor: first.next }));
    expect(second.hits.map(hit => hit.id)).toEqual(['F2']);
    // Without the cursor's instant, the next second would have taken F1 out of the window and answered the same page differently.
    expect((await service.search(query('turmeric', { limit: 50 }))).hits.map(hit => hit.id)).toEqual(['F2']);
  });

  test('a word far into a valid agenda tab, in any of its tabs, and far into its context is found, shown and ranked', async () => {
    const [tab, tabs, context] = await seed(rig, 3, n => ({
      title: `Paprika agenda ${n}`,
      why: 'plain',
      ...(n === 1 ? { tabs: [{ name: 'Plan', body: `${'preflight '.repeat(200)}saffronmarigoldtail` }] } : {}),
      ...(n === 2
        ? {
            tabs: [
              { name: 'One', body: 'filler '.repeat(4_000) },
              { name: 'Two', body: `${'filler '.repeat(4_000)}paprikatwotab` },
            ],
          }
        : {}),
      ...(n === 3 ? { context: `${'padding '.repeat(2_000)}paprikacontext` } : {}),
    }));
    const service = serviceOf(boardDb());
    const hit = async (q: string) => (await service.search(query(q))).hits;
    expect((await hit('saffronmarigoldtail')).map(found => found.id)).toEqual([tab as string]);
    expect((await hit('paprikatwotab')).map(found => found.id)).toEqual([tabs as string]);
    expect((await hit('paprikacontext')).map(found => found.id)).toEqual([context as string]);
    // What it shows of the long text is the line the word is on, not nothing.
    expect((await hit('saffronmarigoldtail'))[0]?.match.line).toContain('saffronmarigoldtail');
  });
});

describe('a long text, in each real store: read whole for the page, masked as a whole, then cut', () => {
  const image = `data:image/png;base64,${'QUJD'.repeat(17_500)}`;
  const pad = (words: number): string => 'padding '.repeat(words);
  const redaction = (): FakeRedaction => {
    const fake = new FakeRedaction();
    fake.values = [SECRET];
    return fake;
  };
  /** One task and one ask holding the same text in a long field. */
  const both = async (title: string, text: string): Promise<{ db: Database; ask: string }> => {
    const db = boardDb();
    put(db, boardTask({ id: 'F700', title, brief: text }));
    const [ask] = await seed(rig, 1, () => ({ title, why: 'plain', tabs: [{ name: 'Plan', body: text }] }));
    return { db, ask: ask as string };
  };

  test('an inline image of 70,000 characters in a long tab never fails the search, and the line stays short', async () => {
    const { db, ask } = await both('Sunflower plan', `before sunflowerdiagram ![x](${image}) after`);
    const answer = await serviceOf(db, { redaction: redaction() }).search(query('sunflowerdiagram'));
    expect(answer.hits.map(hit => hit.id).sort()).toEqual(['F700', ask].sort());
    expect(answer).not.toHaveProperty('partial');
    for (const hit of answer.hits) {
      expect(hit.match.line).toContain('sunflowerdiagram');
      expect(hit.match.line.length).toBeLessThanOrEqual(300);
    }
  });

  test('two public words far apart in a long text, an unrelated secret before them: the hit stays (marigoldalpha marigoldbeta)', async () => {
    const { db, ask } = await both('Probe', `${SECRET} ${pad(160)}marigoldalpha ${pad(700)}marigoldbeta`);
    const service = serviceOf(db, { redaction: redaction() });
    for (const q of ['marigoldalpha', 'marigoldbeta', 'marigoldalpha marigoldbeta'])
      expect((await service.search(query(q))).hits.map(hit => hit.id).sort()).toEqual(['F700', ask].sort());
  });

  test('a secret that straddles where a cut would fall is shown in no part, in either store', async () => {
    const { db } = await both('Straddle', `marigoldstraddle ${'k'.repeat(91)}${SECRET} ${pad(1_000)}`);
    const answer = await serviceOf(db, { redaction: redaction() }).search(query('marigoldstraddle'));
    expect(answer.hits).toHaveLength(2);
    for (const hit of answer.hits)
      for (let at = 0; at + 6 <= SECRET.length; at += 1) expect(hit.match.line).not.toContain(SECRET.slice(at, at + 6));
  });

  test('a word only the secret held reads like an absent word, in either store', async () => {
    await both('Only secret', `the key is ${SECRET} ${pad(1_000)}`);
    const service = serviceOf(boardDb(), { redaction: redaction() });
    expect(await service.search(query(SECRET))).toEqual(await service.search(query('zzzzabsent')));
  });
});

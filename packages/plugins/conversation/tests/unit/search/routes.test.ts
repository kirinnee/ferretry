import { describe, expect, test } from 'bun:test';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { buildSearch } from '../../../daemon/search/index.ts';
import { WorkSearchResponseSchema } from '../../../contract/index.ts';
import { BaseWorkSearchResponseSchema } from '../../support/base-wire-search.ts';
import { taskWork, FakeSource, IndexedSource, NOW_MS, query } from '../../support/work.ts';

const page = (rows: unknown[]) => ({
  v: 1,
  entity: 'ask',
  rows,
  next: null,
  version: 0,
  indexedAt: '2026-10-30T09:00:00.000Z',
});
const asks = {
  find: async () =>
    page([
      {
        id: 'a1',
        ref: '^a1',
        type: 'choice',
        state: 'open',
        title: 'Pick a search backend',
        urgency: 1,
        waiting: 'owner',
        about: { kind: 'machine' },
        from: 'lead',
        raisedBy: 'agent',
        at: '2026-10-30T09:00:00.000Z',
      },
    ]),
} as never;

const built = buildSearch({
  asks,
  redaction: {
    read: async fn => await fn({ text: s => s.replaceAll('hunter2', '[redacted]'), cells: g => g, lines: l => l }),
  },
  now: () => NOW_MS,
  warn: () => undefined,
});

const get = (query: Record<string, string>) =>
  ({
    request: {
      query: new Map(Object.entries(query).map(([k, v]) => [k, [v]])),
      headers: new Map(),
      text: async () => '',
    } as unknown as ApiRequest,
    params: new Map(),
  }) as never;

describe('the search routes and tool', () => {
  test('GET /v1/search answers the hits of the query string', async () => {
    const response = await built.routes['GET /v1/search'](get({ q: 'backend', kind: 'ask' }));
    const body = JSON.parse(response.body) as { hits: { id: string; kind: string }[]; indexed: { asks: number } };
    expect(body.hits.map(hit => hit.id)).toEqual(['a1']);
    expect(body.indexed.asks).toBe(1);
  });

  test('a query that is not usable is a 400 naming the field', async () => {
    const refusal = await built.routes['GET /v1/search'](get({ q: 'x', limit: '9999' })).then(
      () => undefined,
      (error: unknown) => error as { status: number; code?: string },
    );
    expect(refusal?.status).toBe(400);
    expect(refusal?.code).toBe('invalid');
  });

  test('the search_work tool answers the lines a model reads, with the hits as data', async () => {
    const result = await built.tools.search_work({}, { query: 'backend' });
    expect(result.text).toContain('^a1 ask [open] (ask of lead) Pick a search backend');
    expect(result.isError).toBeUndefined();
    expect((await built.tools.search_work({}, { query: '' })).isError).toBe(true);
  });
});

describe('v4 spellings of the search kind and the text of an agenda item', () => {
  test('--kind agenda and --kind task are the ask and card kinds', async () => {
    const agenda = JSON.parse((await built.routes['GET /v1/search'](get({ q: 'backend', kind: 'agenda' }))).body) as {
      hits: { id: string }[];
    };
    const task = JSON.parse((await built.routes['GET /v1/search'](get({ q: 'backend', kind: 'task' }))).body) as {
      hits: { id: string }[];
    };
    expect(agenda.hits.map(hit => hit.id)).toEqual(['a1']);
    expect(task.hits).toEqual([]);
  });

  test('the search_work tool takes kind task or agenda', async () => {
    const result = await built.tools.search_work({}, { query: 'backend', kind: 'agenda' });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('^a1');
  });

  test('the search_work tool names the topics or agendas an empty answer is about', async () => {
    const none = await built.tools.search_work({}, { query: 'nothingmatches', kind: 'topic' });
    expect(none.text).toBe('No topics match “nothingmatches”.');
    expect((await built.tools.search_work({}, { query: 'nothingmatches', kind: 'agenda' })).text).toContain(
      'No agendas',
    );
  });

  test('an ask is found by the one-line summary its row carries, not by its title alone', async () => {
    const row = {
      id: 'A4',
      ref: '^A4',
      type: 'choice',
      state: 'open',
      title: 'Pick one',
      urgency: 1,
      waiting: 'owner',
      about: { kind: 'machine' },
      from: 'lead',
      raisedBy: 'agent',
      at: '2026-10-30T09:00:00.000Z',
      summary: 'The signup form needs an ask on its first step',
    };
    const search = buildSearch({
      asks: { find: async () => page([row]) } as never,
      redaction: { read: async fn => await fn({ text: s => s, cells: g => g, lines: l => l }) },
      now: () => NOW_MS,
      warn: () => undefined,
    });

    const found = await search.service.search(query('form ask'));

    expect(found.hits.map(hit => hit.id)).toEqual(['A4']);
    expect(found.hits[0]?.match.field).toBe('summary');
  });
});

describe('buildSearch', () => {
  const plain = {
    read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({ text: (s: string) => s } as never),
  };
  const none = { find: async () => page([]) } as never;

  test('searches the sources other plugins contribute, asked again on every search', async () => {
    const contributed: FakeSource[] = [];
    const search = buildSearch({
      asks: none,
      redaction: plain as never,
      sources: () => contributed,
      now: () => NOW_MS,
      warn: () => undefined,
    });
    expect((await search.service.search(query('relay'))).total).toBe(0);
    contributed.push(new FakeSource('cards', [taskWork({ id: 'F7', title: 'Relay carrier' })], true));
    expect((await search.service.search(query('relay'))).hits.map(hit => hit.id)).toEqual(['F7']);
  });

  test('a redaction generation that moves rebuilds the index; one that cannot be read fails closed', async () => {
    let generation: string | Error = 'g1';
    let lists = 0;
    const source = new FakeSource('cards', [taskWork({ id: 'F7', title: 'Relay carrier' })]);
    const counting = {
      id: 'cards',
      list: async () => {
        lists += 1;
        return await source.list();
      },
    };
    const search = buildSearch({
      asks: none,
      redaction: plain as never,
      generation: () => {
        if (generation instanceof Error) throw generation;
        return generation;
      },
      sources: () => [counting],
      now: () => NOW_MS,
      warn: () => undefined,
    });
    await search.service.search(query('relay'));
    await search.service.search(query('relay'));
    expect(lists).toBe(1);
    generation = 'g2';
    await search.service.search(query('relay'));
    expect(lists).toBe(2);
    generation = new Error('the vault will not say');
    await expect(search.service.search(query('relay'))).rejects.toThrow('the vault will not say');
  });
});

describe('a ferret’s related check reads each ask whole', () => {
  const row = {
    id: 'A4',
    ref: '^A4',
    type: 'choice',
    state: 'open',
    title: 'Pick one backend',
    urgency: 1,
    waiting: 'owner',
    about: { kind: 'machine' },
    from: 'sub',
    raisedBy: 'agent',
    at: '2026-10-30T09:00:00.000Z',
  };
  const plain = {
    read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({ text: (s: string) => s } as never),
  };
  const request = { kind: 'card', title: 'Pick one backend' } as const;
  const related = async (answerOf: ((q: Record<string, unknown>, options: unknown) => unknown) | undefined) => {
    const calls: { q: Record<string, unknown>; options: unknown }[] = [];
    const search = buildSearch({
      asks: {
        find: async () => page([row]),
        ...(answerOf === undefined
          ? {}
          : {
              search: async (q: Record<string, unknown>, options: unknown) => {
                calls.push({ q, options });
                return answerOf(q, options);
              },
            }),
      } as never,
      redaction: plain as never,
      now: () => NOW_MS,
      warn: () => undefined,
    });
    const matches = (await search.service.related(request, { ferret: 'sub' })).matches.map(match => match.hit.id);
    return { matches, calls };
  };
  const whole = (title: string) => () => ({
    hits: [{ ask: { ...row, title }, body: '', tabs: '', updatedAt: row.at }],
    more: false,
    partial: false,
  });

  test('through Asks’ own search, as that ferret, under the check’s deadline; the ask is offered when its title reads as stored', async () => {
    const { matches, calls } = await related(whole('Pick one backend'));
    expect(matches).toEqual(['A4']);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.q).toMatchObject({ q: 'A4', named: 'A4', caller: 'sub', state: 'all', limit: 1 });
    const options = calls[0]?.options as { deadline: { remainingMs(): number } } | undefined;
    expect(options?.deadline.remainingMs()).toBeGreaterThan(0);
  });

  test('and is not offered when it reads as another title, when Asks finds nothing, or when Asks has no search at all', async () => {
    expect((await related(whole('A fixed notice'))).matches).toEqual([]);
    expect((await related(() => ({ hits: [], more: false, partial: false }))).matches).toEqual([]);
    expect((await related(undefined)).matches).toEqual([]);
  });
});

describe('the search over an agenda with its own index', () => {
  const seen: { query: Record<string, unknown>; options: unknown }[] = [];
  const row = {
    id: 'A12',
    ref: '^A12',
    type: 'choice',
    state: 'open',
    title: 'Pick a search backend',
    urgency: 1,
    waiting: 'owner',
    about: { kind: 'machine' },
    from: 'lead',
    raisedBy: 'agent',
    at: '2026-10-30T09:00:00.000Z',
  };
  const hit = {
    ask: row,
    body: 'we need hunter2 to decide',
    tabs: 'Notes the first draft',
    updatedAt: '2026-10-30T09:00:00.000Z',
  };
  const indexed = buildSearch({
    asks: {
      find: async () => {
        throw new Error('a search never lists the asks');
      },
      show: async () => undefined,
      search: async (request: Record<string, unknown>, options: unknown) => {
        seen.push({ query: request, options });
        // The named lookup that resolves a bare topic answers the ask itself; the search answers it too.
        // The index cuts an excerpt of the column the words were found in, and of that one only (an empty one where nothing matched).
        const found = String(request.q);
        return {
          hits: [{ ...hit, body: found === 'decide' ? hit.body : '', tabs: found === 'draft' ? hit.tabs : '' }],
          more: false,
          partial: false,
        };
      },
    } as never,
    redaction: {
      read: async fn => await fn({ text: s => s.replaceAll('hunter2', '[redacted]'), cells: g => g, lines: l => l }),
    },
    now: () => NOW_MS,
    warn: () => undefined,
  });
  const asFerret = (call: object, ferret = 'sub') =>
    ({ ...call, credential: { tokenClass: 'ferret', ferret } }) as never;

  test('GET /v1/search asks the agenda for candidates: ONE window, the qualified topic, the state and the deadline', async () => {
    seen.length = 0;
    const response = await indexed.routes['GET /v1/search'](
      get({ q: 'backend', kind: 'agenda', topic: 'lead/A12', state: 'open', offset: '0', limit: '5' }),
    );
    const body = JSON.parse(response.body) as { hits: { id: string }[]; total: number };
    expect(body).toMatchObject({ total: 1 });
    expect(body.hits.map(hit => hit.id)).toEqual(['A12']);
    expect(seen[0]?.query).toMatchObject({ q: 'backend', topic: 'lead/A12', state: 'open', limit: 300 });
    expect(seen[0]?.options).toMatchObject({ deadline: expect.anything() });
  });

  test('an ordinary raised ask (a choice, as `fy agenda add` files it) is found by kind agenda, through the route and the tool', async () => {
    seen.length = 0;
    const route = await indexed.routes['GET /v1/search'](get({ q: 'backend', kind: 'agenda' }));
    expect((JSON.parse(route.body) as { hits: { id: string }[] }).hits.map(h => h.id)).toEqual(['A12']);
    expect(seen[0]?.query).toMatchObject({ q: 'backend', kind: 'agenda' });
    const tool = await indexed.tools.search_work({}, { query: 'backend', kind: 'agenda' });
    expect(tool.text).toContain('^A12');
    // The tool's search asked Asks for the same kind (its later reads are the excerpts of what it found).
    expect(seen.filter(call => call.query.kind === 'agenda')).toHaveLength(2);
  });

  test('a bare topic is resolved against the asks store: the item’s own ferret makes the qualified key', async () => {
    seen.length = 0;
    await indexed.routes['GET /v1/search'](get({ q: 'backend', topic: 'A12' }));
    expect(seen[0]?.query).toMatchObject({ q: 'A12', named: 'A12', state: 'all', limit: 1 });
    // The resolution only decides who may know the topic: the stores are asked the bare id, so a task naming it under another ferret's key is found.
    expect(seen[1]?.query).toMatchObject({ q: 'backend', topic: 'A12' });
  });

  test('the old sign on a topic is refused by a sentence, and no store is asked', async () => {
    for (const topic of ['^A12', '!A12', '#T12']) {
      seen.length = 0;
      await expect(indexed.routes['GET /v1/search'](get({ q: 'backend', topic }))).rejects.toMatchObject({
        status: 400,
      });
      expect(seen).toEqual([]);
    }
  });

  test('an owner-raised item (no ferret) used as a topic host resolves to its bare key, not to a missing topic', async () => {
    const mine: unknown[] = [];
    const owner = buildSearch({
      asks: {
        find: async () => page([]),
        show: async () => undefined,
        search: async (request: Record<string, unknown>) => {
          mine.push(request);
          const { from: _from, ...own } = row;
          return { hits: [{ ...hit, ask: { ...own, type: 'yesno' } }], more: false, partial: false };
        },
      } as never,
      redaction: { read: async fn => await fn({ text: s => s, cells: g => g, lines: l => l }) },
      now: () => NOW_MS,
      warn: () => undefined,
    });
    await owner.routes['GET /v1/search'](get({ q: 'backend', topic: 'A12' }));
    expect(mine[1]).toMatchObject({ q: 'backend', topic: 'A12' });
  });

  test('a ferret’s search carries the ferret to Asks, whose visibility and projection decide what it reads', async () => {
    seen.length = 0;
    await indexed.routes['GET /v1/search'](asFerret(get({ q: 'backend' })));
    expect(seen[0]?.query).toMatchObject({ q: 'backend', caller: 'sub' });
    seen.length = 0;
    await indexed.routes['GET /v1/search'](get({ q: 'backend' }));
    expect(seen[0]?.query).not.toHaveProperty('caller');
    seen.length = 0;
    const result = await indexed.tools.search_work(asFerret({}), { query: 'backend' });
    expect(result.text).toContain('^A12');
    expect(seen[0]?.query).toMatchObject({ caller: 'sub' });
  });

  test('a topic no visible ask names finds nothing, asking no store for the work', async () => {
    const hidden = buildSearch({
      asks: {
        find: async () => page([]),
        show: async () => undefined,
        search: async () => ({ hits: [], more: false, partial: false }),
      } as never,
      redaction: { read: async fn => await fn({ text: s => s, cells: g => g, lines: l => l }) },
      now: () => NOW_MS,
      warn: () => undefined,
    });
    const body = JSON.parse((await hidden.routes['GET /v1/search'](get({ q: 'backend', topic: 'A99' }))).body) as {
      hits: unknown[];
    };
    expect(body.hits).toEqual([]);
  });

  test('finds an ask by the words of its body or its tabs, masked', async () => {
    const body = JSON.parse((await indexed.routes['GET /v1/search'](get({ q: 'draft' }))).body) as {
      hits: { match: { field: string; line: string } }[];
    };
    expect(body.hits[0]?.match).toEqual({ field: 'note', line: 'Notes the first draft' });
    const masked = JSON.parse((await indexed.routes['GET /v1/search'](get({ q: 'decide' }))).body) as {
      hits: { match: { line: string } }[];
    };
    expect(masked.hits[0]?.match.line).toBe('we need [redacted] to decide');
  });

  test('a topic that is not an agenda item, an offset past the bound, and a cursor of another search are a 400', async () => {
    await expect(indexed.routes['GET /v1/search'](get({ q: 'x', topic: 'F12' }))).rejects.toMatchObject({
      status: 400,
    });
    await expect(indexed.routes['GET /v1/search'](get({ q: 'x', offset: '9999' }))).rejects.toMatchObject({
      status: 400,
    });
    await expect(indexed.routes['GET /v1/search'](get({ q: 'x', cursor: '1.zzzz' }))).rejects.toMatchObject({
      status: 400,
    });
    await expect(indexed.tools.search_work({}, { query: 'x', open: true, state: 'closed' })).resolves.toMatchObject({
      isError: true,
    });
  });

  test('a query for tasks never asks the agenda', async () => {
    seen.length = 0;
    await indexed.routes['GET /v1/search'](get({ q: 'x', kind: 'task' }));
    expect(seen).toEqual([]);
  });

  test('the related check carries the ferret too', async () => {
    const response = await indexed.routes['POST /v1/search/related']({
      request: {
        query: new Map(),
        headers: new Map(),
        text: async () => JSON.stringify({ kind: 'card', title: 'x y z' }),
      } as never,
      params: new Map(),
      credential: { tokenClass: 'ferret', ferret: 'sub' },
    } as never);
    expect(JSON.parse(response.body)).toEqual({ matches: [] });
  });
});

describe('the paging metadata is sent only to a caller that asks for it (v=2)', () => {
  const plain = {
    read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({ text: (s: string) => s } as never),
  };
  const none = { find: async () => page([]) } as never;
  /** 21 open tasks that all match: a page of 20 has a next one. */
  const marigold = (): { readonly get: (query: Record<string, string>) => Promise<{ body: string }> } => {
    const tasks = new IndexedSource(
      'cards',
      'card',
      Array.from({ length: 21 }, (_, n) => taskWork({ id: `F${String(n + 1)}`, title: 'Marigold plan' })),
    );
    const search = buildSearch({
      asks: none,
      redaction: plain as never,
      sources: () => [tasks],
      now: () => NOW_MS,
      warn: () => undefined,
    });
    return { get: async asked => await search.routes['GET /v1/search'](get(asked)) };
  };

  test('the existing command bar request gets exactly the first shape, which the base parser accepts', async () => {
    const answer = JSON.parse((await marigold().get({ q: 'marigold', limit: '20', all: 'true' })).body) as unknown;
    const base = BaseWorkSearchResponseSchema.safeParse(answer);
    expect(base.success).toBe(true);
    expect(Object.keys(answer as object).toSorted()).toEqual(['hits', 'indexed', 'olderHidden', 'total']);
    expect((answer as { hits: unknown[]; total: number }).hits).toHaveLength(20);
    expect((answer as { total: number }).total).toBe(21);
  });

  test('a caller that asks for v=2 also gets the next page, which the base parser would refuse', async () => {
    const answer = JSON.parse((await marigold().get({ q: 'marigold', limit: '20', all: 'true', v: '2' })).body) as {
      more?: boolean;
      next?: string;
    };
    expect(answer.more).toBe(true);
    expect(answer.next).toBeDefined();
    expect(WorkSearchResponseSchema.safeParse(answer).success).toBe(true);
    expect(BaseWorkSearchResponseSchema.safeParse(answer).success).toBe(false);
  });

  test('a version that is not 2 is refused, naming the field', async () => {
    const refusal = await marigold()
      .get({ q: 'marigold', v: '3' })
      .then(
        () => undefined,
        (error: unknown) => error as { status: number },
      );
    expect(refusal?.status).toBe(400);
  });
});

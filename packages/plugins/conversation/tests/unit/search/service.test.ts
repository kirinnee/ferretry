import { describe, expect, test } from 'bun:test';
import type { RawWork } from '../../../daemon/search/lib/documents.ts';
import { SNIPPET_MAX_CHARS } from '../../../contract/index.ts';
import { WorkSearchService, WORK_SEARCH_SWEEP_MS } from '../../../daemon/search/lib/service.ts';
import {
  askWork,
  DAY_MS,
  FakeRedaction,
  FakeSource,
  IndexedSource,
  NOW_MS,
  query,
  taskWork,
} from '../../support/work.ts';

const build = (sources: readonly FakeSource[], options: { redaction?: FakeRedaction; clock?: { ms: number } } = {}) => {
  const warnings: string[] = [];
  const clock = options.clock ?? { ms: NOW_MS };
  const service = new WorkSearchService({
    sources,
    redaction: options.redaction ?? new FakeRedaction(),
    now: () => clock.ms,
    warn: message => warnings.push(message),
  });
  return { service, warnings, clock };
};

describe('the work search service', () => {
  test('the first search builds from every source and answers with what it indexed', async () => {
    const tasks = new FakeSource('cards', [taskWork({ id: 'F1', title: 'Relay carrier' })], true);
    const asks = new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service } = build([tasks, asks]);
    const answer = await service.search(query('relay'));
    expect(answer.hits.map(hit => hit.id).sort()).toEqual(['A1', 'F1']);
    expect(answer.indexed).toEqual({ cards: 1, asks: 1 });
  });

  test('a cheap source is read on every search, another only when it says it changed', async () => {
    const tasks = new FakeSource('cards', [taskWork({ id: 'F1', title: 'Relay carrier' })], true);
    const asks = new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service } = build([tasks, asks]);
    await service.search(query('relay'));
    tasks.works.set('card:F2', taskWork({ id: 'F2', title: 'Relay pairing' }));
    asks.works.set('ask:A2', askWork({ id: 'A2', title: 'Relay second' }));
    const seen = (await service.search(query('relay'))).hits.map(hit => hit.id);
    expect(seen).toContain('F2');
    expect(seen).not.toContain('A2');
    await service.changed('asks');
    expect((await service.search(query('relay'))).hits.map(hit => hit.id)).toContain('A2');
  });

  test('a sweep finds a change nobody announced', async () => {
    const asks = new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service, clock } = build([asks]);
    await service.search(query('relay'));
    asks.works.set('ask:A2', askWork({ id: 'A2', title: 'Relay second' }));
    clock.ms += WORK_SEARCH_SWEEP_MS + 1;
    await service.search(query('relay'));
    await service.settled();
    expect((await service.search(query('relay'))).hits.map(hit => hit.id)).toContain('A2');
  });

  test('a piece of work that went away leaves the index', async () => {
    const tasks = new FakeSource('cards', [taskWork({ id: 'F1', title: 'Relay carrier' })], true);
    const { service } = build([tasks]);
    expect((await service.search(query('relay'))).total).toBe(1);
    tasks.works.clear();
    expect((await service.search(query('relay'))).total).toBe(0);
  });

  test('a secret is never indexed, and a changed epoch rebuilds before the next answer', async () => {
    const redaction = new FakeRedaction();
    redaction.values = ['hunter2'];
    const tasks = new FakeSource('cards', [
      taskWork({ id: 'F1', title: 'Login', fields: { summary: 'the password is hunter2' } }),
    ]);
    const { service } = build([tasks], { redaction });
    expect((await service.search(query('hunter2'))).total).toBe(0);
    redaction.values = ['password'];
    redaction.generation += 1;
    const answer = await service.search(query('hunter2'));
    expect(answer.total).toBe(1);
    expect(answer.hits[0]?.match.line).toBe('the [redacted] is hunter2');
  });

  test('an unreadable source keeps what it gave and is named once in a warning', async () => {
    const asks = new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service, warnings } = build([asks]);
    await service.search(query('relay'));
    asks.failing = true;
    await service.changed('asks');
    expect((await service.search(query('relay'))).total).toBe(1);
    expect(warnings.some(line => line.includes('asks'))).toBe(true);
  });

  test('the related check answers with strength and masks what it quotes', async () => {
    const tasks = new FakeSource('cards', [taskWork({ id: 'F1', title: 'Agenda focus view' })], true);
    const { service } = build([tasks]);
    const answer = await service.related({ kind: 'card', title: 'Agenda focus view' });
    expect(answer.matches[0]?.strength).toBe('strong');
    expect(answer.matches[0]?.hit.id).toBe('F1');
  });
});

describe('a value that became a secret after it was indexed (no epoch moved)', () => {
  const secretCard = () =>
    new FakeSource('cards', [taskWork({ id: 'F1', title: 'Login', fields: { summary: 'the password is hunter2' } })]);

  test('is no longer found, counted or quoted by a search', async () => {
    const redaction = new FakeRedaction();
    const { service } = build([secretCard()], { redaction });
    expect((await service.search(query('hunter2'))).total).toBe(1);
    redaction.values = ['hunter2'];
    const answer = await service.search(query('hunter2', { all: true }));
    expect(answer).toMatchObject({ hits: [], total: 0, olderHidden: 0 });
    const other = await service.search(query('password'));
    expect(other.total).toBe(1);
    expect(other.hits[0]?.match.line).toBe('the password is [redacted]');
  });

  test('is no longer what a related check matches on', async () => {
    const redaction = new FakeRedaction();
    const tasks = new FakeSource('cards', [taskWork({ id: 'F1', title: 'Quokka zebra' })], true);
    const { service } = build([tasks], { redaction });
    expect((await service.related({ kind: 'card', title: 'Quokka zebra' })).matches).toHaveLength(1);
    redaction.values = ['Quokka zebra'];
    expect((await service.related({ kind: 'card', title: 'Quokka zebra' })).matches).toEqual([]);
  });

  test('a redaction that cannot open refuses the answer instead of answering from older text', async () => {
    const redaction = new FakeRedaction();
    const { service } = build([secretCard()], { redaction });
    await service.search(query('hunter2'));
    redaction.batch = async () => {
      throw new Error('the vault will not open');
    };
    await expect(service.search(query('hunter2'))).rejects.toThrow('the vault will not open');
    await expect(service.related({ kind: 'card', title: 'Login' })).rejects.toThrow('the vault will not open');
  });
});

describe('G164 work search cannot tell whether a value that became a secret appears (review round 2 probes)', () => {
  const HIDDEN = 'zqsecret';
  const GUESS = 'zqguess';
  const board = () =>
    new FakeSource(
      'cards',
      [
        taskWork({ id: 'F1', title: 'Quokka widget' }),
        taskWork({ id: 'F2', title: `Plinth ${HIDDEN}` }),
        taskWork({ id: 'F3', title: `Marble ${HIDDEN}` }),
        taskWork({ id: 'F4', title: 'Unrelated thing' }),
      ],
      true,
    );
  /** Indexed while the value was ordinary text, then registered as a secret with no epoch change. */
  const afterIndexing = async () => {
    const redaction = new FakeRedaction();
    const { service } = build([board()], { redaction });
    await service.search(query('quokka'));
    redaction.values = [HIDDEN];
    return { service, redaction };
  };
  const relatedOf = async (service: WorkSearchService, title: string) =>
    (await service.related({ kind: 'card', title })).matches.map(match => [
      match.hit.id,
      match.strength,
      match.hit.score,
    ]);

  test('G164 a search for it finds, counts and quotes nothing, exactly like a word nobody wrote', async () => {
    const { service } = await afterIndexing();
    const secret = await service.search(query(HIDDEN, { all: true }));
    const guess = await service.search(query(GUESS, { all: true }));
    expect(secret).toEqual(guess);
    expect(secret).toMatchObject({ hits: [], total: 0, olderHidden: 0 });
    const prefix = await service.search(query('zqs', { all: true }));
    expect(prefix).toMatchObject({ hits: [], total: 0 });
  });

  test('G164 a related check weighs it like a word no item holds: the same scores, strengths and order', async () => {
    const { service, redaction } = await afterIndexing();
    const secret = await relatedOf(service, `Quokka widget ${HIDDEN}`);
    const guess = await relatedOf(service, `Quokka widget ${GUESS}`);
    expect(secret).toEqual(guess);
    redaction.generation += 1;
    expect(await relatedOf(service, `Quokka widget ${HIDDEN}`)).toEqual(secret);
  });

  test('G164 a related check cannot reach an item through the mask the secret left behind', async () => {
    const { service } = await afterIndexing();
    expect(await relatedOf(service, `Plinth redacted ${HIDDEN}`)).toEqual(
      await relatedOf(service, `Plinth redacted ${GUESS}`),
    );
    expect(await relatedOf(service, `Pebble redacted ${HIDDEN}`)).toEqual(
      await relatedOf(service, `Pebble redacted ${GUESS}`),
    );
  });

  test('G164 a redaction that fails refuses every search and related check alike, matched or not', async () => {
    const { service, redaction } = await afterIndexing();
    redaction.batch = async () => {
      throw new Error('vault closed');
    };
    for (const q of [HIDDEN, GUESS, 'quokka'])
      await expect(service.search(query(q, { all: true }))).rejects.toThrow('vault closed');
    for (const title of [`Quokka ${HIDDEN}`, `Quokka ${GUESS}`, GUESS])
      await expect(service.related({ kind: 'card', title })).rejects.toThrow('vault closed');
  });
});

describe('G164 a related check that never names the secret cannot tell a guessed word of it (review round 3 probe)', () => {
  /**
   * Two worlds whose secret differs ONLY in the guessed word `zqbody`. `tokensOf` splits `sk-zqbody` into words while the
   * vault masks the whole value, so an ordinary decoy task holding `zqbody` must not rank by how many items held the key.
   */
  const world = async (key: string, options: { tracks?: boolean } = {}) => {
    const redaction = new FakeRedaction();
    redaction.epochTracksValues = options.tracks ?? false;
    const tasks = new FakeSource(
      'cards',
      [
        taskWork({ id: 'F1', title: 'Quokka widget' }),
        taskWork({ id: 'F9', title: 'Quokka zqbody' }),
        taskWork({ id: 'F4', title: 'Unrelated thing' }),
        taskWork({ id: 'F20', title: `Deploy ${key}` }),
        taskWork({ id: 'F21', title: `Rotate ${key}` }),
      ],
      true,
    );
    const { service } = build([tasks], { redaction });
    await service.search(query('quokka'));
    redaction.values = [key];
    return { service, redaction };
  };
  const answers = async (service: WorkSearchService) => ({
    related: (await service.related({ kind: 'card', title: 'Quokka' })).matches.map(match => [
      match.hit.id,
      match.strength,
      match.hit.score,
    ]),
    relatedAsk: (await service.related({ kind: 'card', title: 'Quokka', ask: 'widget rotate deploy' })).matches.map(
      match => [match.hit.id, match.strength, match.hit.score],
    ),
    deploy: await service.search(query('deploy', { all: true })),
    guessed: await service.search(query('zqbody', { all: true })),
    quokka: await service.search(query('quokka', { all: true })),
  });

  test('G164 two worlds differing only in the guessed word give equal scores, order and strengths', async () => {
    const a = await answers((await world('sk-zqbody')).service);
    const b = await answers((await world('sk-zqother')).service);
    expect(a).toEqual(b);
    expect(a.related.map(([id]) => id).sort()).toEqual(['F1', 'F9']);
    expect(a.guessed.hits.map(hit => hit.id)).toEqual(['F9']);
  });

  test('G164 the two worlds still agree once the generation moves and the index is rebuilt', async () => {
    const a = await world('sk-zqbody');
    const b = await world('sk-zqother');
    a.redaction.generation += 1;
    b.redaction.generation += 1;
    expect(await answers(a.service)).toEqual(await answers(b.service));
  });

  test('G164 a generation that tracks the values restores real rarity, and its fresh index still cannot tell', async () => {
    const a = await world('sk-zqbody', { tracks: true });
    const b = await world('sk-zqother', { tracks: true });
    // The values changed, so a generation that tracks them moves: the index is rebuilt from text scrubbed now.
    a.redaction.generation += 1;
    b.redaction.generation += 1;
    expect(await answers(a.service)).toEqual(await answers(b.service));
  });
});

describe('the work search index failing to build', () => {
  const tick = async (): Promise<void> => {
    for (let spin = 0; spin < 5; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };

  test('a warm-up that cannot build says so once, and the next search builds again', async () => {
    const redaction = new FakeRedaction();
    const asks = new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service, warnings } = build([asks], { redaction });
    const epoch = redaction.epoch.bind(redaction);
    redaction.epoch = async () => {
      throw new Error('the vault will not open');
    };
    service.warm();
    await tick();
    expect(warnings).toEqual(['work search could not build its index: the vault will not open']);

    redaction.epoch = epoch;
    expect((await service.search(query('relay'))).total).toBe(1);
  });
});

describe('a query that names a piece of work by id', () => {
  test('finds it at any age through the source’s point lookup, though its listing never held it', async () => {
    const old = askWork({ id: 'A7', title: 'An old question' });
    const looked: string[] = [];
    const source = {
      id: 'asks',
      list: async () => [] as never,
      lookup: async (text: string) => {
        looked.push(text);
        return /^\^?A7$/u.test(text) ? [old] : [];
      },
    };
    const { service } = build([source as never]);
    expect((await service.search(query('^A7'))).hits.map(hit => hit.id)).toEqual(['A7']);
    expect((await service.search(query('nothing like it'))).total).toBe(0);
    expect(looked).toEqual(['^A7', 'nothing like it']);
  });
});

describe('a point lookup that fails or finds what is already indexed', () => {
  test('a lookup that throws is named in a warning and the search still answers; the same piece found twice is indexed once', async () => {
    const old = askWork({ id: 'A7', title: 'An old question' });
    let failing = true;
    const source = {
      id: 'asks',
      list: async () => [] as never,
      lookup: async () => {
        if (failing) throw new Error('asks is down');
        return [old];
      },
    };
    const { service, warnings } = build([source as never]);
    expect((await service.search(query('^A7'))).total).toBe(0);
    expect(warnings.some(line => line.includes('could not look up'))).toBe(true);
    failing = false;
    expect((await service.search(query('^A7'))).hits.map(hit => hit.id)).toEqual(['A7']);
    expect((await service.search(query('^A7'))).hits.map(hit => hit.id)).toEqual(['A7']);
  });
});

describe('a source with its own index', () => {
  const buildWith = (
    sources: readonly FakeSource[],
    options: Partial<ConstructorParameters<typeof WorkSearchService>[0]> & { redaction?: FakeRedaction } = {},
  ) => {
    const warnings: string[] = [];
    const service = new WorkSearchService({
      sources,
      redaction: options.redaction ?? new FakeRedaction(),
      now: () => NOW_MS,
      warn: message => warnings.push(message),
      ...options,
    });
    return { service, warnings };
  };

  test('is asked for candidates and never listed by a search', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Relay carrier' })]);
    const { service } = build([tasks]);
    const answer = await service.search(query('relay'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['F1']);
    expect(tasks.reads).toBe(0);
    expect(tasks.asked).toHaveLength(1);
  });

  test('is told the words, the filters, ONE window for every page, one deadline and who asks', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const { service } = buildWith([tasks]);
    await service.search(query('relay', { state: 'open', project: 'p9', topic: 'lead/A12', limit: 5, offset: 10 }), {
      ferret: 'sub',
    });
    const asked = tasks.asked[0];
    expect(asked).toMatchObject({
      q: 'relay',
      state: 'open',
      closedSince: new Date(NOW_MS - 30 * DAY_MS).toISOString(),
      project: 'p9',
      topic: 'lead/A12',
      caller: 'sub',
      limit: 300,
    });
    expect(asked?.deadline.remainingMs()).toBeGreaterThan(0);
    expect(asked).not.toHaveProperty('named');
    expect(asked).not.toHaveProperty('olderOnly');
  });

  test('asks only the store of asks, and says which kind of ask, for a topic or an agenda search', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const asks = new IndexedSource('asks', 'ask');
    const { service } = buildWith([tasks, asks]);
    await service.search(query('relay', { kind: 'topic' }));
    expect(tasks.asked).toHaveLength(0);
    expect(asks.asked[0]).toMatchObject({ q: 'relay' });
    expect(asks.asked[0]).toHaveProperty('askKind', 'topic');
    await service.search(query('relay', { kind: 'ask' }));
    expect(asks.asked[1]).not.toHaveProperty('askKind');
  });

  test('is asked for the same window whatever the page', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const { service } = build([tasks]);
    await service.search(query('relay', { limit: 1 }));
    await service.search(query('relay', { limit: 50, offset: 250 }));
    expect(tasks.asked.map(request => request.limit)).toEqual([300, 300]);
    expect(tasks.asked[1]).toMatchObject({ closedSince: expect.any(String) });
  });

  test('is told no closed window when the search asks for all', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const { service } = build([tasks]);
    await service.search(query('relay', { all: true }));
    expect(tasks.asked[0]).not.toHaveProperty('closedSince');
  });

  test('is skipped by a search for the other kind', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const asks = new IndexedSource('asks', 'ask');
    const { service } = build([tasks, asks]);
    await service.search(query('relay', { kind: 'ask' }));
    expect(tasks.asked).toHaveLength(0);
    expect(asks.asked).toHaveLength(1);
  });

  test('is told the id a query names, and only the store that holds that kind: the window never applies to it', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const asks = new IndexedSource('asks', 'ask');
    const { service } = build([tasks, asks]);
    for (const q of ['F291', '&f291', '^A3', 'a3', '!A3', '#T3']) await service.search(query(q));
    expect(tasks.asked.map(request => request.named)).toEqual([
      'F291',
      'F291',
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(asks.asked.map(request => request.named)).toEqual([undefined, undefined, 'A3', 'A3', 'A3', 'A3']);
    await service.search(query('relay'));
    expect(tasks.asked.at(-1)).not.toHaveProperty('named');
  });

  test('masks every candidate once more for display, and judges nothing about its words', async () => {
    const redaction = new FakeRedaction();
    redaction.values = ['hunter2'];
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Login', fields: { summary: 'the password is hunter2' } }),
      taskWork({ id: 'F2', title: 'Other login', fields: { summary: 'a note' } }),
    ]);
    const { service } = build([tasks], { redaction });
    // The index holds MASKED text, so what it matched is a hit: the service never matches the words again. What a hit SHOWS is masked once more.
    const other = await service.search(query('password'));
    expect(other.hits[0]?.match.line).toBe('the password is [redacted]');
    expect(other.hits[0]?.match.line).not.toContain('hunter2');
  });

  test('never matches the words again: what a store’s index returned is ranked, and a store’s rank is read against that store’s own best', async () => {
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Relay in the title' }),
      taskWork({ id: 'F2', title: 'Other', fields: { summary: 'relay in the summary' } }),
    ]);
    const asks = new IndexedSource('asks', 'ask', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service } = build([tasks, asks]);
    const answer = await service.search(query('relay'));
    // Each store's best answer scores alike (its own best), whichever store's BM25 is larger; then the newer id breaks the tie.
    expect(answer.hits.map(hit => hit.id).sort()).toEqual(['A1', 'F1', 'F2']);
    expect(answer.hits.find(hit => hit.id === 'F2')?.score).toBeLessThan(
      answer.hits.find(hit => hit.id === 'F1')?.score ?? 0,
    );
    expect(answer.hits.find(hit => hit.id === 'A1')?.score).toBe(answer.hits.find(hit => hit.id === 'F1')?.score);
  });

  test('an answer whose ranks are all zero still ranks: every candidate reads as its store’s best', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Relay' })]);
    tasks.search = async request => {
      tasks.asked.push(request);
      return { works: [{ work: taskWork({ id: 'F1', title: 'Relay' }), relevance: 0 }], more: false, partial: false };
    };
    const { service } = build([tasks]);
    expect((await service.search(query('relay'))).hits.map(hit => hit.id)).toEqual(['F1']);
  });

  test('an id the index named is kept first, with no word of the query in it, and is not judged by the secret guard', async () => {
    const redaction = new FakeRedaction();
    redaction.values = ['hunter2'];
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F9', title: 'Hunter2 notes', fields: { summary: 'hunter2' } }),
      taskWork({ id: 'F10', title: 'Mentions F9 in passing' }),
    ]);
    const { service } = build([tasks], { redaction });
    const answer = await service.search(query('F9'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['F9', 'F10']);
    expect(answer.hits[0]?.match.field).toBe('id');
  });

  /** The reviewer's probe: three cards titled Relay, raised Oct 1, 10 and 29, ranked the same way on every page. */
  const threeCards = () => {
    const works = [
      taskWork({ id: 'F1', title: 'Relay', updatedAtMs: Date.parse('2026-10-01T00:00:00.000Z') }),
      taskWork({ id: 'F2', title: 'Relay', updatedAtMs: Date.parse('2026-10-10T00:00:00.000Z') }),
      taskWork({ id: 'F3', title: 'Relay', updatedAtMs: Date.parse('2026-10-29T00:00:00.000Z') }),
    ];
    return new IndexedSource('cards', 'card', works);
  };

  test('pages are disjoint and complete: three pages of one equal the one page of three', async () => {
    const { service } = build([threeCards()]);
    const whole = (await service.search(query('relay', { limit: 3 }))).hits.map(hit => hit.id);
    const pages: string[] = [];
    for (const offset of [0, 1, 2])
      pages.push(...(await service.search(query('relay', { limit: 1, offset }))).hits.map(hit => hit.id));
    expect(whole).toEqual(['F3', 'F2', 'F1']);
    expect(pages).toEqual(whole);
  });

  test('names the next page as a cursor the daemon verifies, and says there is no next when the last page is shown', async () => {
    const { service } = build([threeCards()]);
    const first = await service.search(query('relay', { limit: 1 }));
    expect(first.more).toBe(true);
    expect(first.next).toBeDefined();
    const second = await service.search(query('relay', { limit: 1, cursor: first.next } as never));
    expect(second.hits.map(hit => hit.id)).toEqual(['F2']);
    const last = await service.search(query('relay', { limit: 1, offset: 2 }));
    expect(last.hits.map(hit => hit.id)).toEqual(['F1']);
    expect(last).not.toHaveProperty('next');
    expect(last).not.toHaveProperty('more');
  });

  /** Every page of a search by following only the cursors it names, to the end. */
  const walk = async (
    service: ReturnType<typeof build>['service'],
    limit: number,
  ): Promise<{ readonly ids: string[]; readonly pages: Awaited<ReturnType<typeof service.search>>[] }> => {
    const ids: string[] = [];
    const pages: Awaited<ReturnType<typeof service.search>>[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.search(query('saffron', { limit, ...(cursor === undefined ? {} : { cursor }) }));
      pages.push(page);
      ids.push(...page.hits.map(hit => hit.id));
      cursor = page.next;
      expect(page.more === true).toBe(page.next !== undefined);
    } while (cursor !== undefined && pages.length < 100);
    return { ids, pages };
  };
  const many = (kind: 'card' | 'ask', count: number): RawWork[] =>
    Array.from({ length: count }, (_, n) =>
      kind === 'card'
        ? taskWork({ id: `F${n + 1}`, title: 'Saffron schedule' })
        : askWork({ id: `A${n + 1}`, title: 'Saffron schedule' }),
    );

  test('a cursor walk reaches every candidate of one store, past the offsets a caller may name, and ends with no more and no next', async () => {
    const { service } = build([new IndexedSource('cards', 'card', many('card', 300))]);
    const { ids, pages } = await walk(service, 20);
    expect(new Set(ids).size).toBe(300);
    expect(pages).toHaveLength(15);
    expect(pages.every(page => page.total === 300)).toBe(true);
    const last = pages.at(-1) as (typeof pages)[number];
    expect(last).not.toHaveProperty('more');
    expect(last).not.toHaveProperty('next');
    expect(last).not.toHaveProperty('truncated');
  });

  test('a cursor walk reaches every candidate of both stores', async () => {
    const { service } = build([
      new IndexedSource('cards', 'card', many('card', 300)),
      new IndexedSource('asks', 'ask', many('ask', 300)),
    ]);
    const { ids, pages } = await walk(service, 50);
    expect(new Set(ids).size).toBe(600);
    expect(pages.every(page => page.total === 600)).toBe(true);
    expect(pages.at(-1)).not.toHaveProperty('next');
  });

  test('a full window says truncated, counts what the cursor reaches, and still walks to the end', async () => {
    const tasks = new IndexedSource('cards', 'card', many('card', 300));
    tasks.found = { works: tasks.found.works, more: true, partial: false };
    const { service } = build([tasks]);
    const { ids, pages } = await walk(service, 25);
    expect(new Set(ids).size).toBe(300);
    expect(pages.every(page => page.truncated === true && page.total === 300)).toBe(true);
    expect(pages.at(-1)).not.toHaveProperty('more');
    expect(pages.at(-1)).not.toHaveProperty('next');
  });

  test('never counts past what the cursors reach', async () => {
    const stores = [1, 2, 3, 4].map(n => new IndexedSource(`s${n}`, 'card', many('card', 300)));
    const { service } = build(stores);
    const first = await service.search(query('saffron', { limit: 50 }));
    expect(first).toMatchObject({ total: 1_000, more: true, truncated: true });
    const { pages } = await walk(service, 50);
    expect(pages.at(-1)).not.toHaveProperty('next');
    expect(pages.at(-1)).not.toHaveProperty('more');
  });

  test('counts and says "more" from what survived the masking, never from what the index counted', async () => {
    const works = [taskWork({ id: 'F1', title: 'Relay' })];
    const tasks = new IndexedSource('cards', 'card', works);
    tasks.found = { works, more: true, partial: false };
    const { service } = build([tasks]);
    const answer = await service.search(query('relay'));
    expect(answer).toMatchObject({ total: 1, truncated: true });
    // `more` is a page that exists: there is none after the one hit, so there is neither `more` nor `next`.
    expect(answer).not.toHaveProperty('more');
    expect(answer).not.toHaveProperty('next');
  });

  test('a partial page names NO continuation, and asking again once the store answers gives the full ranking', async () => {
    const cards = [taskWork({ id: 'F1', title: 'Marigold plan' }), taskWork({ id: 'F2', title: 'Marigold plan' })];
    const tasks = new IndexedSource('cards', 'card', cards);
    const asks = new IndexedSource('asks', 'ask', [
      askWork({ id: 'A1', title: 'Marigold question', updatedAtMs: NOW_MS + 1 }),
    ]);
    const { service } = build([tasks, asks]);
    const whole = (await service.search(query('marigold', { limit: 50 }))).hits.map(hit => hit.id);
    // The asks store is busy for the first page: it is partial, it must not name a cursor into a ranking that lacks the asks.
    const busy = asks.found;
    asks.found = { works: [], more: true, partial: true };
    const first = await service.search(query('marigold', { limit: 1 }));
    expect(first).toMatchObject({ partial: true });
    expect(first.hits).toHaveLength(1);
    expect(first).not.toHaveProperty('next');
    expect(first).not.toHaveProperty('more');
    // The store is back: the same request is complete, and a walk of its cursors is disjoint and complete.
    asks.found = busy;
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.search(query('marigold', { limit: 1, ...(cursor === undefined ? {} : { cursor }) }));
      expect(page).not.toHaveProperty('partial');
      ids.push(...page.hits.map(hit => hit.id));
      cursor = page.next;
    } while (cursor !== undefined);
    expect(ids).toEqual(whole);
    expect(ids).toHaveLength(3);
  });

  test('a store whose index is still being built says so, with no continuation and the other store’s hits kept', async () => {
    const tasks = new IndexedSource('cards', 'card');
    tasks.found = { works: [], more: false, partial: true, building: true };
    const asks = new IndexedSource('asks', 'ask', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service } = build([tasks, asks]);
    const answer = await service.search(query('relay'));
    expect(answer).toMatchObject({ partial: true, building: true, hits: [{ id: 'A1' }] });
    expect(answer).not.toHaveProperty('next');
    const done = await build([new IndexedSource('cards', 'card'), asks]).service.search(query('relay'));
    expect(done).not.toHaveProperty('building');
  });

  test('every page of a search is judged at the instant it began: the cursor carries it, so a page never moves because time did', async () => {
    const day = (days: number): number => NOW_MS - days * DAY_MS;
    // F1 was closed half a second inside the 30-day window, F2 a day inside it: one second later F1 is outside the window.
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Marigold plan', state: 'closed', updatedAtMs: day(30) + 500 }),
      taskWork({ id: 'F2', title: 'Other', state: 'closed', fields: { brief: 'Marigold' }, updatedAtMs: day(29) }),
    ]);
    const { service, clock } = build([tasks]);
    const first = await service.search(query('marigold', { limit: 1 }));
    expect(first.hits.map(hit => hit.id)).toEqual(['F1']);
    const began = tasks.asked[0]?.closedSince;
    clock.ms += 1_000;
    const second = await service.search(query('marigold', { limit: 1, cursor: first.next }));
    // The window the second page asked its store about is the first page's, not a second later.
    expect(tasks.asked.at(-1)?.closedSince).toBe(began);
    expect(second.hits.map(hit => hit.id)).toEqual(['F2']);
    // A fresh search is a new instant, and its window moves on.
    await service.search(query('marigold', { limit: 1 }));
    expect(tasks.asked.at(-1)?.closedSince).not.toBe(began);
    // A clock set back below the first page's instant changes nothing: every page is judged at the cursor's, never at this clock.
    clock.ms = NOW_MS - 5_000;
    await service.search(query('marigold', { limit: 1, cursor: first.next }));
    expect(tasks.asked.at(-1)?.closedSince).toBe(began);
  });

  test('a clock set back between two pages repeats nothing and admits nothing: the walk is judged at the one instant it began', async () => {
    const day = (days: number): number => NOW_MS - days * DAY_MS;
    // F1 closed half a second OUTSIDE the 30-day window, F2 and F3 inside it; the complete order is F3, F2.
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Saffron saffron saffron plan', state: 'closed', updatedAtMs: day(30) - 500 }),
      taskWork({ id: 'F2', title: 'Second', state: 'closed', fields: { brief: 'saffron' }, updatedAtMs: day(29) }),
      taskWork({
        id: 'F3',
        title: 'Third',
        state: 'closed',
        fields: { brief: 'saffron saffron' },
        updatedAtMs: day(28),
      }),
    ]);
    const { service, clock } = build([tasks]);
    const first = await service.search(query('saffron', { limit: 1 }));
    expect(first).toMatchObject({ total: 2, hits: [{ id: 'F3' }] });
    for (const step of [-1_000, 1_000, -86_400_000]) {
      clock.ms = NOW_MS + step;
      const second = await service.search(query('saffron', { limit: 1, cursor: first.next }));
      expect(second).toMatchObject({ total: 2, hits: [{ id: 'F2' }] });
      expect(second).not.toHaveProperty('next');
    }
  });

  test('says partial, and keeps the other store’s hits, when a store ran out of its time or failed', async () => {
    const tasks = new IndexedSource('cards', 'card');
    tasks.found = { works: [], more: true, partial: true };
    const asks = new IndexedSource('asks', 'ask', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service } = build([tasks, asks]);
    const partial = await service.search(query('relay'));
    expect(partial).toMatchObject({ partial: true, hits: [{ id: 'A1' }] });
    expect(partial).not.toHaveProperty('more');
    // A store that answered nothing cut nothing: the answer is partial, and does not say more matched than the search looked at.
    expect(partial).not.toHaveProperty('truncated');
    tasks.found = { works: [], more: false, partial: false };
    tasks.searchFails = true;
    const { service: failing, warnings } = build([tasks, asks]);
    const answer = await failing.search(query('relay'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['A1']);
    expect(answer).toMatchObject({ partial: true });
    expect(answer).not.toHaveProperty('more');
    expect(answer).not.toHaveProperty('truncated');
    expect(warnings.filter(line => line.includes('cards'))).toHaveLength(1);
  });

  test('beside a source with no index: the search still lists that one, and only that one', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Relay carrier' })]);
    const asks = new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service } = build([tasks, asks]);
    const answer = await service.search(query('relay'));
    expect(answer.hits.map(hit => hit.id).sort()).toEqual(['A1', 'F1']);
    expect(asks.reads).toBeGreaterThan(0);
  });

  test('is not read for a named ask: the ask point lookup is for sources without an index', async () => {
    const asks = new IndexedSource('asks', 'ask');
    let looked = 0;
    (asks as { lookup?: unknown }).lookup = async () => {
      looked += 1;
      return [];
    };
    const { service } = build([asks]);
    await service.search(query('A12'));
    expect(looked).toBe(0);
  });

  test('filters by state: the closed ones only, and the open ones only, whichever store answered', async () => {
    const works = [
      taskWork({ id: 'F1', title: 'Relay open' }),
      taskWork({ id: 'F2', title: 'Relay shut', state: 'closed' }),
      taskWork({ id: 'F3', title: 'Relay dropped', state: 'dropped' }),
    ];
    const { service } = build([new IndexedSource('cards', 'card', works)]);
    expect((await service.search(query('relay', { state: 'open' }))).hits.map(hit => hit.id)).toEqual(['F1']);
    expect((await service.search(query('relay', { state: 'closed' }))).hits.map(hit => hit.id).sort()).toEqual([
      'F2',
      'F3',
    ]);
    expect((await service.search(query('relay', { open: true }))).hits.map(hit => hit.id)).toEqual(['F1']);
  });

  test('tells how many OLDER closed matches the window left out, from the authorized, masked older matches', async () => {
    const redaction = new FakeRedaction();
    redaction.values = ['hunter2'];
    const old = (id: string, title: string, summary = 'x') =>
      taskWork({ id, title, state: 'closed', updatedAtMs: NOW_MS - 90 * DAY_MS, fields: { summary } });
    const tasks = new IndexedSource('cards', 'card');
    // The window answers the recent open card; the same request flagged `olderOnly` answers the older ones.
    tasks.search = async request => {
      tasks.asked.push(request);
      // The index answers what the words match: the secret is in F9 only.
      const rank = (works: readonly RawWork[]) => ({
        works: works.map(work => ({ work, relevance: 1 })),
        more: false,
        partial: false,
      });
      if (request.olderOnly !== true) return rank([taskWork({ id: 'F1', title: 'Relay fresh' })]);
      // The index holds masked text: the word the vault holds is in no row, so a search for it finds nothing older.
      return rank(
        request.q === 'hunter2' ? [] : [old('F8', 'Relay old'), old('F9', 'Relay secret hunter2', 'hunter2')],
      );
    };
    const { service } = build([tasks], { redaction });
    const answer = await service.search(query('relay', { all: false }));
    expect(answer.hits.map(hit => hit.id)).toEqual(['F1']);
    expect(answer.olderHidden).toBe(2);
    // A word only the secret held finds nothing older: the count reads like a word nobody wrote.
    expect((await service.search(query('hunter2', { all: false }))).olderHidden).toBe(0);
    // A query that did not say `all` is told nothing about older work, and the stores are not asked for it.
    tasks.asked.length = 0;
    expect(await service.search(query('relay'))).not.toHaveProperty('olderHidden');
    expect(tasks.asked.every(request => request.olderOnly === undefined)).toBe(true);
  });

  test('resolves a bare topic against the asks store as the caller may read it (a gate only), asks the stores the bare id, and keeps a qualified one whole', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const resolved: unknown[] = [];
    const { service } = buildWith([tasks], {
      resolveTopic: async (id, caller) => {
        resolved.push([id, caller]);
        return id === 'A12' ? { kind: 'found', key: 'lead/A12' } : { kind: 'missing' };
      },
    });
    await service.search(query('relay', { topic: '^A12' }), { ferret: 'sub' });
    // The raiser's key is NOT what the stores get: a task may name the topic under another ferret's key.
    expect(tasks.asked[0]).toMatchObject({ topic: 'A12' });
    expect(resolved).toEqual([['A12', 'sub']]);
    await service.search(query('relay', { topic: 'other/A12' }));
    expect(tasks.asked[1]).toMatchObject({ topic: 'other/A12' });
    expect(resolved).toHaveLength(1);
  });

  test('answers nothing, asking no store, for a bare topic nothing names or that cannot be resolved', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Relay' })]);
    const none = buildWith([tasks], { resolveTopic: async () => ({ kind: 'missing' }) });
    expect(await none.service.search(query('relay', { topic: 'A99' }))).toMatchObject({ hits: [], total: 0 });
    const missing = buildWith([tasks]);
    expect(await missing.service.search(query('relay', { topic: 'A99' }))).toMatchObject({ hits: [], total: 0 });
    expect(tasks.asked).toHaveLength(0);
  });

  test('says partial when the topic cannot be resolved in time, or the resolver throws', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const slow = buildWith([tasks], { budgetMs: 5, resolveTopic: () => new Promise(() => undefined) });
    const late = buildWith([tasks], { resolveTopic: async () => ({ kind: 'late' }) });
    // A lookup that could not tell (busy, timed out) says so: never the definitive empty a missing topic gives.
    const lateAnswer = await late.service.search(query('relay', { topic: 'A12' }));
    expect(lateAnswer).toMatchObject({ hits: [], total: 0, partial: true });
    expect(lateAnswer).not.toHaveProperty('more');
    expect(await slow.service.search(query('relay', { topic: 'A12' }))).toMatchObject({
      hits: [],
      partial: true,
    });
    const broken = buildWith([tasks], {
      resolveTopic: async () => {
        throw new Error('asks is down');
      },
    });
    expect(await broken.service.search(query('relay', { topic: 'A12' }))).toMatchObject({ partial: true });
    expect(broken.warnings.some(line => line.includes('could not resolve topic A12'))).toBe(true);
    expect(tasks.asked).toHaveLength(0);
  });

  test('offers a ferret’s related check only the asks it reads whole', async () => {
    const asks = new FakeSource('asks', [
      askWork({ id: 'A1', title: 'Relay carrier plan' }),
      askWork({ id: 'A2', title: 'Relay carrier plan again' }),
    ]);
    const tasks = new FakeSource('cards', [taskWork({ id: 'F1', title: 'Relay carrier plan' })], true);
    const request = { kind: 'card', title: 'Relay carrier plan' } as const;
    const open = buildWith([asks, tasks], { readsAskWhole: async id => id === 'A1' });
    const mine = await open.service.related(request, { ferret: 'sub' });
    expect(mine.matches.map(match => match.hit.id).sort()).toEqual(['A1', 'F1']);
    const owner = await open.service.related(request);
    expect(owner.matches.map(match => match.hit.id).sort()).toEqual(['A1', 'A2', 'F1']);
    // Nothing that can say what a ferret reads: it is offered no ask at all.
    const blind = buildWith([asks, tasks]);
    expect((await blind.service.related(request, { ferret: 'sub' })).matches.map(match => match.hit.id)).toEqual([
      'F1',
    ]);
  });
});

describe('G164 with both stores answering from their own indexes', () => {
  const HIDDEN = 'sk-hidden-quokka-0042';
  const GUESS = 'sk-hidden-quokka-0043';
  const redacting = () => {
    const redaction = new FakeRedaction();
    redaction.values = [HIDDEN];
    return redaction;
  };
  // What each store's index holds: the vault's MASKED text, so the secret is in no row and its words match nothing.
  const worlds = () => {
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Deploy', fields: { summary: 'the key is [masked]' } }),
    ]);
    const asks = new IndexedSource('asks', 'ask', [
      askWork({ id: 'A1', title: 'Rotate', fields: { body: 'use [masked] for it' } }),
    ]);
    for (const source of [tasks, asks]) source.found = { works: source.found.works, more: true, partial: false };
    return [tasks, asks];
  };

  test('a term removed by redaction answers exactly like a term nobody wrote: no hits, no count, no more, no older', async () => {
    const { service } = build(worlds(), { redaction: redacting() });
    const secret = await service.search(query(HIDDEN, { all: false }));
    const guess = await service.search(query(GUESS, { all: false }));
    expect(secret).toEqual(guess);
    expect(secret).toMatchObject({ hits: [], total: 0, olderHidden: 0 });
    expect(secret).not.toHaveProperty('more');
    expect(secret).not.toHaveProperty('next');
  });

  test('a redaction that fails refuses every search alike, matched or not, with indexed stores too', async () => {
    const redaction = redacting();
    const { service } = build(worlds(), { redaction });
    redaction.batch = async () => {
      throw new Error('vault closed');
    };
    for (const q of [HIDDEN, GUESS, 'deploy']) await expect(service.search(query(q))).rejects.toThrow('vault closed');
  });
});

describe('a hit shows the line its words are on, cut by the store’s index from MASKED text', () => {
  const SECRET = 'ghp_Q7xZk2Lm9Rt4Vb8Nc1Hd6Jf3Wp5Ys0Ga7Ke';
  /** A task whose long text is in the index only: the candidate carries its title, and the index cuts the excerpt. */
  const longTask = (id: string, title: string, excerpt: string, source: IndexedSource) => {
    source.found = { works: [...source.found.works, taskWork({ id, title })], more: false, partial: false };
    source.indexedOnly.set(id, excerpt);
    source.excerptsOf.set(id, [['brief', excerpt]]);
  };

  test('a word of a long text is shown where it stands, in a line of at most 300 characters, however long one token is', async () => {
    const tasks = new IndexedSource('cards', 'card');
    longTask('F1', 'Diagram', `before sunflowerdiagram ![x](data:image/png;base64,${'QUJD'.repeat(17_500)})`, tasks);
    const { service } = build([tasks]);
    const found = await service.search(query('sunflowerdiagram'));
    expect(found).toMatchObject({ hits: [{ id: 'F1', match: { field: 'brief' } }], total: 1 });
    expect(found.hits[0]?.match.line).toContain('sunflowerdiagram');
    expect(found.hits[0]?.match.line.length).toBeLessThanOrEqual(SNIPPET_MAX_CHARS);
    expect(found).not.toHaveProperty('partial');
    expect(tasks.excerptsAsked.at(-1)?.ids).toEqual(['F1']);
    expect(tasks.excerptsAsked.at(-1)?.q).toBe('sunflowerdiagram');
  });

  test('the line the store cut is shown as it cut it: no second tokenizer is asked whether SQLite’s match is there (a final sigma), and a line is one line', async () => {
    const tasks = new IndexedSource('cards', 'card');
    longTask('F1', 'Sigma', 'the word μέσος is\nhere', tasks);
    // The store's index matched it (SQLite folds a final sigma as the tokenizer does; this fake's own matcher would not).
    tasks.search = async () => ({
      works: [{ work: taskWork({ id: 'F1', title: 'Sigma' }), relevance: 1 }],
      more: false,
      partial: false,
    });
    const { service } = build([tasks]);
    const found = await service.search(query('μέσοσ'));
    expect(found.hits[0]).toMatchObject({ id: 'F1', match: { field: 'brief', line: 'the word μέσος is here' } });
    // A field the store cut nothing in (an empty excerpt: its index matched no word there) is not shown.
    const none = new IndexedSource('cards', 'card');
    longTask('F2', 'Quokka plan', '', none);
    none.search = async () => ({
      works: [{ work: taskWork({ id: 'F2', title: 'Quokka plan' }), relevance: 1 }],
      more: false,
      partial: false,
    });
    const title = await build([none]).service.search(query('quokka'));
    expect(title.hits[0]).toMatchObject({ id: 'F2', match: { field: 'title', line: 'Quokka plan' } });
  });

  test('a hit never shows a line longer than 300 characters, not even a long title', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: `marigold ${'t'.repeat(900)}` })]);
    const { service } = build([tasks]);
    const line = (await service.search(query('marigold'))).hits[0]?.match.line ?? '';
    expect(line.length).toBeLessThanOrEqual(SNIPPET_MAX_CHARS);
    expect(line.endsWith('…')).toBe(true);
  });

  test('an excerpt is masked once more for display: a value the vault learned since is never shown', async () => {
    const tasks = new IndexedSource('cards', 'card');
    longTask('F1', 'Straddle', `marigold ${'k'.repeat(91)}${SECRET} tail`, tasks);
    const redaction = new FakeRedaction();
    redaction.values = [SECRET];
    const { service } = build([tasks], { redaction });
    const line = (await service.search(query('marigold'))).hits[0]?.match.line ?? '';
    expect(line).toContain('marigold');
    expect(line).toContain('[redacted]');
    for (let at = 0; at + 6 <= SECRET.length; at += 1) expect(line).not.toContain(SECRET.slice(at, at + 6));
  });

  test('an unrelated secret takes nothing away: the words of a hit, far apart, are found whatever the vault holds', async () => {
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({
        id: 'F1',
        title: 'Probe',
        fields: { brief: `[masked] ${'padding '.repeat(160)}marigoldalpha ${'padding '.repeat(700)}marigoldbeta` },
      }),
    ]);
    const redaction = new FakeRedaction();
    redaction.values = [SECRET];
    const { service } = build([tasks], { redaction });
    for (const q of ['marigoldalpha', 'marigoldbeta', 'marigoldalpha marigoldbeta'])
      expect((await service.search(query(q))).hits.map(hit => hit.id)).toEqual(['F1']);
  });

  test('a word that only a secret held reads like an absent word: no hit, no count, and no other score moves', async () => {
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Other', fields: { brief: 'the key is [masked]' } }),
    ]);
    const redaction = new FakeRedaction();
    redaction.values = [SECRET];
    const { service } = build([tasks], { redaction });
    expect(await service.search(query(SECRET))).toEqual(await service.search(query('zzzzabsent')));
  });

  test('a text the index could not cut leaves the hit as it stands: its title, never a cut of unmasked text', async () => {
    const missing = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Quokka plan' })]);
    longTask('F1', 'Quokka plan', 'a quokka far away', missing);
    missing.found = { works: [taskWork({ id: 'F1', title: 'Quokka plan' })], more: false, partial: false };
    missing.excerptsMissing.add('F1');
    const answer = await build([missing]).service.search(query('quokka'));
    expect(answer.hits[0]).toMatchObject({ id: 'F1', match: { field: 'title', line: 'Quokka plan' } });
    expect(answer).not.toHaveProperty('partial');
    const failing = new IndexedSource('cards', 'card', [taskWork({ id: 'F2', title: 'Quokka again' })]);
    failing.excerptsFail = true;
    const { service, warnings } = build([failing]);
    expect((await service.search(query('quokka'))).hits[0]).toMatchObject({ id: 'F2', match: { field: 'title' } });
    expect(warnings.filter(line => line.includes('excerpts of cards'))).toHaveLength(1);
    // A failure that is not an Error is said too.
    const odd = new IndexedSource('cards', 'card', [taskWork({ id: 'F3', title: 'Quokka thrice' })]);
    odd.excerpts = async () => {
      throw 'late';
    };
    const oddBuilt = build([odd]);
    await oddBuilt.service.search(query('quokka'));
    expect(oddBuilt.warnings.some(line => line.includes('late'))).toBe(true);
  });

  test('a source with no excerpts cannot cut a line: the hit stands as it is', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Quokka plan' })]);
    tasks.excerptsOf.set('F1', [['brief', 'a quokka']]);
    Reflect.set(tasks, 'excerpts', undefined);
    const answer = await build([tasks]).service.search(query('quokka'));
    expect(answer.hits[0]).toMatchObject({ id: 'F1' });
  });

  test('only the candidates on the page are cut', async () => {
    const tasks = new IndexedSource('cards', 'card');
    for (const id of ['F1', 'F2', 'F3']) longTask(id, `Quokka ${id}`, `a quokka in ${id}`, tasks);
    const { service } = build([tasks]);
    await service.search(query('quokka', { limit: 2 }));
    expect(tasks.excerptsAsked.flatMap(request => request.ids)).toHaveLength(2);
  });
});

describe('a search judges nothing at read time: one answer, one count, one order, for every page', () => {
  /** Six long tasks and a limit of one: the probe of the review. Each task's words are in the index, whole, and none is read again. */
  const six = () => {
    const tasks = new IndexedSource(
      'cards',
      'card',
      ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'].map(id =>
        taskWork({ id, title: `Probe ${id}`, fields: { brief: 'the key is [masked] and probeword' } }),
      ),
    );
    for (const id of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6']) tasks.excerptsOf.set(id, [['brief', 'around probeword']]);
    const redaction = new FakeRedaction();
    redaction.values = ['sk-live-0123456789abcdef'];
    return { tasks, ...build([tasks], { redaction }) };
  };

  test('six long tasks at a limit of one: every page shows one, the count is six on every page, and the pages repeat and skip nothing', async () => {
    const { tasks, service } = six();
    const seen: string[] = [];
    for (let offset = 0; offset < 6; offset += 1) {
      const page = await service.search(query('probeword', { limit: 1, offset }));
      expect(page).toMatchObject({ total: 6 });
      expect(page).not.toHaveProperty('partial');
      expect(page).not.toHaveProperty('building');
      expect(page.hits).toHaveLength(1);
      expect(page.hits[0]?.match.line).toBe('around probeword');
      expect(page.more === true).toBe(offset < 5);
      seen.push(page.hits[0]?.id ?? '');
    }
    expect(seen.toSorted()).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
    expect(new Set(seen).size).toBe(6);
    // The excerpt of a page is asked for that page's one task, never for the others: nothing is read for what is not shown.
    expect(tasks.excerptsAsked.every(request => request.ids.length === 1)).toBe(true);
  });

  test('a store that says it is building answers partial and building, names no cursor, and its other store’s hits are kept', async () => {
    const tasks = new IndexedSource('cards', 'card');
    tasks.found = { works: [], more: false, partial: true, building: true };
    const asks = new IndexedSource('asks', 'ask', [askWork({ id: 'A1', title: 'Quokka plan' })]);
    const answer = await build([tasks, asks]).service.search(query('quokka', { limit: 1 }));
    expect(answer).toMatchObject({ hits: [{ id: 'A1' }], partial: true, building: true });
    expect(answer).not.toHaveProperty('next');
    expect(answer).not.toHaveProperty('more');
  });
});

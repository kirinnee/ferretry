import { describe, expect, test } from 'bun:test';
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
  test('is asked for candidates and never listed by a search', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Relay carrier' })]);
    const { service } = build([tasks]);
    const answer = await service.search(query('relay'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['F1']);
    expect(tasks.reads).toBe(0);
    expect(tasks.asked).toHaveLength(1);
  });

  test('is told the words, the filters and a candidate count that covers the page', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const { service } = build([tasks]);
    await service.search(query('relay', { open: true, project: 'p9', topic: '^A12', limit: 5, offset: 10 }));
    expect(tasks.asked[0]).toEqual({
      q: 'relay',
      open: true,
      closedSince: new Date(NOW_MS - 30 * DAY_MS).toISOString(),
      project: 'p9',
      topic: 'A12',
      limit: 16,
    });
  });

  test('is told no closed window when the search asks for all, and never more than the candidate cap', async () => {
    const tasks = new IndexedSource('cards', 'card');
    const { service } = build([tasks]);
    await service.search(query('relay', { all: true, limit: 50, offset: 250 }));
    expect(tasks.asked[0]).toMatchObject({ limit: 300 });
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

  test('has its candidates masked and judged again on the masked text', async () => {
    const redaction = new FakeRedaction();
    redaction.values = ['hunter2'];
    const tasks = new IndexedSource('cards', 'card', [
      taskWork({ id: 'F1', title: 'Login', fields: { summary: 'the password is hunter2' } }),
      taskWork({ id: 'F2', title: 'Other login', fields: { summary: 'a note' } }),
    ]);
    const { service } = build([tasks], { redaction });
    // The stored text of F1 holds the secret, so the index finds it; masked, it no longer holds the word.
    expect((await service.search(query('hunter2'))).hits).toEqual([]);
    const other = await service.search(query('password'));
    expect(other.hits[0]?.match.line).toBe('the password is [redacted]');
  });

  test('is paged by the offset over its ranked candidates, and says there is more', async () => {
    const works = ['F1', 'F2', 'F3'].map(id => taskWork({ id, title: `Relay ${id}` }));
    const tasks = new IndexedSource('cards', 'card', works);
    tasks.found = { works, total: 3, more: false };
    const { service } = build([tasks]);
    const first = await service.search(query('relay', { limit: 2 }));
    expect(first.hits).toHaveLength(2);
    expect(first.more).toBe(true);
    const second = await service.search(query('relay', { limit: 2, offset: 2 }));
    expect(second.hits).toHaveLength(1);
    expect(second).not.toHaveProperty('more');
  });

  test('counts the larger of what its index counted and what survived the judgement', async () => {
    const tasks = new IndexedSource('cards', 'card', [taskWork({ id: 'F1', title: 'Relay' })]);
    tasks.found = { works: tasks.found.works, total: 40, more: true };
    const { service } = build([tasks]);
    expect(await service.search(query('relay'))).toMatchObject({ total: 40, more: true });
  });

  test('that fails is said once and answers "more" with what the others found', async () => {
    const tasks = new IndexedSource('cards', 'card');
    tasks.searchFails = true;
    const asks = new IndexedSource('asks', 'ask', [askWork({ id: 'A1', title: 'Relay question' })]);
    const { service, warnings } = build([tasks, asks]);
    const answer = await service.search(query('relay'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['A1']);
    expect(answer.more).toBe(true);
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
});

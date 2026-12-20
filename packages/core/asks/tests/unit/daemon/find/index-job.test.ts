/**
 * The agenda's index job (Work wiring E22): the index holds the vault's MASKED text, the job is the only writer of it, and a search that
 * cannot trust the index says `building` and starts the job instead of judging anything itself.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { AskUnavailableError } from '../../../../daemon/lib/store/ports.ts';
import { AskSearch } from '../../../../daemon/find/search.ts';
import { ASK_DIRTY_PAGE } from '../../../../daemon/lib/store/search-schema.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { write } from '../../../support/daemon/find-rig.ts';
import { vaultLikeRedaction } from '../../../support/daemon/vault-like-scope.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const clock = {
  now: () => '2030-01-01T00:00:00.000Z',
  nowMs: () => Date.now(),
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
const make = (over: Partial<ConstructorParameters<typeof AskSearch>[0]> = {}): AskSearch =>
  new AskSearch({ store: rig.store(), clock, redaction: vaultLikeRedaction(rig.secrets), ...over });
/** An ask written straight into the table, the way a write the service never announced would be: only the trigger's mark says so. */
let next = 1000;
const insert = async (title: string, why = 'plain'): Promise<number> => {
  next += 1;
  await write(rig, [
    {
      sql: `INSERT INTO asks (id, kind, title, why, about_kind, raised_by, raiser, raised_at, summary, wording)
            VALUES (?, 'yesno', ?, ?, 'machine', 'daemon', 'plugin-a', '2030-01-01T00:00:00.000Z', 's', 'w')`,
      params: [next, title, why],
    },
  ]);
  return next;
};
const titles = (answer: Awaited<ReturnType<AskSearch['search']>>): string[] =>
  answer.hits.map(hit => hit.ask.title as string).sort();

describe('a search that cannot trust the index', () => {
  test('answers building, partial and nothing else while no index was ever made, and the job it starts makes the next answer', async () => {
    await insert('Okapi census');
    const search = make();
    expect(await search.search({ q: 'okapi' })).toEqual({ hits: [], more: false, partial: true, building: true });
    await search.settled();
    const done = await search.search({ q: 'okapi' });
    expect(titles(done)).toEqual(['Okapi census']);
    expect(done).toMatchObject({ partial: false, more: false });
    expect(done.building).toBeUndefined();
  });

  test('keeps answering from the last masked rows while a write waits for the job, and the job it starts brings the write in', async () => {
    await insert('Quokka before');
    const search = make();
    await search.search({ q: 'quokka' });
    await search.settled();
    await insert('Quokka after');
    // The new ask is marked, not yet indexed: nothing is building, and the answer is the last masked one.
    const during = await search.search({ q: 'quokka' });
    expect(during.building).toBeUndefined();
    expect(titles(during)).toEqual(['Quokka before']);
    await search.settled();
    expect(titles(await search.search({ q: 'quokka' }))).toEqual(['Quokka after', 'Quokka before']);
  });

  test('a value the vault learned makes every ask stale: building until the job has masked them again, and the value is then in no hit and no index row', async () => {
    const word = 'tapirsecretword99';
    await insert('Tapir notes', `the key is ${word} and nothing else`);
    const search = make();
    await search.search({ q: 'tapir' });
    await search.settled();
    expect(titles(await search.search({ q: 'tapir' }))).toEqual(['Tapir notes']);
    const held = async (): Promise<readonly unknown[]> => {
      const answered = await rig
        .db()
        .read<{ c: number }>('SELECT count(*) AS c FROM asks_fts WHERE asks_fts MATCH ?', [`"${word}"`]);
      return answered.ok ? answered.value : [];
    };
    // Indexed before the vault knew it: the word was text like any other.
    expect(await held()).toEqual([{ c: 1 }]);
    rig.secrets.push(word);
    try {
      expect(await search.search({ q: 'tapir' })).toEqual({ hits: [], more: false, partial: true, building: true });
      await search.settled();
      const done = await search.search({ q: 'tapir' });
      expect(titles(done)).toEqual(['Tapir notes']);
      expect(done.building).toBeUndefined();
      // The word the vault holds is in no index row, so no search finds it and no excerpt shows it.
      expect(await held()).toEqual([{ c: 0 }]);
      expect(titles(await search.search({ q: word }))).toEqual([]);
    } finally {
      rig.secrets.pop();
    }
  });

  test('a value the vault learned while a search ran makes that search building, never a hit', async () => {
    await insert('Numbat pending');
    const search = make();
    await search.search({ q: 'numbat' });
    await search.settled();
    let reads = 0;
    const base = vaultLikeRedaction(rig.secrets);
    const learning = {
      ...base,
      saved: {
        ...base.saved,
        // The vault learns a value after the search named the saved secrets the index was made under (its first read), before it shows
        // anything: the second read, after the candidates were read, finds another version.
        version: async (): Promise<string> => {
          reads += 1;
          if (reads === 2) rig.secrets.push('learned-during-the-search');
          return await base.saved.version();
        },
      },
    };
    const during = make({ redaction: learning as never });
    try {
      expect(await during.search({ q: 'numbat' })).toEqual({ hits: [], more: false, partial: true, building: true });
      await during.settled();
    } finally {
      rig.secrets.pop();
    }
    // The job made the index again under the values it then held, and the values are the old ones again now: one more pass.
    const after = make();
    await after.search({ q: 'numbat' });
    await after.settled();
    expect(titles(await after.search({ q: 'numbat' }))).toEqual(['Numbat pending']);
  });
});

describe('the index job', () => {
  const failing = (error: unknown): never =>
    new Proxy(rig.store(), {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async () => {
              throw error;
            }
          : Reflect.get(target, key, receiver),
    }) as never;

  /** A clock whose timers fire only when the test says so: what a failed job waits on is visible, and nothing real is left running. */
  const timers = () => {
    const pending: { at: number; fn: () => void; live: boolean }[] = [];
    let now = 1_000_000;
    return {
      clock: {
        now: () => '2030-01-01T00:00:00.000Z',
        nowMs: () => now,
        after: (ms: number, fn: () => void) => {
          // The job's own turn between batches is a zero delay: it fires at once, as the real timer's next turn would.
          if (ms === 0) {
            setTimeout(fn, 0);
            return () => undefined;
          }
          const entry = { at: now + ms, fn, live: true };
          pending.push(entry);
          return () => {
            entry.live = false;
          };
        },
      },
      live: () => pending.filter(entry => entry.live).length,
      advance: (ms: number) => {
        now += ms;
        for (const entry of pending)
          if (entry.live && entry.at <= now) {
            entry.live = false;
            entry.fn();
          }
      },
    };
  };
  /** The store, failing the job's own state read `times` times (a worker timeout under load); a search's reads are the same SQL family and untouched. */
  const flaky = (times: number, error: unknown = new AskUnavailableError({ kind: 'timeout' })) => {
    let left = times;
    return new Proxy(rig.store(), {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async (query: { sql: string }) => {
              if (left > 0 && query.sql.startsWith('SELECT value FROM asks_fts_state')) {
                left -= 1;
                throw error;
              }
              return await target.rows(query as never);
            }
          : Reflect.get(target, key, receiver),
    }) as never;
  };

  test('says why it failed, once, and tries again by itself after a pause, never sooner; a failure that is not an Error is said too', async () => {
    const said: string[] = [];
    const t = timers();
    const search = make({ store: failing(new Error('disk')), clock: t.clock, warn: m => said.push(m) });
    search.kick();
    await search.settled();
    expect(said).toEqual(['the agenda search index could not be kept current: disk']);
    expect(t.live()).toBe(1);
    // Within the pause nothing starts; the kick is only remembered.
    search.kick();
    await search.settled();
    expect(said).toHaveLength(1);
    t.advance(29_000);
    await search.settled();
    expect(said).toHaveLength(1);
    // The pause ends: the one retry starts with no caller, and its own failure is said and retried the same way.
    t.advance(2_000);
    await search.settled();
    expect(said).toHaveLength(2);
    expect(t.live()).toBe(1);
    await search.close();
    expect(t.live()).toBe(0);
    const odd = make({ store: failing('plain words'), clock: t.clock, warn: m => said.push(m) });
    odd.kick();
    await odd.settled();
    expect(said.at(-1)).toBe('the agenda search index could not be kept current: plain words');
    await odd.close();
    // A store that cannot answer in time is not an error of the index's own.
    const slow = make({
      store: failing(new AskUnavailableError({ kind: 'timeout' })),
      clock: t.clock,
      warn: m => said.push(m),
    });
    slow.kick();
    await slow.settled();
    expect(said.at(-1)).toContain('did not answer');
    await slow.close();
  });

  test('a write that lands inside the back-off of a failed job is found once the pause is over, with only settled() awaited', async () => {
    const t = timers();
    const said: string[] = [];
    const search = make({ store: flaky(0), clock: t.clock });
    await insert('Dugong plan');
    search.kick();
    await search.settled();
    expect(titles(await search.search({ q: 'dugong' }))).toEqual(['Dugong plan']);
    const failing = make({ store: flaky(1), clock: t.clock, warn: m => said.push(m) });
    await insert('Dhole plan');
    failing.kick();
    await failing.settled();
    expect(said).toHaveLength(1);
    // A write inside the pause calls kick() exactly as the service does after every write: remembered, not dropped.
    t.advance(1_000);
    await insert('Bilby plan');
    failing.kick();
    await failing.settled();
    // Nothing is indexed yet, and the answer SAYS so: never a definitive empty for a task that exists.
    const during = await failing.search({ q: 'bilby' });
    expect(during).toMatchObject({ hits: [], partial: true });
    t.advance(31_000);
    await failing.settled();
    const after = await failing.search({ q: 'bilby' });
    expect(titles(after)).toEqual(['Bilby plan']);
    expect(after.partial).toBe(false);
    expect(titles(await failing.search({ q: 'dhole' }))).toEqual(['Dhole plan']);
    await failing.close();
  });

  test('a kick that arrives while the job runs is not lost: the job starts again for it', async () => {
    const store = rig.store();
    let held: (() => void) | undefined;
    let reading: (() => void) | undefined;
    const reachedPage = new Promise<void>(resolve => (reading = resolve));
    let first = true;
    const gated = new Proxy(store, {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async (query: { sql: string }) => {
              const rows = await target.rows(query as never);
              // The job's first look at the marks comes back empty and is held: a write that lands now is not in what it read.
              if (first && query.sql === ASK_DIRTY_PAGE) {
                first = false;
                reading?.();
                await new Promise<void>(resolve => (held = resolve));
                return [] as never;
              }
              return rows;
            }
          : Reflect.get(target, key, receiver),
    }) as never;
    const search = make({ store: gated, clock: timers().clock });
    await insert('Gerenuk old');
    search.kick();
    await reachedPage;
    await insert('Gerenuk new');
    search.kick();
    held?.();
    await search.settled();
    expect(titles(await search.search({ q: 'gerenuk' }))).toEqual(['Gerenuk new', 'Gerenuk old']);
  });

  test('once closed a kick starts nothing, and a close with nothing in flight is quiet', async () => {
    const t = timers();
    const search = make({ store: flaky(1), clock: t.clock, warn: () => undefined });
    search.kick();
    await search.settled();
    expect(t.live()).toBe(1);
    await search.close();
    expect(t.live()).toBe(0);
    search.kick();
    await search.settled();
    await search.close();
    expect(t.live()).toBe(0);
  });

  test('one job at a time, however many writes kick it, and a kick with a warn-less search is quiet', async () => {
    await insert('Pika one');
    const search = make();
    search.kick();
    search.kick();
    await search.settled();
    await search.settled();
    expect(titles(await search.search({ q: 'pika' }))).toEqual(['Pika one']);
    const quiet = make({ store: failing(new Error('disk')) });
    quiet.kick();
    await quiet.settled();
  });
});

describe('what the index is made under: the saved secrets, never a typed value', () => {
  test('a value typed into a ferret moves nothing: no rebuild, the word is findable, and an answer masks it in the title and the excerpt', async () => {
    const word = 'typedtoken99';
    const id = await insert(`Ocelot ${word} plan`, `the line has ${word} in it`);
    const typed: string[] = [];
    const search = make({ redaction: vaultLikeRedaction(rig.secrets, typed) as never });
    await search.search({ q: 'ocelot' });
    await search.settled();
    typed.push(word);
    const answer = await search.search({ q: word, excerpts: [`A${String(id)}`] });
    // Not building (nothing was made again), and the typed word was never masked into the index: it is a word like any other there.
    expect(answer.building).toBeUndefined();
    expect(answer.hits).toHaveLength(1);
    const rows = await rig
      .db()
      .read<{ c: number }>('SELECT count(*) AS c FROM asks_fts WHERE asks_fts MATCH ?', [`"${word}"`]);
    expect(rows.ok ? rows.value : []).toEqual([{ c: 1 }]);
    // The ANSWER is masked with the live scope: the title and the excerpt show the marker, never the typed word.
    expect(answer.hits[0]?.ask.title).toBe('Ocelot [masked] plan');
    expect(answer.hits[0]?.body).toContain('[masked]');
    expect(JSON.stringify(answer)).not.toContain(word);
  });

  test('a new daemon process with the same saved secrets finds the index current: the version is durable, not a per-process digest', async () => {
    await insert('Serval census');
    const first = make();
    await first.search({ q: 'serval' });
    await first.settled();
    const second = make();
    expect(titles(await second.search({ q: 'serval' }))).toEqual(['Serval census']);
    const state = await rig
      .db()
      .read<{ value: string }>("SELECT value FROM asks_fts_state WHERE name = 'saved-version'");
    expect(state.ok ? state.value[0]?.value : undefined).toBe(await vaultLikeRedaction(rig.secrets).saved.version());
  });
});

describe('the index job reads text that holds a NUL or a control character', () => {
  /** A text of `chars` control characters: tiny in bytes, six bytes each once it is JSON, so a row holding it does not fit the worker's page. */
  const heavy = (chars: number): string => `replace(hex(zeroblob(${String(chars / 2)})), '0', char(1))`;

  test('keeps what follows a NUL, in a long field and in a short field of an oversized row', async () => {
    const long = await insert('Quartz long', 'plain');
    await write(rig, [
      {
        sql: `INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, 'Heavy', 0, ${heavy(50_000)} || char(0) || char(10) || 'visiblequartztail')`,
        params: [long],
      },
    ]);
    const short = await insert('Azalea short', 'Before\u0000 visibleazalea');
    await write(rig, [
      {
        sql: `INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, 'Heavy', 0, ${heavy(50_000)})`,
        params: [short],
      },
    ]);
    const search = make();
    await search.search({ q: 'quartz' });
    await search.settled();
    expect(titles(await search.search({ q: 'visiblequartztail' }))).toEqual(['Quartz long']);
    expect(titles(await search.search({ q: 'visibleazalea' }))).toEqual(['Azalea short']);
  });

  test('cuts an excerpt around the match SQLite found: a control character before a far match cannot take the marker’s place, and SQLite’s own equivalences find it', async () => {
    const id = await insert('Maple notes', `Before \u0001 ${'界'.repeat(2000)}\nvisiblemapletail`);
    const sigma = await insert('Sigma notes', 'the word μέσος is here');
    const search = make();
    await search.search({ q: 'maple' });
    await search.settled();
    const far = await search.search({ q: 'visiblemapletail', excerpts: [`A${String(id)}`] });
    expect(far.hits[0]?.body).toContain('visiblemapletail');
    const greek = await search.search({ q: 'μέσοσ', excerpts: [`A${String(sigma)}`] });
    expect(greek.hits[0]?.body).toContain('μέσος');
    // A column no word matched in has no excerpt: an excerpt says which column the words were in.
    expect(greek.hits[0]?.tabs).toBe('');
  });
});

describe('the index job reads an ask that does not fit the worker’s page', () => {
  /** A text of `chars` control characters: tiny in bytes, six bytes each once it is JSON. */
  const heavy = (chars: number): string => `replace(hex(zeroblob(${String(chars / 2)})), '0', char(1))`;

  test('in halves while a batch is too large, and in slices when one ask alone is: the whole text is masked as a whole and indexed', async () => {
    const word = 'dugongtail';
    for (const n of [1, 2]) {
      const id = await insert(`Dugong heavy ${n}`);
      await write(rig, [
        {
          sql: `INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, 'Heavy', 0, ${heavy(50_000)} || ' ${word}${n}')`,
          params: [id],
        },
      ]);
    }
    const search = make();
    await search.search({ q: 'dugong' });
    await search.settled();
    for (const n of [1, 2]) {
      const answer = await search.search({ q: `${word}${n}` });
      expect(titles(answer)).toEqual([`Dugong heavy ${n}`]);
      expect(answer.partial).toBe(false);
    }
  });
});

describe('a reseed is made in chunks, never in one write over every ask', () => {
  test('the marks are written one batch of ids at a time and the version LAST, so a search says building until the last chunk is in', async () => {
    // 450 asks (more than two batches), written in one go; the vault then learns a value, so every ask is behind the index.
    const first = next + 1;
    await write(
      rig,
      Array.from({ length: 450 }, (_, n) => ({
        sql: `INSERT INTO asks (id, kind, title, why, about_kind, raised_by, raiser, raised_at, summary, wording)
              VALUES (?, 'yesno', ?, 'plain', 'machine', 'daemon', 'plugin-a', '2030-01-01T00:00:00.000Z', 's', 'w')`,
        params: [first + n, `Chunk ${String(n)}`],
      })),
    );
    next += 450;
    const warm = make();
    await warm.search({ q: 'chunk' });
    await warm.settled();
    const counted = await rig.db().read<{ c: number }>('SELECT count(*) AS c FROM asks');
    const asks = counted.ok ? (counted.value[0]?.c ?? 0) : 0;
    const writes: { statements: number; sql: string; staleMarked: number }[] = [];
    const real = rig.store();
    const store = new Proxy(real, {
      get: (target, key, receiver) =>
        key === 'writeIndex'
          ? async (statements: readonly { sql: string; params: readonly unknown[] }[]) => {
              const stale = await rig
                .db()
                .read<{ c: number }>('SELECT count(*) AS c FROM asks_fts_dirty WHERE stale = 1');
              writes.push({
                statements: statements.length,
                sql: statements[0]?.sql ?? '',
                staleMarked: stale.ok ? (stale.value[0]?.c ?? 0) : -1,
              });
              return await target.writeIndex(statements as never);
            }
          : Reflect.get(target, key, receiver),
    }) as never;
    rig.secrets.push('chunked-reseed-value');
    try {
      const search = make({ store });
      search.kick();
      await search.settled();
    } finally {
      rig.secrets.pop();
    }
    const reseed = writes.filter(write => write.sql.includes('ON CONFLICT') || write.sql.includes('asks_fts_state'));
    const chunks = reseed.filter(write => write.sql.includes('ON CONFLICT'));
    expect(chunks).toHaveLength(Math.ceil(asks / 200));
    // Each write marks one batch of ids: one statement, and every ask is marked by the end.
    expect(chunks.every(write => write.statements === 1)).toBe(true);
    // Before chunk k is written, 200 * k asks are marked: the marks grow one batch at a time.
    expect(chunks.map(write => write.staleMarked)).toEqual(chunks.map((_, k) => 200 * k));
    expect(reseed.at(-1)?.staleMarked).toBe(asks);
    // The version is written after the last chunk and by itself.
    expect(reseed.at(-1)?.sql).toContain('asks_fts_state');
    expect(reseed.filter(write => write.sql.includes('asks_fts_state'))).toHaveLength(1);
  });
});

describe('a batch whose rows do not fit the worker page together', () => {
  test('is read in halves until each part fits, and every ask is indexed', async () => {
    const first = await insert('Gnu halves one');
    const second = await insert('Gnu halves two');
    let refused = 0;
    const store = new Proxy(rig.store(), {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async (call: { sql: string; params: readonly unknown[] }) => {
              // The first read of the two asks together is too large for the page; each alone, or any other read, answers.
              if (call.sql.includes('FROM asks a WHERE a.id IN') && call.params.length > 1 && refused === 0) {
                refused += 1;
                throw new AskUnavailableError({ kind: 'too-large' } as never);
              }
              return await target.rows(call as never);
            }
          : Reflect.get(target, key, receiver),
    }) as never;
    const search = make({ store });
    search.kick();
    await search.settled();
    expect(refused).toBe(1);
    expect(titles(await make().search({ q: 'gnu halves' }))).toEqual(['Gnu halves one', 'Gnu halves two']);
    expect([first, second].every(id => id > 0)).toBe(true);
  });
});

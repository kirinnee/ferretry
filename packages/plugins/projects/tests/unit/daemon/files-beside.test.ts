import { describe, expect, test } from 'bun:test';
import type { BusError, BusPeer, BusResult } from '@ferretry/kernel/contract/bus';
import type { Instant } from '@ferretry/std';
import { type ProjectIndex, ProjectFolderRefused } from '../../../daemon/features/files/build.ts';
import { IndexCacheBusy, ProjectIndexCache } from '../../../daemon/features/files/cache.ts';
import { heldLists } from '../../../daemon/features/files/lists.ts';
import {
  type ListsApi,
  type ListsAsk,
  ListsAnswerSchema,
  MAX_NAME_BYTES,
  MAX_NAMES_SENT,
} from '../../../daemon/features/files/wire.ts';
import { listsOver } from './files-lists-support.ts';

const entry = (path: string) => ({ path, name: path.split('/').at(-1) ?? path });
const index = (paths: readonly string[]): ProjectIndex => ({
  files: paths.map(entry),
  summary: {
    builtAt: '2026-12-27T00:00:00.000Z' as Instant,
    indexed: paths.length,
    coverage: 'complete',
    skipped: [],
    biggestFolders: [],
    nestedWorktrees: [],
  },
});
const HELD = { kind: 'held', rebuilding: false, summary: index(['a.ts']).summary, paths: ['a.ts'], total: 1 };
const PLACE = { id: 'p', path: '/work/p' };
const READ = { showHidden: false };

/** A list program that answers what `say` says, and what it was asked. */
function program(say: (ask: ListsAsk) => unknown) {
  const asked: ListsAsk[] = [];
  const peer = {
    call: async (_id: string, _method: string, ask: ListsAsk): Promise<BusResult<unknown>> => {
      asked.push(ask);
      const value = say(ask);
      return value instanceof Error
        ? { ok: false, error: { code: value.message, sentence: '' } as BusError }
        : { ok: true, value };
    },
  } as unknown as BusPeer<ListsApi>;
  return { asked, peer };
}
/** The daemon's own list: one name nobody else has, and how often it was built. */
function own() {
  const built: string[] = [];
  const cache = new ProjectIndexCache(
    async path => {
      built.push(path);
      return index(['own.ts']);
    },
    () => 0,
  );
  return { built, cache };
}
const caught = async (run: () => Promise<unknown>): Promise<unknown> => await run().catch((error: unknown) => error);

describe('a project’s files, listed by the program beside the daemon', () => {
  test('it is asked first and the daemon keeps no list of its own', async () => {
    const { asked, peer } = program(() => HELD);
    const mine = own();
    const got = await listsOver(mine.cache, peer).ask('read', PLACE, { ...READ, query: 'a' });

    expect(got).toMatchObject({ paths: ['a.ts'], total: 1, reduced: false });
    expect(asked[0]).toMatchObject({ act: 'read', path: '/work/p', query: 'a', showHidden: false, forget: [] });
    expect(mine.built).toEqual([]);
  });

  test('when it ended, rests, refuses or fails, the daemon lists itself and says so; its own list goes once it answers', async () => {
    for (const code of ['closed', 'parked', 'refused', 'failed', 'too-large', 'unknown-method', 'not-granted']) {
      let down = true;
      const { peer } = program(() => (down ? new Error(code) : HELD));
      const mine = own();
      const lists = listsOver(mine.cache, peer);

      expect(await lists.ask('read', PLACE, READ)).toMatchObject({ paths: ['own.ts'], reduced: true });
      expect(mine.cache.size()).toBe(1);
      down = false;
      expect(await lists.ask('read', PLACE, READ)).toMatchObject({ paths: ['a.ts'], reduced: false });
      expect(mine.cache.size()).toBe(0);
    }
  });

  test('one that is there but still at work is not doubled: busy, try again', async () => {
    for (const code of ['timeout', 'busy']) {
      const mine = own();
      const { peer } = program(() => new Error(code));
      expect(await caught(() => listsOver(mine.cache, peer).ask('read', PLACE, READ))).toBeInstanceOf(IndexCacheBusy);
      expect(mine.built).toEqual([]);
    }
  });

  test('an answer that breaks the agreement is thrown away whole, said once, and the daemon lists itself', async () => {
    const wrong: Record<string, unknown> = {
      'a way out of the project': { ...HELD, paths: ['a.ts', '../x'] },
      'an absolute path': { ...HELD, paths: ['/etc/passwd'] },
      'an empty part': { ...HELD, paths: ['a//b'] },
      'a dot': { ...HELD, paths: ['./a'] },
      'a line break': { ...HELD, paths: ['a\nb'] },
      'one name more than a page and one': { ...HELD, paths: Array.from({ length: MAX_NAMES_SENT + 1 }, () => 'a') },
      'a name without an end': { ...HELD, paths: ['a'.repeat(1_000_000)] },
      'a folder out of the project': {
        ...HELD,
        summary: { ...HELD.summary, biggestFolders: [{ folder: '../x', files: 1 }] },
      },
      'a worktree out of the project': { ...HELD, summary: { ...HELD.summary, nestedWorktrees: ['/x'] } },
      'something more': { ...HELD, secret: 'x' },
      nothing: undefined,
      null: null,
      text: 'a.ts',
    };
    for (const [what, value] of Object.entries(wrong)) {
      const mine = own();
      const said: string[] = [];
      const lists = listsOver(mine.cache, program(() => value).peer, said);
      expect([what, (await lists.ask('read', PLACE, READ)).paths]).toEqual([what, ['own.ts']]);
      await lists.ask('read', PLACE, READ);
      expect([what, said.length]).toEqual([what, 1]);
      expect(said[0]).not.toContain('../x');
    }
  });

  test('ten million names are refused by their number before one of them is looked at', () => {
    const paths = new Proxy([] as string[], {
      get: (target, name) => (name === 'length' ? 10_000_000 : Reflect.get(target, name)),
    });
    expect(ListsAnswerSchema.safeParse({ ...HELD, paths }).success).toBe(false);
  });

  test('a change is only counted and told with the next question; a project never asked about is not remembered', async () => {
    const { asked, peer } = program(() => HELD);
    const lists = listsOver(own().cache, peer);
    lists.invalidate('p');
    await lists.ask('read', PLACE, READ);
    lists.invalidate('p');
    lists.invalidate('p');
    expect(asked).toHaveLength(1);
    await lists.ask('status', PLACE, READ);
    expect(asked.map(ask => ask.changes)).toEqual([0, 2]);
  });

  test('a list that must not be answered from again gets another name at once, and the old one is told until it was heard', async () => {
    let down = false;
    const { asked, peer } = program(() => (down ? new Error('closed') : HELD));
    const mine = own();
    const lists = listsOver(mine.cache, peer);
    await lists.ask('read', PLACE, READ);
    const first = asked[0]?.key ?? '';
    lists.evict('p');
    down = true;
    await lists.ask('read', PLACE, READ);
    down = false;
    await lists.ask('read', PLACE, READ);
    await lists.ask('read', PLACE, READ);

    expect(asked.slice(1).every(ask => ask.key !== first)).toBe(true);
    expect(asked.map(ask => ask.forget)).toEqual([[], [first], [first], []]);
  });

  test('a folder it found private is private here too, and its list is forgotten', async () => {
    const { asked, peer } = program(() => ({ kind: 'refused', reason: 'private' }));
    const lists = listsOver(own().cache, peer);
    const refused = await caught(() => lists.ask('read', PLACE, READ));
    expect(refused).toBeInstanceOf(ProjectFolderRefused);
    expect((refused as ProjectFolderRefused).reason).toBe('private');
    await caught(() => lists.ask('read', PLACE, READ));
    expect(asked[1]?.key).not.toBe(asked[0]?.key);
  });
});

describe('what the list program holds', () => {
  const ask = (over: Partial<ListsAsk> = {}): ListsAsk => ({
    act: 'read',
    key: 'p#0',
    path: '/work/p',
    changes: 0,
    forget: [],
    showHidden: false,
    ...over,
  });

  test('it rebuilds behind an answer only when more changes are named than before, and drops what it is told to', async () => {
    const mine = own();
    const lists = heldLists(mine.cache);
    await lists(ask({ changes: 4 }));
    await lists(ask({ changes: 4 }));
    expect(mine.built).toHaveLength(1);
    expect(await lists(ask({ changes: 5 }))).toMatchObject({ rebuilding: true, paths: ['own.ts'] });
    expect(mine.built).toHaveLength(2);
    await lists(ask({ key: 'q#0', forget: ['p#0'] }));
    expect(mine.cache.size()).toBe(1);
  });

  test('a page is bounded in number and in bytes, and every answer keeps the agreement', async () => {
    const long = Array.from({ length: 400 }, (_, at) => `${'é'.repeat(200)}/${'x'.repeat(190)}${String(at)}`);
    const many = Array.from({ length: 5_000 }, (_, at) => `f${String(at)}.ts`);
    for (const [paths, most] of [
      [many, MAX_NAMES_SENT],
      [long, MAX_NAMES_SENT],
    ] as const) {
      const lists = heldLists(
        new ProjectIndexCache(
          async () => index(paths),
          () => 0,
        ),
      );
      const answer = ListsAnswerSchema.parse(await lists(ask()));
      if (answer.kind !== 'held') throw new Error('not held');
      expect(answer.total).toBe(paths.length);
      expect(answer.paths.length).toBeLessThanOrEqual(most);
      expect(Buffer.byteLength(answer.paths.join(''))).toBeLessThanOrEqual(MAX_NAME_BYTES);
    }
  });

  test('a refused folder and a full house are answers; anything else is not hidden', async () => {
    const saying = async (error: Error) =>
      await caught(
        async () =>
          await heldLists({
            read: async () => {
              throw error;
            },
          } as unknown as ProjectIndexCache)(ask()),
      );
    expect(await saying(new ProjectFolderRefused('private'))).toEqual({ kind: 'refused', reason: 'private' });
    expect(await saying(new IndexCacheBusy())).toEqual({ kind: 'busy' });
    expect(await saying(new Error('boom'))).toBeInstanceOf(Error);
  });

  test('the names held are bounded over every project: the oldest list goes, the newest stays however large', async () => {
    const sizes: Record<string, number> = { '/a': 6, '/b': 3, '/c': 5, '/d': 20 };
    const cache = new ProjectIndexCache(
      async path => index(Array.from({ length: sizes[path] ?? 0 }, (_, at) => `f${String(at)}`)),
      () => 0,
      30_000,
      10,
    );
    await cache.read('a', '/a');
    await cache.read('b', '/b');
    expect(cache.size()).toBe(2);
    await cache.read('c', '/c');
    expect(cache.size()).toBe(2);
    await cache.read('d', '/d');
    expect(cache.size()).toBe(1);
    expect((await cache.read('d', '/d')).index.files).toHaveLength(20);
  });
});

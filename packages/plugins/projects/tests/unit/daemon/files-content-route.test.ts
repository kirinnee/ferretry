import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { visibilityOf } from '../../../daemon/features/folders/fence.ts';
import type { ProjectIndex } from '../../../daemon/features/files/build.ts';
import { ProjectIndexCache } from '../../../daemon/features/files/cache.ts';
import { listsOver } from './files-lists-support.ts';
import type { FolderPins } from '../../../daemon/features/files/pins.ts';
import { type FilePlace, fileContentRoute } from '../../../daemon/features/files/routes.ts';
import { fakeMachine, registryOver } from './support.ts';

/** The fake machine's home is `/work`, so its project `/work/alpha` is inside it. */
const IN_HOME: FilePlace = { home: async () => '/work', resolve: async path => path.replace(/(?<=.)\/+$/u, '') };
const EMPTY: ProjectIndex = {
  files: [],
  summary: {
    builtAt: '2026-11-22T00:00:00.000Z',
    indexed: 0,
    coverage: 'complete',
    skipped: [],
    biggestFolders: [],
    nestedWorktrees: [],
  } as unknown as ProjectIndex['summary'],
};

const callWith = (id: string, query: Record<string, string>, standing: object = {}): CallContext =>
  ({
    request: { query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])), text: async () => '' },
    params: new Map([['id', id]]),
    ...standing,
  }) as unknown as CallContext;
const FERRET_CALL = { credential: { tokenClass: 'ferret', ferret: 'ferret-1' }, actor: 'ferret:ferret-1' };

const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as { status: number; code: string };
  }
  throw new Error('the route answered');
};

/** The status a call came to: 200 when it answered. */
const statusOf = async (run: () => Promise<unknown>): Promise<number> => {
  try {
    await run();
    return 200;
  } catch (error) {
    return (error as { status: number }).status;
  }
};

type Verdict = 'private' | 'unreadable' | 'partial' | 'spent' | undefined;
const world = async (
  options: {
    place?: FilePlace;
    project?: 'ok' | 'private' | 'unavailable';
    verdicts?: Record<string, Verdict>;
    rootReal?: string;
    home?: string;
  } = {},
) => {
  const base = registryOver(fakeMachine(['/work/alpha']));
  const made = await base.registry.register({ kind: 'existing-folder', path: '/work/alpha' });
  if (!made.ok) throw new Error('not registered');
  const asked: { folder: string; path: string; byFerret: boolean | undefined }[] = [];
  const judged: string[] = [];
  const closed = { count: 0 };
  const ferrets = {
    readProjectFileAsPerson: async (folder: string, path: string, byFerret?: boolean) => {
      asked.push({ folder, path, byFerret });
      return { path, size: 3, content: 'abc' };
    },
  };
  const pins = async (): Promise<FolderPins> => {
    const project = options.project ?? 'ok';
    return {
      project: async () =>
        project === 'ok'
          ? {
              ok: true,
              root: { rootReal: options.rootReal ?? '/work/alpha', close: async () => void closed.count++ } as never,
            }
          : { ok: false, reason: project },
      nested: async () => ({ ok: false, reason: 'unavailable' }),
      descendant: async (real: string) => {
        judged.push(real);
        return options.verdicts?.[real];
      },
      settled: async () => undefined,
      ...(options.home === undefined ? {} : { home: options.home }),
    } as unknown as FolderPins;
  };
  const cache = new ProjectIndexCache(
    async () => EMPTY,
    () => 0,
  );
  const route = (given: { readProjectFileAsPerson?: unknown } | null = ferrets) =>
    fileContentRoute(
      base.registry,
      listsOver(cache),
      options.place ?? IN_HOME,
      () => (given ?? undefined) as never,
      pins,
    );
  return { id: made.value.id, asked, judged, closed, route };
};

describe('GET /v1/projects/:id/files/content', () => {
  test('reads the registered folder and the path through Ferrets, as a person, and closes the folder it held', async () => {
    const w = await world();
    const response = await w.route()(callWith(w.id, { path: 'src/app.ts' }));
    expect(response.status).toBe(200);
    expect(JSON.parse(String(response.body))).toEqual({ path: 'src/app.ts', size: 3, content: 'abc' });
    expect(w.asked).toEqual([{ folder: '/work/alpha', path: 'src/app.ts', byFerret: false }]);
    expect(w.judged).toEqual(['/work/alpha/src']);
    expect(w.closed.count).toBe(1);
  });

  test('a ferret call is refused 403 before the project, the folders or the reader are touched', async () => {
    const w = await world();
    const error = await failure(() => w.route()(callWith(w.id, { path: 'a.txt' }, FERRET_CALL)));
    expect(error.status).toBe(403);
    expect(w.asked).toEqual([]);
    expect(w.judged).toEqual([]);
  });

  test.each([
    ['empty', ''],
    ['absolute', '/etc/passwd'],
    ['climbing', '../x'],
    ['climbing in the middle', 'a/../../x'],
    ['a dot segment', 'src/./a.ts'],
    ['a dot inside a secret pair', '.docker/./config.json'],
    ['a trailing slash', 'src/'],
    ['a doubled slash', 'src//a.ts'],
    ['a line break', 'a\nb.ts'],
    ['a NUL', 'a\0b'],
    ['a backslash', 'a\\b'],
  ])('a path that is %s is a plain 400 and nothing is read', async (_name, path) => {
    const w = await world();
    const error = await failure(() => w.route()(callWith(w.id, { path })));
    expect(error.status).toBe(400);
    expect(w.asked).toEqual([]);
  });

  test('only path is a parameter: anything else, and no path at all, is 400', async () => {
    const w = await world();
    for (const query of [{ path: 'a.txt', rev: 'head' }, { path: 'a.txt', format: 'base64' }, {}] as Record<
      string,
      string
    >[]) {
      expect((await failure(() => w.route()(callWith(w.id, query)))).status).toBe(400);
    }
    expect(w.asked).toEqual([]);
  });

  test('without Ferrets, or a Ferrets that has no such method, it says so (503) and reads nothing', async () => {
    const w = await world();
    expect((await failure(() => w.route(null)(callWith(w.id, { path: 'a.txt' })))).status).toBe(503);
    expect((await failure(() => w.route({})(callWith(w.id, { path: 'a.txt' })))).status).toBe(503);
  });

  test('a folder that is no longer the registered place reads nothing', async () => {
    const swapped: FilePlace = { home: async () => '/work', resolve: async () => '/work/elsewhere' };
    const w = await world({ place: swapped });
    const error = await failure(() => w.route()(callWith(w.id, { path: 'a.txt' })));
    expect(error.status).toBe(404);
    expect(w.asked).toEqual([]);
  });

  test('a private project folder is 403, an unavailable one 404, and nothing is read', async () => {
    const priv = await world({ project: 'private' });
    expect((await failure(() => priv.route()(callWith(priv.id, { path: 'a.txt' })))).status).toBe(403);
    const gone = await world({ project: 'unavailable' });
    expect((await failure(() => gone.route()(callWith(gone.id, { path: 'a.txt' })))).status).toBe(404);
    expect([...priv.asked, ...gone.asked]).toEqual([]);
  });

  test('every folder on the way is judged by the list’s policy: a private one is 403, one not judged is not opened', async () => {
    const priv = await world({ verdicts: { '/work/alpha/.ssh': 'private' } });
    const error = await failure(() => priv.route()(callWith(priv.id, { path: '.ssh/config' })));
    expect(error.status).toBe(403);
    const deep = await world({ verdicts: { '/work/alpha/a/b': 'partial' } });
    expect((await failure(() => deep.route()(callWith(deep.id, { path: 'a/b/c/f.txt' })))).status).toBe(404);
    expect(deep.judged).toEqual(['/work/alpha/a', '/work/alpha/a/b']);
    expect([...priv.asked, ...deep.asked]).toEqual([]);
  });

  test('whatever the list leaves out as secret, the route refuses: judged with the same base (root and home)', async () => {
    const paths = [
      'src/a.ts',
      '.claude/settings.json',
      '.codex/config.toml',
      '.docker/config.json',
      '.config/gh/hosts.yml',
      'app/.claude/x.json',
      '.env',
      'docs/readme.md',
    ];
    // Where the project folder IS where the home's own folders lie: the home-only names are secret there and only there.
    const atHome = await world({ home: '/work/alpha' });
    const elsewhere = await world({ home: '/home/other' });
    for (const [place, base] of [
      [atHome, { root: '/work/alpha', home: '/work/alpha' }],
      [elsewhere, { root: '/work/alpha', home: '/home/other' }],
    ] as const) {
      for (const path of paths) {
        const refused = (await statusOf(async () => await place.route()(callWith(place.id, { path })))) === 403;
        expect([path, refused]).toEqual([path, visibilityOf(path, base) === 'secret']);
      }
    }
  });

  test('a project folder that is itself a key store (its real place is ~/.ssh) is private and nothing is read', async () => {
    const w = await world({ rootReal: '/home/owner/.ssh', home: '/home/owner' });
    expect((await failure(() => w.route()(callWith(w.id, { path: 'config' })))).status).toBe(403);
    expect(w.asked).toEqual([]);
  });
});

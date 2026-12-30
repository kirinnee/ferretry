/**
 * The stored answers of pull requests are held to a number of files, over ALL projects together, on a real temp disk
 * (never a real home): a home that already holds more is tidied at the start, a write makes room first, a project that
 * is watched goes last, a file that will not go does not stop the rest, and a file in a folder that is no answer of ours
 * (or a folder that cannot be read) never stops the answers of another project.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state } from '@ferretry/kernel/host';
import type { Log } from '@ferretry/kernel/contract';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import { MAX_CACHE_FILES, PULLS_CACHE } from '../../contract/index.ts';
import { PullsCache } from '../../daemon/lib/cache/store.ts';

const A1 = 'github-1' as GitAccountId;
const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const projectId = (at: number): string => `00000000-0000-4000-8000-${String(at).padStart(12, '0')}`;

async function world(watched: ReadonlySet<string> = new Set()) {
  const home = join(await realpath(await mkdtemp(`${tmpdir()}/fy-pulls-count-`)), 'fy-home');
  parents.push(join(home, '..'));
  await mkdir(join(home, 'state', 'pulls'), { recursive: true, mode: 0o700 });
  const port = state.createStatePort({ home, pluginId: 'pulls', files: [PULLS_CACHE], fs: state.createNodeHostFs() });
  let tick = 0;
  const warned: string[] = [];
  const make = (over: Partial<typeof port> = {}) =>
    new PullsCache(
      { ...port, ...over },
      () => {
        tick += 1;
        return Date.now() + tick;
      },
      { ...quiet, warn: message => void warned.push(message) },
      async () => watched,
    );
  /** Answers put on the disk behind the cache's back: a home that grew before this build, or by another road. */
  const seed = async (projects: number, perProject: number, first = 0): Promise<void> => {
    for (let at = first; at < first + projects; at += 1)
      for (let start = 0; start < perProject; start += 250)
        await Promise.all(
          Array.from({ length: Math.min(250, perProject - start) }, (_, n) =>
            port.write(
              PULLS_CACHE,
              JSON.stringify({ format: 1 }) as never,
              `${projectId(at)}/${A1}-${String(start + n).padStart(32, '0')}.json`,
            ),
          ),
        );
  };
  const places = async (): Promise<number> => {
    let total = 0;
    for (const each of await readdir(join(home, 'state', 'pulls', 'cache')))
      total += 1 + (await readdir(join(home, 'state', 'pulls', 'cache', each))).length;
    return total;
  };
  return { home, make, seed, places, warned, port };
}

describe('the stored answers are held to a number of files', () => {
  test('a home that already holds 5,000 is tidied at the start with no hand', async () => {
    const w = await world();
    await w.seed(50, 100);
    expect(await w.places()).toBeGreaterThan(MAX_CACHE_FILES);
    await w.make().tidy();
    expect(await w.places()).toBeLessThanOrEqual(MAX_CACHE_FILES);
  }, 120_000);

  test('a write makes room first: the oldest goes, the new answer is read, a replaced answer takes no new place', async () => {
    const w = await world();
    await w.seed(1, MAX_CACHE_FILES - 10);
    const cache = w.make();
    const second = projectId(1);
    for (let at = 0; at < 8; at += 1) await cache.put(second, A1, `/p${at}`, { etag: 'e', body: at });
    expect(await w.places()).toBe(MAX_CACHE_FILES);
    await cache.put(second, A1, '/p5', { etag: 'e2', body: 'again' });
    expect(await w.places()).toBe(MAX_CACHE_FILES);
    await cache.put(second, A1, '/new', { etag: 'n', body: 'new' });
    expect(await w.places()).toBe(MAX_CACHE_FILES);
    expect(await cache.get(second, A1, '/new')).toMatchObject({ etag: 'n' });
    expect(await cache.get(second, A1, '/p0')).toMatchObject({ etag: 'e' });
    expect(await cache.get(second, A1, '/p5')).toMatchObject({ etag: 'e2' });
    expect((await readdir(join(w.home, 'state', 'pulls', 'cache', projectId(0)))).length).toBe(
      MAX_CACHE_FILES - 10 - 1,
    );
  }, 120_000);

  test('a new answer written right after a big tidy is read', async () => {
    const w = await world();
    await w.seed(14, 250);
    const cache = w.make();
    await cache.tidy();
    expect(await w.places()).toBeLessThanOrEqual(MAX_CACHE_FILES);
    await cache.put(projectId(0), A1, '/after', { etag: 'a', body: 1 });
    expect(await cache.get(projectId(0), A1, '/after')).toMatchObject({ etag: 'a' });
  }, 120_000);

  test('a watched project goes last', async () => {
    const watched = projectId(0);
    const w = await world(new Set([watched]));
    await w.seed(14, 250);
    await w.make().tidy();
    const left = await readdir(join(w.home, 'state', 'pulls', 'cache', watched)).catch(() => []);
    expect(left.length).toBe(250);
  }, 120_000);

  test('a file that will not go is told and does not stop the rest', async () => {
    const w = await world();
    await w.seed(14, 250);
    let refused = 0;
    const cache = w.make({
      remove: async (...args: Parameters<typeof w.port.remove>) => {
        refused += 1;
        if (refused === 1) throw new Error('read-only');
        return await w.port.remove(...args);
      },
    });
    await cache.tidy();
    expect(w.warned).toContain('a cache file could not be removed');
    expect(await w.places()).toBeLessThanOrEqual(MAX_CACHE_FILES + 1);
  }, 120_000);

  test('a file that is no answer of ours in one project stops no other project: puts, reads and the tidy all go on', async () => {
    const w = await world();
    const odd = projectId(0);
    await mkdir(join(w.home, 'state', 'pulls', 'cache', odd), { recursive: true, mode: 0o700 });
    // What a write cut off by a hard stop leaves behind: a scratch file whose name begins with a dot.
    await writeFile(join(w.home, 'state', 'pulls', 'cache', odd, '.answer.json.0123456789abcdef.tmp'), 'x', {
      mode: 0o600,
    });
    await w.seed(14, 250, 1);
    const cache = w.make();
    await cache.tidy();
    expect(await w.places()).toBeLessThanOrEqual(MAX_CACHE_FILES + 2);
    await cache.put(projectId(20), A1, '/fresh', { etag: 'f', body: 1 });
    expect(await cache.get(projectId(20), A1, '/fresh')).toMatchObject({ etag: 'f' });
    await cache.put(odd, A1, '/own', { etag: 'o', body: 1 });
    expect(await cache.get(odd, A1, '/own')).toMatchObject({ etag: 'o' });
    expect(w.warned).toContain('a file in the cache is no answer of ours and is left alone');
    expect(await readdir(join(w.home, 'state', 'pulls', 'cache', odd))).toContain('.answer.json.0123456789abcdef.tmp');
  }, 120_000);

  test('a folder that cannot be read is said once, is no empty folder, and is read again at the next count', async () => {
    const w = await world();
    await w.seed(14, 250);
    const broken = projectId(3);
    let unreadable = true;
    const cache = w.make({
      entries: async (...args: Parameters<typeof w.port.entries>) => {
        if (unreadable && args[1] === broken) throw new Error('unreadable');
        return await w.port.entries(...args);
      },
    });
    await cache.tidy();
    await cache.tidy();
    expect(w.warned.filter(line => line === 'a folder of the cache could not be read')).toHaveLength(1);
    // It is not taken for empty: its folder stays, and its files are still there.
    expect((await readdir(join(w.home, 'state', 'pulls', 'cache', broken))).length).toBe(250);
    await cache.put(projectId(20), A1, '/fresh', { etag: 'f', body: 1 });
    expect(await cache.get(projectId(20), A1, '/fresh')).toMatchObject({ etag: 'f' });
    unreadable = false;
    await cache.tidy();
    expect(await w.places()).toBeLessThanOrEqual(MAX_CACHE_FILES);
  }, 120_000);
});

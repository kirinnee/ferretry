import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { ProjectId, ProjectRepo } from '../../../contract/index.ts';
import type { CallContext } from '@ferretry/kernel/contract';
import { keepScan, reposRoute } from '../../../daemon/features/repos/routes.ts';
import type { FolderBrowser, HeldFolder } from '../../../daemon/features/folders/port.ts';
import { fakeMachine, registryOver } from './support.ts';

const AT = '2026-12-19T00:00:00.000Z' as Instant;
const HOME = '/home/owner';
const P = `${HOME}/p`;
const ORIGIN = 'git@github.com:o/app.git';

type Checkout = { readonly origin?: string; readonly gitFile?: string };

/** A project folder as `folder -> child names`, where every name in `checkouts` is a repository (by absolute path). */
function world(tree: Record<string, readonly string[]>, checkouts: Record<string, Checkout>): FolderBrowser {
  return {
    home: async () => HOME,
    holdsSignIn: async () => false,
    leaf: async path => (path in tree ? 'present' : 'missing'),
    realPaths: async paths => paths.filter(path => path in tree),
    open: async (path, verdict) => {
      if (!(path in tree)) return { ok: false, reason: 'refused' };
      const judged = await verdict(path);
      if (judged !== undefined) return { ok: false, reason: judged };
      const folder: HeldFolder = {
        real: path,
        entries: async limit => ({
          entries: (tree[path] ?? []).slice(0, limit).map(name => ({ name, kind: 'directory' as const, modified: AT })),
          more: (tree[path] ?? []).length > limit,
        }),
        lookup: async name => ((name === '.git' ? path : `${path}/${name}`) in checkouts ? 'present' : 'missing'),
        readText: async rel => {
          const inside = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
          const leaf = rel.slice(rel.lastIndexOf('/') + 1);
          if (rel === '.git/config') return configOf(checkouts[path]);
          if (rel === '.git') return checkouts[path]?.gitFile;
          if (leaf === 'config' && inside.endsWith('/.git'))
            return configOf(checkouts[`${path}/${inside.slice(0, -'/.git'.length)}`]);
          if (leaf === '.git') return checkouts[`${path}/${inside}`]?.gitFile;
          return undefined;
        },
        hasGit: async name => `${path}/${name}` in checkouts,
        device: async () => 'd1',
        makeLeaf: async () => ({ kind: 'failed' }),
        close: async () => undefined,
      };
      return { ok: true, folder };
    },
  };
}
const configOf = (checkout: Checkout | undefined): string | undefined =>
  checkout?.origin === undefined ? undefined : `[remote "origin"]\n\turl = ${checkout.origin}\n`;

const call = (id: string): CallContext =>
  ({
    request: { text: async () => '' },
    params: new Map([['id', id]]),
    governance: { governed: false, decide: () => ({ allowed: true, refusal: 'granted' }) },
  }) as unknown as CallContext;

describe('the plain repos answer when its walk was cut short', () => {
  const tree: Record<string, readonly string[]> = { [P]: ['app', 'app-2'], [`${P}/app`]: [], [`${P}/app-2`]: [] };
  const checkouts: Record<string, Checkout> = { [`${P}/app`]: { origin: ORIGIN }, [`${P}/app-2`]: { origin: ORIGIN } };
  const saved = {
    path: 'app',
    checkouts: 3,
    checkoutPaths: ['app', 'app-2', 'app-3'],
    commonDirectories: ['/x/app/.git', '/x/app-3/.git'],
  };

  const run = async (cutAfter: number) => {
    const machine = fakeMachine([P], { [P]: `${P}/.git` });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: P });
    if (!added.ok) throw new Error('setup');
    await registry.recordRepos(added.value.id, [saved], true);
    let looks = 0;
    const route = reposRoute(registry, { browser: world(tree, checkouts) }, undefined, () =>
      ++looks > cutAfter ? 30_000 : 0,
    );
    const got = JSON.parse(String((await route(call(added.value.id))).body)) as { truncated: boolean };
    return { got, repos: (await registry.find(added.value.id))?.repos };
  };

  test('a clone the walk did not reach stays on the saved row: the cut never shrinks checkoutPaths', async () => {
    const cut = await run(4);
    expect(cut.got.truncated).toBe(true);
    expect(cut.repos?.[0]).toMatchObject({ path: 'app', checkouts: 3, checkoutPaths: ['app', 'app-2', 'app-3'] });
    expect(cut.repos?.[0]?.commonDirectories).toEqual(expect.arrayContaining(['/x/app/.git', '/x/app-3/.git']));
  });

  test('a walk that finished is the truth: the clone that is gone drops out', async () => {
    const whole = await run(Number.MAX_SAFE_INTEGER);
    expect(whole.got.truncated).toBe(false);
    expect(whole.repos?.[0]).toMatchObject({ path: 'app', checkoutPaths: ['app', 'app-2'] });
  });
});

describe('two scans of one project that overlap', () => {
  const clones = (names: readonly string[]) => ({
    tree: { [P]: names, ...Object.fromEntries(names.map(name => [`${P}/${name}`, [] as string[]])) },
    checkouts: Object.fromEntries(names.map(name => [`${P}/${name}`, { origin: ORIGIN }])),
  });

  /**
   * A cut scan stalls at one of its two reads of the record (`1`: it has read the project and not walked yet; `2`: it reads the
   * saved row inside its publication step), a complete scan runs while it waits, and the cut scan is released. Stalled at `2`,
   * the complete scan walks and is queued behind it (`discovered` fires the moment before its step queues); stalled at `1`, the
   * complete scan publishes before the cut scan walks, so the cut scan's own project is stale by the time it publishes.
   */
  const overlap = async (
    saved: readonly ProjectRepo[],
    cutWorld: ReturnType<typeof clones>,
    cutLooks: number,
    wholeWorld: ReturnType<typeof clones>,
    stallAt: 1 | 2 = 2,
  ) => {
    const machine = fakeMachine([P], { [P]: `${P}/.git` });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: P });
    if (!added.ok) throw new Error('setup');
    const id = added.value.id;
    await registry.recordRepos(id, saved, true);

    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    let reads = 0;
    let reached: () => void = () => undefined;
    const atRead = new Promise<void>(resolve => (reached = resolve));
    const slow = new Proxy(registry, {
      get: (target, key) =>
        key === 'find'
          ? async (which: ProjectId) => {
              const row = await target.find(which);
              if (++reads === stallAt) {
                reached();
                await held;
              }
              return row;
            }
          : (Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key)),
    });
    let looks = 0;
    const cut = reposRoute(slow, { browser: world(cutWorld.tree, cutWorld.checkouts) }, undefined, () =>
      ++looks > cutLooks ? 30_000 : 0,
    );
    const first = cut(call(id));
    await atRead;
    let queued: () => void = () => undefined;
    const published = new Promise<void>(resolve => (queued = resolve));
    const second = keepScan(
      registry,
      { browser: world(wholeWorld.tree, wholeWorld.checkouts) },
      () => undefined,
      added.value,
      async () => undefined,
      undefined,
      () => queued(),
    );
    if (stallAt === 2) await published;
    else await second;
    release();
    const [answer] = await Promise.all([first, second]);
    return { registry, id, cut: JSON.parse(String(answer.body)) as { truncated: boolean } };
  };

  test('a complete scan that lands while a cut scan is waiting to publish is not undone by it', async () => {
    const { registry, id, cut } = await overlap(
      [{ path: 'app', checkouts: 2, checkoutPaths: ['app', 'app-2'] }],
      clones(['app', 'app-2']),
      4,
      clones(['app', 'app-2', 'app-3']),
    );
    expect(cut.truncated).toBe(true);
    expect((await registry.find(id))?.repos?.[0]).toMatchObject({
      path: 'app',
      checkoutPaths: ['app', 'app-2', 'app-3'],
    });
  });

  test('a complete scan that EMPTIES the list is not undone either: the cut scan cannot bring back a checkout it did not see', async () => {
    // One grouped repository `[a, b]`: the cut scan reaches only `a`, the complete scan, which ran first, found nothing at all.
    const { registry, id, cut } = await overlap(
      [{ path: 'a', checkouts: 2, checkoutPaths: ['a', 'b'] }],
      clones(['a', 'b']),
      4,
      clones([]),
      1,
    );
    expect(cut.truncated).toBe(true);
    // It records what it saw (`a`), and nothing of the checkout and the count only the list it never re-read held.
    const [row, ...others] = (await registry.find(id))?.repos ?? [];
    expect(others).toEqual([]);
    expect(row?.path).toBe('a');
    expect(row?.checkoutPaths).toBeUndefined();
    expect(row?.checkouts).toBeUndefined();
  });
});

describe('a project removed while its scan waits to publish', () => {
  test('still answers 404, as it always did', async () => {
    const machine = fakeMachine([P], { [P]: `${P}/.git` });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: P });
    if (!added.ok) throw new Error('setup');
    await registry.remove(added.value.id);
    const gone = await keepScan(
      registry,
      { browser: world({ [P]: [] }, {}) },
      () => undefined,
      added.value,
      async () => undefined,
    ).catch((error: unknown) => error as { status: number });
    expect(gone).toMatchObject({ status: 404 });
  });
});

describe('a project moved while its scan runs', () => {
  const P2 = `${HOME}/moved`;
  const started = async () => {
    const machine = fakeMachine([P, P2], { [P]: `${P}/.git` });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: P });
    if (!added.ok) throw new Error('setup');
    const scanning = {
      browser: world({ [P]: ['app'], [`${P}/app`]: [] }, { [`${P}/app`]: { origin: ORIGIN } }),
    };
    return { registry, scanning, id: added.value.id, stale: added.value };
  };

  test('publishes nothing: the scan read the old folder, so its rows are dropped and the record is as the move left it', async () => {
    const { registry, scanning, id, stale } = await started();
    expect((await registry.move(id, P2)).ok).toBe(true);
    let said = 0;
    const answer = await keepScan(
      registry,
      scanning,
      () => said++,
      stale,
      async () => undefined,
    );
    expect(said).toBe(0);
    expect((await registry.find(id))?.path).toBe(P2);
    expect((await registry.find(id))?.repos).toBeUndefined();
    expect(answer.repos).toEqual([]);
  });

  test('a scan of the folder the project still has publishes as before', async () => {
    const { registry, scanning, id, stale } = await started();
    await keepScan(
      registry,
      scanning,
      () => undefined,
      stale,
      async () => undefined,
    );
    expect((await registry.find(id))?.repos?.map(repo => repo.path)).toEqual(['app']);
  });
});

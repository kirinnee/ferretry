import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { ProjectId } from '../../../contract/index.ts';
import type { CallContext } from '@ferretry/kernel/contract';
import { reposRoute } from '../../../daemon/features/repos/routes.ts';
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

  test('a complete scan that lands while a cut scan is waiting to publish is not undone by it', async () => {
    const machine = fakeMachine([P], { [P]: `${P}/.git` });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: P });
    if (!added.ok) throw new Error('setup');
    const id = added.value.id;
    await registry.recordRepos(id, [{ path: 'app', checkouts: 2, checkoutPaths: ['app', 'app-2'] }], true);

    // The cut scan reads the saved row, then stalls before it writes.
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
              if (++reads === 2) {
                reached();
                await held;
              }
              return row;
            }
          : (Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key)),
    });
    const old = clones(['app', 'app-2']);
    const now = clones(['app', 'app-2', 'app-3']);
    let looks = 0;
    const cut = reposRoute(slow, { browser: world(old.tree, old.checkouts) }, undefined, () =>
      ++looks > 4 ? 30_000 : 0,
    );
    const whole = reposRoute(registry, { browser: world(now.tree, now.checkouts) });

    const first = cut(call(id));
    await atRead;
    const second = whole(call(id));
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    await Promise.all([first, second]);

    expect((await registry.find(id))?.repos?.[0]).toMatchObject({
      path: 'app',
      checkoutPaths: ['app', 'app-2', 'app-3'],
    });
  });
});

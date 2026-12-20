import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { rescanSetUpProjects } from '../../../daemon/features/repos/boot-rescan.ts';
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

describe('the boot rescan of a big project', () => {
  const tree: Record<string, readonly string[]> = { [P]: ['app', 'app-2'], [`${P}/app`]: [], [`${P}/app-2`]: [] };
  const checkouts: Record<string, Checkout> = { [`${P}/app`]: { origin: ORIGIN }, [`${P}/app-2`]: { origin: ORIGIN } };
  const saved = { path: 'app', checkouts: 2, checkoutPaths: ['app', 'app-2'], commonDirectories: ['/x/app/.git'] };

  const run = async (cutAfter: number) => {
    const machine = fakeMachine([P], { [P]: `${P}/.git` });
    const { registry } = registryOver(machine);
    const added = await registry.register({ kind: 'existing-folder', path: P });
    if (!added.ok) throw new Error('setup');
    await registry.recordRepos(added.value.id, [saved], true);
    let looks = 0;
    const changed: string[] = [];
    await rescanSetUpProjects({
      registry,
      scan: { browser: world(tree, checkouts) },
      listChanged: id => void changed.push(id),
      aborted: () => false,
      now: () => (++looks > cutAfter ? 30_000 : 0),
    });
    return { repos: (await registry.find(added.value.id))?.repos, changed };
  };

  test('a walk the clock cut short leaves the saved row exactly as it was: no clone drops out of its identity', async () => {
    const cut = await run(4);
    expect(cut.repos).toEqual([saved]);
    expect(cut.changed).toEqual([]);
  });

  test('a walk that finished keeps what it found', async () => {
    const whole = await run(Number.MAX_SAFE_INTEGER);
    expect(whole.repos?.[0]).toMatchObject({ path: 'app', checkoutPaths: ['app', 'app-2'] });
  });
});

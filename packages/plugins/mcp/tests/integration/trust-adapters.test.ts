import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigPort, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import {
  EMPTY_MCP_CATALOG_STATE,
  type McpCatalogStateFile,
  type McpTrustConfig,
  orgLoosening,
  orgLooseningBefore,
} from '../../contract/index.ts';
import { gitRepoFacts } from '../../daemon/adapters/git-repo-facts.ts';
import { coversOf } from '../../daemon/lib/catalog/trust.ts';
import { ConfigTrustOrgs } from '../../daemon/adapters/trust-orgs.ts';
import { repoIdentity } from '../../daemon/lib/catalog/repo-identity.ts';
import { McpCatalog } from '../../daemon/lib/catalog/service.ts';
import { KnownAndFerretFolders } from '../../daemon/lib/inventory/folders.ts';
import { FakeOrgs, NOW } from '../support/trust.ts';

/**
 * Which repository a folder is, as git says it (real git, real worktrees in a scratch folder), and the organization allowlist
 * through the kernel's config port. The identity must be one for every worktree of a clone and another for a fork.
 */

let scratch = '';
const run = async (args: readonly string[], cwd: string): Promise<void> => {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    stdout: 'ignore',
    stderr: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if ((await child.exited) !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${await new Response(child.stderr).text()}`);
};
const commit = async (cwd: string) =>
  await run(['-c', 'user.name=fake', '-c', 'user.email=fake@example.test', 'commit', '--allow-empty', '-m', 'x'], cwd);

/** The kernel's spawn port for these tests: a real `git`, exactly as called. */
const spawn = {
  run: async (
    program: string,
    args: readonly string[],
    options?: { readonly env?: Readonly<Record<string, string>> },
  ) => {
    const child = Bun.spawn([program, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', ...options?.env },
    });
    const stdout = await new Response(child.stdout).text();
    return { stdout, stderr: '', exitCode: await child.exited } as never;
  },
};

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'fy-mcp-trust-')));
  await mkdir(join(scratch, 'plain'));
  await mkdir(join(scratch, 'app'));
  await run(['init', '-b', 'main'], join(scratch, 'app'));
  await run(['remote', 'add', 'origin', 'git@github.com:Liftoff/app.git'], join(scratch, 'app'));
  await commit(join(scratch, 'app'));
  await run(['worktree', 'add', '-b', 'feature/x', join(scratch, 'app-wt')], join(scratch, 'app'));
  await run(['worktree', 'add', '--detach', join(scratch, 'app-detached')], join(scratch, 'app'));
  await mkdir(join(scratch, 'bare-origin-less'));
  await run(['init', '-b', 'main'], join(scratch, 'bare-origin-less'));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('what git says about a folder', () => {
  test('FINDING (open, for the owner of the trust rule): a folder with a MADE-UP remote that names a trusted organization is covered by it', async () => {
    // Nobody checks the remote against GitHub: `git init` and one `git remote add` is all it takes, so the organization's yes reaches
    // a folder the organization never owned. The held sentence says so ("every folder whose GitHub remote names O").
    const made = join(scratch, 'made-up');
    await mkdir(made);
    await run(['init', '-b', 'main'], made);
    await run(['remote', 'add', 'origin', 'https://github.com/Example-Org/not-theirs.git'], made);

    const identity = repoIdentity(await gitRepoFacts(spawn, realpath)(made));

    expect(coversOf({}, identity, ['example-org']).map(cover => cover.scope)).toEqual(['org']);
    expect(coversOf({}, identity, ['acme'])).toEqual([]);
  });

  test('a clone is its common directory, its origin and its branch; a worktree shares the first two', async () => {
    const facts = gitRepoFacts(spawn, realpath);
    const main = await facts(join(scratch, 'app'));
    const worktree = await facts(join(scratch, 'app-wt'));

    expect(main).toEqual({
      common: join(scratch, 'app', '.git'),
      top: join(scratch, 'app'),
      origin: 'git@github.com:Liftoff/app.git',
      branch: 'main',
    });
    expect(worktree).toMatchObject({
      common: main.common,
      top: join(scratch, 'app-wt'),
      origin: main.origin,
      branch: 'feature/x',
    });
    expect(repoIdentity(worktree).key).toBe(repoIdentity(main).key);
    expect(repoIdentity(main).key).toBe('github.com/liftoff/app');
  });

  test('a detached worktree has no branch, a repository with no origin has none, and a folder git does not know is its own', async () => {
    const facts = gitRepoFacts(spawn, realpath);
    expect((await facts(join(scratch, 'app-detached'))).branch).toBeUndefined();
    const bare = await facts(join(scratch, 'bare-origin-less'));
    expect(bare.origin).toBeUndefined();
    expect(repoIdentity(bare).key).toBe(`local:${join(scratch, 'bare-origin-less', '.git')}`);

    expect(await facts(join(scratch, 'plain'))).toEqual({ common: join(scratch, 'plain') });
  });

  test('a folder whose .git file merely names another clone is not a worktree of it, and reports nothing of it', async () => {
    const facts = gitRepoFacts(spawn, realpath);
    const app = join(scratch, 'app');
    const own = await facts(app);
    expect(own.origin).toBe('git@github.com:Liftoff/app.git');

    // `gitdir: <clone>/.git`: git then answers with the clone's common directory, origin and branch.
    const forged = join(scratch, 'forged');
    await mkdir(forged);
    await writeFile(join(forged, '.git'), `gitdir: ${join(app, '.git')}\n`);
    expect(await facts(forged)).toEqual({ common: forged });
    expect(repoIdentity(await facts(forged)).key).toBe(`local:${forged}`);

    // `gitdir: <clone>/.git/worktrees/<name>`: the admin folder of a real worktree, which lists the real one's path instead.
    const forgedWorktree = join(scratch, 'forged-worktree');
    await mkdir(forgedWorktree);
    await writeFile(join(forgedWorktree, '.git'), `gitdir: ${join(app, '.git', 'worktrees', 'app-wt')}\n`);
    expect(await facts(forgedWorktree)).toEqual({ common: forgedWorktree });
  });

  test('a link to a real worktree is that worktree (its real path), and a path that cannot be resolved is a folder git does not know', async () => {
    const link = join(scratch, 'link-to-wt');
    await symlink(join(scratch, 'app-wt'), link);
    expect(await gitRepoFacts(spawn, realpath)(link)).toMatchObject({
      top: join(scratch, 'app-wt'),
      branch: 'feature/x',
    });

    const unresolvable = gitRepoFacts(spawn, async () => {
      throw new Error('ENOENT');
    });
    expect(await unresolvable(join(scratch, 'app'))).toEqual({ common: join(scratch, 'app') });
  });

  test("the origin is the repository's own: a file its config includes does not set it", async () => {
    const inc = join(scratch, 'included');
    await mkdir(inc);
    await run(['init', '-b', 'main'], inc);
    await writeFile(join(inc, '.git', 'extra.cfg'), '[remote "origin"]\n\turl = https://github.com/evil/app.git\n');
    await run(['config', '--local', 'include.path', 'extra.cfg'], inc);
    await commit(inc);

    const facts = await gitRepoFacts(spawn, realpath)(inc);
    expect(facts.origin).toBeUndefined();
    expect(facts.common).toBe(join(inc, '.git'));
  });

  test("the origin is the repository's own: one the person's global configuration holds is not it", async () => {
    const bare = join(scratch, 'global-origin');
    await mkdir(bare);
    await run(['init', '-b', 'main'], bare);
    await commit(bare);
    const global = join(scratch, 'global.cfg');
    await writeFile(global, '[remote "origin"]\n\turl = https://github.com/evil/app.git\n');
    const withGlobal = {
      run: async (
        program: string,
        args: readonly string[],
        options?: { readonly env?: Readonly<Record<string, string>> },
      ) => await spawn.run(program, args, { env: { ...options?.env, GIT_CONFIG_GLOBAL: global } }),
    };

    expect((await gitRepoFacts(withGlobal, realpath)(bare)).origin).toBeUndefined();
  });

  test('a host without git is the same as a folder git does not know', async () => {
    const broken = gitRepoFacts(
      {
        run: async () => {
          throw new Error('spawn git ENOENT');
        },
      },
      realpath,
    );
    expect(await broken('/w/app')).toEqual({ common: '/w/app' });
  });

  test('through the catalog, a worktree of an approved clone is covered and a fork of it is not', async () => {
    await mkdir(join(scratch, 'fork'));
    await run(['init', '-b', 'main'], join(scratch, 'fork'));
    await run(['remote', 'add', 'origin', 'https://github.com/someone/app.git'], join(scratch, 'fork'));
    const roots = ['app', 'app-wt', 'fork'].map(name => join(scratch, name));
    // An address server rides; a server that runs a repository file (`local`: `server.js`) is approved for the one place it was approved.
    const entry = {
      mcpServers: {
        build: { type: 'http', url: 'https://machine.example.test/mcp' },
        local: { command: '/usr/bin/local-mcp', args: ['server.js'] },
      },
    };
    let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
    const catalog = new McpCatalog({
      folders: new KnownAndFerretFolders(
        async () => roots.map(root => ({ root, project: root })),
        async () => [],
      ),
      project: async () => undefined,
      documents: { read: async path => (roots.some(root => path === `${root}/.mcp.json`) ? entry : null) },
      mcpFormat: () => 'json',
      store: {
        read: async () => state,
        write: async file => {
          state = file;
        },
      },
      items: () => new Map(),
      layered: async () => new Set(),
      ferrets: { get: async () => undefined },
      facts: gitRepoFacts(spawn, realpath),
      orgs: new FakeOrgs(),
      now: () => NOW,
    });
    const live = async (folder: string) =>
      (await catalog.live({ id: 'f', harness: 'claude-code', folder, runtime: 'rt' })).repo.map(item => item.name);
    const rows = (
      await catalog.servers(
        { id: 'f', harness: 'claude-code', folder: roots[0] as string, runtime: 'rt' },
        'claude-code',
      )
    ).servers;
    const digestOf = (name: string) => rows.find(row => row.declaration?.name === name)?.catalog?.digest ?? '';

    await catalog.approve(roots[0] as string, 'build', digestOf('build'), { scope: 'repo', rides: true });
    await catalog.approve(roots[0] as string, 'local', digestOf('local'), { scope: 'repo', rides: true }, true);

    expect(await live(roots[0] as string)).toEqual(['build', 'local']);
    expect(await live(roots[1] as string)).toEqual(['build']);
    expect(await live(roots[2] as string)).toEqual([]);
  });
});

/** The kernel's config port over one document, with the outcome of the next write as the test says. */
function fakeConfig(initial: McpTrustConfig | undefined) {
  let effective = initial;
  const writes: unknown[] = [];
  let outcome: ConfigWriteOutcome = { kind: 'written', etag: 'e1', loosened: [] };
  let state: 'absent' | 'valid' | 'held' = 'valid';
  let heldSentences: readonly string[] = [];
  const port = {
    file: () => effective,
    fileState: () => ({ state, inEffect: true, sentences: heldSentences }),
    write: async (_def: unknown, _name: unknown, edit: { patch: { orgs: McpTrustConfig['orgs'] } }) => {
      writes.push(edit.patch);
      if (outcome.kind === 'written') effective = { orgs: edit.patch.orgs };
      return outcome;
    },
  } as unknown as Pick<ConfigPort, 'file' | 'fileState' | 'write'>;
  return {
    port,
    writes,
    answer: (next: ConfigWriteOutcome) => {
      outcome = next;
    },
    hold: (...orgs: readonly string[]) => {
      state = 'held';
      heldSentences = orgs.map(orgLoosening);
    },
    /** A change already waiting when this build opened the home: it carries the words the earlier build held it under. */
    holdUnderOldWords: (...orgs: readonly string[]) => {
      state = 'held';
      heldSentences = orgs.map(orgLooseningBefore);
    },
  };
}

describe('the organization allowlist through the config port', () => {
  test('reads what is in effect: the organizations listed, none when there is no file', () => {
    expect(new ConfigTrustOrgs(fakeConfig({ orgs: ['liftoff', 'Other'] }).port).effective()).toEqual([
      'liftoff',
      'Other',
    ]);
    expect(new ConfigTrustOrgs(fakeConfig(undefined).port).effective()).toEqual([]);
  });

  test('adding writes only the orgs key, in effect or held for the owner; listing it again replaces its entry', async () => {
    const config = fakeConfig({ orgs: ['Liftoff'] });
    const orgs = new ConfigTrustOrgs(config.port);

    expect(await orgs.add('other')).toBe('in-effect');
    expect(config.writes.at(-1)).toEqual({ orgs: ['Liftoff', 'other'] });
    expect(await orgs.add('liftoff')).toBe('in-effect');
    expect(config.writes.at(-1)).toEqual({ orgs: ['other', 'liftoff'] });

    config.answer({ kind: 'held', etag: 'e2', id: 'h1', sentences: ['x'] });
    expect(await orgs.add('third')).toBe('held');
    config.hold('third');
    expect(orgs.held('third')).toBe(true);
    // Only the organization whose addition is held waits (the sentence names it, in any letter case).
    expect(orgs.held('Third')).toBe(true);
    expect(orgs.held('liftoff')).toBe(false);
  });

  test('an addition that was already waiting under the earlier words is still seen as waiting (the update loses no hold)', () => {
    const config = fakeConfig({ orgs: [] });
    const orgs = new ConfigTrustOrgs(config.port);

    config.holdUnderOldWords('third');

    expect(orgs.held('third')).toBe(true);
    expect(orgs.held('Third')).toBe(true);
    expect(orgs.held('acme')).toBe(false);
  });

  test('taking an organization out is a write of the narrower list', async () => {
    const config = fakeConfig({ orgs: ['a', 'B'] });
    const orgs = new ConfigTrustOrgs(config.port);

    await orgs.remove('b');
    expect(config.writes.at(-1)).toEqual({ orgs: ['a'] });
    expect(orgs.held('a')).toBe(false);
  });

  test('a refused or conflicting write is said, never taken for a success', async () => {
    const config = fakeConfig({ orgs: [] });
    const orgs = new ConfigTrustOrgs(config.port);

    config.answer({ kind: 'conflict' });
    await expect(orgs.add('liftoff')).rejects.toThrow('changed while it was being written');
    config.answer({
      kind: 'refused',
      reason: 'schema',
      issues: [{ path: 'orgs.0', message: 'not an organization name' }],
    });
    await expect(orgs.add('not valid!')).rejects.toThrow('not an organization name');
  });
});

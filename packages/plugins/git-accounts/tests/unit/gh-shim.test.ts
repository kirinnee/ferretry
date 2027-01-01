import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { GH_DOCTOR_ENV } from '../../cli/gh.ts';
import { GH_INSTRUCTION, ghShimLaunchParts } from '../../daemon/features/gh-shim/parts.ts';
import { ghShimFolders, installGhShim, shimScript } from '../../daemon/features/gh-shim/shim.ts';
import { testClient, tmpRunFolder } from './run-folder.ts';
import { bootGhShimDaemon as boot } from '../support/gh-shim-daemon-rig.ts';
import { ghCli as cli, ghInvocation as typed } from '../support/gh-cli-rig.ts';

// The cases that need a real process (the written shim run through `/bin/sh`, a work tree real git made, a FIFO on the real disk)
// are tests/integration/daemon/gh-shim-real.test.ts and tests/integration/cli/gh-head-real.test.ts.

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});
const runFolder = () => {
  const folder = tmpRunFolder();
  cleanup.push(() => folder.destroy());
  return folder;
};

describe('the gh shim file', () => {
  test('checks the pinned client, then runs a sh script that hands every argument to `fy gh --` untouched', () => {
    expect(shimScript(testClient('fy'))).toContain('\nexec fy gh -- "$@"\n');
    // A client name with an odd character is one shell word, never a command.
    expect(shimScript(testClient("f y';x"))).toContain(`\nexec 'f y'\\'';x' gh -- "$@"\n`);
  });

  test('is written 0755 in a private `shims` folder, beside an EMPTY 0500 pane config; no file of any kind is in it', async () => {
    const folder = runFolder();
    const folders = await installGhShim(folder, testClient('fy'));
    expect(folders).toEqual(ghShimFolders(folder));
    expect(folders?.shims).toBe(`${folder.path}/shims`);
    expect(statSync(`${folder.path}/shims/gh`).mode & 0o777).toBe(0o755);
    expect(statSync(`${folder.path}/shims/git-ssh`).mode & 0o777).toBe(0o755);
    expect(readFileSync(`${folder.path}/shims/git-ssh`, 'utf8')).toContain('exec fy git-ssh -- "$@"');
    expect(statSync(`${folder.path}/shims`).mode & 0o077).toBe(0);
    expect(readdirSync(`${folder.path}/pane-gh-config`)).toEqual([]);
    expect(statSync(`${folder.path}/pane-gh-config`).mode & 0o777).toBe(0o500);
  });

  test('anything found in the pane config at install is removed, and the folder is narrowed again', async () => {
    const folder = runFolder();
    await installGhShim(folder, testClient('fy'));
    chmodSync(`${folder.path}/pane-gh-config`, 0o700);
    writeFileSync(`${folder.path}/pane-gh-config/hosts.yml`, 'oauth_token: x\n');
    mkdirSync(`${folder.path}/pane-gh-config/extensions`);
    writeFileSync(`${folder.path}/pane-gh-config/extensions/README`, 'x');
    await installGhShim(folder, testClient('fy'));
    expect(readdirSync(`${folder.path}/pane-gh-config`)).toEqual([]);
    expect(statSync(`${folder.path}/pane-gh-config`).mode & 0o777).toBe(0o500);
  });

  test('is rewritten on the next boot, so an edited or stale shim never survives', async () => {
    const folder = runFolder();
    await installGhShim(folder, testClient('fy'));
    writeFileSync(`${folder.path}/shims/gh`, '#!/bin/sh\necho hacked\n', { mode: 0o755 });
    await installGhShim(folder, testClient('fy'));
    expect(readFileSync(`${folder.path}/shims/gh`, 'utf8')).toBe(shimScript(testClient('fy')));
  });

  test('a run folder that is not private is given nothing and nothing is written', async () => {
    const folder = runFolder();
    chmodSync(folder.path, 0o755);
    expect(await installGhShim(folder, testClient('fy'))).toBeUndefined();
    expect(readdirSync(folder.path)).toEqual([]);
  });
});

describe('every ferret’s launch gets the shim, and never a token', () => {
  const folders = { shims: '/fy/downloads/shims', paneConfig: '/fy/downloads/pane-gh-config' };
  const spec = { folder: '/anywhere' } as never;

  test('a folder first on PATH, an empty GH_CONFIG_DIR, one instruction: for any folder, linked project or not', async () => {
    const parts = await ghShimLaunchParts(
      async () => folders,
      async () => true,
      async () => folders.paneConfig,
    ).parts(spec);
    expect(parts).toEqual([
      {
        kind: 'pane-env',
        plugin: 'git-accounts',
        env: { GH_CONFIG_DIR: '/fy/downloads/pane-gh-config' },
        pathPrepend: ['/fy/downloads/shims'],
      },
      { kind: 'instruction', id: 'git-accounts-gh', text: GH_INSTRUCTION },
    ] satisfies LaunchPart[]);
  });

  test('gh could not be fetched: a ferret in a linked folder is told so at the start, one elsewhere is not', async () => {
    const start = async (linked: boolean) =>
      await ghShimLaunchParts(
        async () => folders,
        async () => linked,
        async () => folders.paneConfig,
        async () => 'gh is missing on this computer.',
      ).parts(spec);
    expect((await start(true)).at(-1)).toEqual({
      kind: 'instruction',
      id: 'git-accounts-gh-missing',
      text: 'gh is missing on this computer.',
    });
    expect(await start(false)).toHaveLength(2);
  });

  test('no GitHub token name and no PATH/HOME in the env it contributes; the sentence says what is refused', async () => {
    const parts = await ghShimLaunchParts(
      async () => folders,
      async () => true,
      async () => folders.paneConfig,
    ).parts(spec);
    const env = parts.flatMap(part => (part.kind === 'pane-env' ? Object.keys(part.env) : []));
    expect(env).toEqual(['GH_CONFIG_DIR']);
    expect(JSON.stringify(parts)).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|ghp_|gho_/u);
    for (const word of ['auth', 'config', 'extensions', 'aliases', 'codespaces', 'git'])
      expect(GH_INSTRUCTION).toContain(word);
  });

  test('a missing shim refuses launch even when an older shim remains on inherited PATH', async () => {
    await expect(
      ghShimLaunchParts(
        async () => undefined,
        async () => true,
        async () => folders.paneConfig,
      ).parts(spec),
    ).rejects.toThrow('GitHub client unavailable');
  });
});

describe('fy gh -- <args>', () => {
  test('sends the argv after `--` and the folder, prints the streams and exits with gh’s code', async () => {
    const run = cli({ exitCode: 3, stdout: '#12 fix\n', stderr: 'warn\n' });
    const code = await run.verbs.gh(typed(['--', 'pr', 'list', '--json', 'number', '--help', '--']));
    expect(code).toBe(3);
    expect(run.calls).toEqual([
      {
        route: 'POST /v1/git-accounts/gh/run',
        body: { argv: ['pr', 'list', '--json', 'number', '--help', '--'], cwd: '/work/app' },
        // The daemon lets a followed `pr checks --watch` run 5 minutes: the CLI waits for that, plus a margin.
        timeoutMs: 330_000,
      },
    ]);
    expect(run.out).toEqual(['#12 fix\n']);
    expect(run.err).toEqual(['warn\n']);
  });

  test('a body from a file outside the ferret’s own folders is neither read nor sent', async () => {
    const run = cli({ exitCode: 0, stdout: '', stderr: '' }, { read: { HOME: '/home/me' } });
    const code = await run.verbs.gh(typed(['--', 'pr', 'comment', '1', '--body-file', '/home/me/.ssh/id_ed25519']));
    expect(code).toBe(2);
    expect(run.read()).toBe(false);
    expect(run.calls).toEqual([]);
    expect(run.err.join('')).toContain('no file of this repository');
  });

  test('one of its own is sent as the text it holds', async () => {
    const sent = async (home: string, name = 'notes.md') => {
      const run = cli(
        { exitCode: 0, stdout: '', stderr: '' },
        { exists: ['/work/app/.git'], texts: { '/work/app/notes.md': 'Apples\n' }, read: { HOME: home } },
      );
      return [
        await run.verbs.gh(typed(['--', 'pr', 'comment', '1', '--body-file', name])),
        run.calls[0]?.body,
        run.err.join(''),
      ];
    };
    expect(await sent('/home/ferret')).toMatchObject([0, { argv: ['pr', 'comment', '1', '--body=Apples\n'] }, '']);
    // The shell's own HOME is what is asked: a checkout that is the home folder is none.
    expect(await sent('/work/app')).toMatchObject([
      2,
      undefined,
      expect.stringContaining('no file of this repository'),
    ]);
    // Not known: no file at all is sent, and the ferret is told why.
    expect(await sent('')).toMatchObject([2, undefined, expect.stringContaining('HOME is not set here')]);
  });

  test('a refusal is a sentence on stderr and exit 1; a run ended by a signal exits 124', async () => {
    const refused = cli({ refused: 'Ferretry’s gh never shows its token' });
    expect(await refused.verbs.gh(typed(['--', 'auth', 'token']))).toBe(1);
    expect(refused.err).toEqual(['Ferretry’s gh never shows its token\n']);
    const timeout = cli({ exitCode: null, stdout: '', stderr: '' });
    expect(await timeout.verbs.gh(typed(['--', 'run', 'watch', '9']))).toBe(124);
  });

  test('--account is forwarded for the daemon to judge (it refuses a ferret that names one), and is never gh’s argv', async () => {
    const spaced = cli({ exitCode: 0, stdout: '', stderr: '' });
    await spaced.verbs.gh(typed(['--account', 'other', '--', 'pr', 'list']));
    expect(spaced.calls[0]?.body).toEqual({ argv: ['pr', 'list'], cwd: '/work/app', account: 'other' });
    const joined = cli({ exitCode: 0, stdout: '', stderr: '' });
    await joined.verbs.gh(typed(['--account=other', 'pr', 'list']));
    expect(joined.calls[0]?.body).toEqual({ argv: ['pr', 'list'], cwd: '/work/app', account: 'other' });
    const bare = cli({ exitCode: 0, stdout: '', stderr: '' });
    await bare.verbs.gh(typed(['--account', 'other', 'pr', 'list']));
    expect(bare.calls[0]?.body).toEqual({ argv: ['pr', 'list'], cwd: '/work/app', account: 'other' });
  });

  test('past the first `--` every word is gh’s, even one that looks like fy’s own option; words before it that are not --account go nowhere', async () => {
    const run = cli({ exitCode: 0, stdout: '', stderr: '' });
    await run.verbs.gh(typed(['stray', '--', 'pr', 'list', '--account', 'x', '--', '--account=y']));
    expect(run.calls[0]?.body).toEqual({
      argv: ['pr', 'list', '--account', 'x', '--', '--account=y'],
      cwd: '/work/app',
    });
  });

  test('an empty --account, or one with no value, names no account; a handler given no raw words reads the parsed ones', async () => {
    const empty = cli({ exitCode: 0, stdout: '', stderr: '' });
    await empty.verbs.gh(typed(['--account', '', '--', 'pr', 'list']));
    await empty.verbs.gh(typed(['--account=', '--', 'pr', 'list']));
    await empty.verbs.gh(typed(['--account', '--', 'pr', 'list']));
    for (const call of empty.calls) expect(call.body).toEqual({ argv: ['pr', 'list'], cwd: '/work/app' });
    const parsed = cli({ exitCode: 0, stdout: '', stderr: '' });
    await parsed.verbs.gh({ args: ['pr', 'list'], options: { account: 'other' } });
    await parsed.verbs.gh({ args: ['pr', 'list'], options: { account: true } });
    expect(parsed.calls.map(call => call.body)).toEqual([
      { argv: ['pr', 'list'], cwd: '/work/app', account: 'other' },
      { argv: ['pr', 'list'], cwd: '/work/app' },
    ]);
  });

  test('nothing to run, or no folder to judge by, asks nothing of the daemon', async () => {
    const none = cli({});
    expect(await none.verbs.gh(typed(['--']))).toBe(2);
    const lost = cli({}, { env: {} });
    expect(await lost.verbs.gh(typed(['--', 'pr', 'list']))).toBe(1);
    expect(none.calls).toEqual([]);
    expect(lost.calls).toEqual([]);
  });

  test('an answer that is neither a result nor a refusal is an error, never printed', async () => {
    const run = cli({ stdout: 'x', token: 'ghp_FAKEFAKEFAKEFAKEFAKE' });
    await expect(run.verbs.gh(typed(['--', 'pr', 'list']))).rejects.toThrow();
    expect(run.out).toEqual([]);
  });
});

describe('gh pr create names the ferret’s branch (the daemon runs in an empty folder and cannot see it)', () => {
  const HEAD = '/work/app/.git/HEAD';
  const create = ['--', 'pr', 'create', '--title', 't', '--body', 'b'];
  const bodyOf = (run: ReturnType<typeof cli>) => (run.calls[0] as { body: { argv: string[] } }).body.argv;

  test('adds --head from .git/HEAD, read as text, when the argv names none', async () => {
    const run = cli(
      { exitCode: 0, stdout: '', stderr: '' },
      { exists: [HEAD], texts: { [HEAD]: 'ref: refs/heads/feat/shim\n' } },
    );
    await run.verbs.gh(typed(create));
    expect(bodyOf(run)).toEqual(['pr', 'create', '--title', 't', '--body', 'b', '--head', 'feat/shim']);
  });

  test('finds the repository above the folder', async () => {
    const run = cli(
      { exitCode: 0, stdout: '', stderr: '' },
      {
        env: { PWD: '/work/app/src/main/java/com/acme/shop/apples/sorted/by/size' },
        exists: [HEAD],
        texts: { [HEAD]: 'ref: refs/heads/main' },
      },
    );
    await run.verbs.gh(typed(create));
    expect(bodyOf(run).slice(-2)).toEqual(['--head', 'main']);
  });

  test.each([[['--head', 'x']], [['--head=x']], [['-H', 'x']]])(
    'an argv that already names a head (%j) is left alone',
    async (head: string[]) => {
      const run = cli(
        { exitCode: 0, stdout: '', stderr: '' },
        { exists: [HEAD], texts: { [HEAD]: 'ref: refs/heads/main' } },
      );
      await run.verbs.gh(typed([...create, ...head]));
      expect(bodyOf(run)).toEqual(['pr', 'create', '--title', 't', '--body', 'b', ...head]);
    },
  );

  test.each([
    '0123456789abcdef0123456789abcdef01234567',
    'ref: refs/heads/-x',
    'ref: refs/heads/a b',
    'ref: refs/heads/a;rm',
  ])('a detached HEAD or an odd branch name (%j) adds nothing: the daemon asks for --head', async content => {
    const run = cli({ refused: 'pass --head' }, { exists: [HEAD], texts: { [HEAD]: content } });
    await run.verbs.gh(typed(create));
    expect(bodyOf(run)).toEqual(['pr', 'create', '--title', 't', '--body', 'b']);
  });

  test('a worktree .git file that points at nothing readable, or is no pointer at all, adds nothing and does not climb to the parent', async () => {
    const parentHead = '/work/.git/HEAD';
    const gone = cli(
      { exitCode: 0, stdout: '', stderr: '' },
      {
        exists: [parentHead],
        texts: { [parentHead]: 'ref: refs/heads/main', '/work/app/.git': 'gitdir: /main/.git/worktrees/app\n' },
      },
    );
    await gone.verbs.gh(typed(create));
    expect(bodyOf(gone)).toEqual(['pr', 'create', '--title', 't', '--body', 'b']);
    // A relative pointer is read from the folder it is in; a detached HEAD there still adds nothing.
    const relative = cli(
      { exitCode: 0, stdout: '', stderr: '' },
      {
        texts: {
          '/work/app/.git': 'gitdir: ../main/.git/worktrees/app/\n',
          '/work/app/../main/.git/worktrees/app/HEAD': '0123456789abcdef0123456789abcdef01234567',
        },
      },
    );
    await relative.verbs.gh(typed(create));
    expect(bodyOf(relative)).toEqual(['pr', 'create', '--title', 't', '--body', 'b']);
    const named = cli(
      { exitCode: 0, stdout: '', stderr: '' },
      {
        texts: {
          '/work/app/.git': 'gitdir: ../main/.git/worktrees/app\n',
          '/work/app/../main/.git/worktrees/app/HEAD': 'ref: refs/heads/feat/rel\n',
        },
      },
    );
    await named.verbs.gh(typed(create));
    expect(bodyOf(named).slice(-2)).toEqual(['--head', 'feat/rel']);
  });

  test('no repository, or any other command, reads nothing', async () => {
    const none = cli({ exitCode: 0, stdout: '', stderr: '' });
    await none.verbs.gh(typed(create));
    expect(bodyOf(none)).toEqual(['pr', 'create', '--title', 't', '--body', 'b']);
    const list = cli(
      { exitCode: 0, stdout: '', stderr: '' },
      { exists: [HEAD], texts: { [HEAD]: 'ref: refs/heads/main' } },
    );
    await list.verbs.gh(typed(['--', 'pr', 'list']));
    expect(bodyOf(list)).toEqual(['pr', 'list']);
  });
});

describe('fy gh-doctor (inside a pane)', () => {
  const CONFIG = '/fy/state/git-accounts/downloads/pane-gh-config';
  const SHIM = '/fy/state/git-accounts/downloads/shims/gh';
  const healthy = { PATH: '/fy/state/git-accounts/downloads/shims:/usr/bin', GH_CONFIG_DIR: CONFIG };

  test('reads only the names the manifest declares', () => {
    expect([...GH_DOCTOR_ENV]).toEqual(['PATH', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN']);
  });

  test('the shim is first on PATH and no token is set: OK', async () => {
    const run = cli({}, { read: healthy, exists: [SHIM, '/usr/bin/gh'] });
    expect(await run.verbs['gh-doctor'](typed([]))).toBe(0);
    expect(run.out.join('')).toContain('OK');
    expect(run.err).toEqual([]);
  });

  test('a host gh ahead of the shim (a shell rc moved PATH) is a warning that names where it is', async () => {
    const run = cli({}, { read: { ...healthy, PATH: `/opt/bin:${healthy.PATH}` }, exists: ['/opt/bin/gh', SHIM] });
    expect(await run.verbs['gh-doctor'](typed([]))).toBe(1);
    expect(run.err.join('')).toContain('/opt/bin/gh');
    expect(run.err.join('')).toContain(SHIM);
  });

  test('a GitHub token in the pane is a warning that names the variable and never prints a value', async () => {
    const run = cli({}, { read: { ...healthy, GITHUB_TOKEN: 'ghp_FAKEFAKEFAKEFAKEFAKE' }, exists: [SHIM] });
    expect(await run.verbs['gh-doctor'](typed([]))).toBe(1);
    expect(run.err.join('')).toContain('GITHUB_TOKEN');
    expect(run.err.join('') + run.out.join('')).not.toContain('ghp_');
  });

  test('no gh at all on PATH, with Ferretry’s config in place, says the shim cannot be used', async () => {
    const run = cli({}, { read: { PATH: '/nowhere', GH_CONFIG_DIR: CONFIG }, exists: [] });
    expect(await run.verbs['gh-doctor'](typed([]))).toBe(1);
    expect(run.err.join('')).toContain('No `gh` is first on PATH');
  });

  test('a pane started without the shim says so', async () => {
    const run = cli({}, { read: { PATH: '/usr/bin' }, exists: ['/usr/bin/gh'] });
    expect(await run.verbs['gh-doctor'](typed([]))).toBe(1);
    expect(run.err.join('')).toContain('not started with Ferretry');
  });
});

describe('the daemon half', () => {
  test('writes the shim at boot, and every launch (no project at all) is handed it', async () => {
    const folder = runFolder();
    const { held } = await boot(folder);
    const gh = held.items.find(entry => entry.id === 'git-accounts-gh');
    const parts = await gh?.item.parts({ folder: '/anywhere' });
    expect(readFileSync(`${folder.path}/shims/gh`, 'utf8')).toBe(shimScript(testClient('/preview/bin/fy')));
    expect(parts).toEqual([
      {
        kind: 'pane-env',
        plugin: 'git-accounts',
        env: { GH_CONFIG_DIR: `${folder.path}/pane-gh-config` },
        pathPrepend: [`${folder.path}/shims`],
      },
      { kind: 'instruction', id: 'git-accounts-gh', text: GH_INSTRUCTION },
    ]);
  });

  test('the account source stays first (B4) and the shim is a second, separate source', async () => {
    const { held } = await boot(runFolder());
    expect(held.items.map(entry => entry.id)).toEqual(['git-accounts', 'git-accounts-gh']);
  });

  test('E75: the next launch repairs a modified or removed shim without restarting the daemon', async () => {
    const folder = runFolder();
    const { host, held } = await boot(folder);
    try {
      const gh = held.items.find(entry => entry.id === 'git-accounts-gh');
      await gh?.item.parts({ folder: '/anywhere' });
      writeFileSync(`${folder.path}/shims/gh`, '#!/bin/sh\necho edited\n');
      await gh?.item.parts({ folder: '/anywhere' });
      expect(readFileSync(`${folder.path}/shims/gh`, 'utf8')).toBe(shimScript(testClient('/preview/bin/fy')));
      rmSync(`${folder.path}/shims/gh`);
      await gh?.item.parts({ folder: '/anywhere' });
      expect(readFileSync(`${folder.path}/shims/gh`, 'utf8')).toBe(shimScript(testClient('/preview/bin/fy')));
    } finally {
      await host.stop();
    }
  });

  test('missing client discovery closes GH config and can recover on a later launch', async () => {
    const folder = runFolder();
    const clients: string[] = [];
    const { host, held } = await boot(folder, clients);
    try {
      const gh = held.items.find(entry => entry.id === 'git-accounts-gh');
      await expect(gh!.item.parts({ folder: '/linked' })).rejects.toThrow('GitHub client unavailable');
      expect(existsSync(`${folder.path}/shims/gh`)).toBe(false);
      clients.push('/preview/bin/fy');
      expect((await gh?.item.parts({ folder: '/anywhere' }))?.[0]).toHaveProperty('pathPrepend');
      expect(readFileSync(`${folder.path}/shims/gh`, 'utf8')).toBe(shimScript(testClient('/preview/bin/fy')));
    } finally {
      await host.stop();
    }
  });

  test('a client discovered inside a state home is refused rather than pinned into a pane', async () => {
    const folder = runFolder();
    const { host, held } = await boot(folder, ['/synthetic-state/bin/fy']);
    try {
      await expect(
        held.items.find(entry => entry.id === 'git-accounts-gh')!.item.parts({ folder: '/linked' }),
      ).rejects.toThrow('GitHub client unavailable');
      expect(existsSync(`${folder.path}/shims/gh`)).toBe(false);
    } finally {
      await host.stop();
    }
  });

  test('overlapping launches share one repair and all receive a ready shim', async () => {
    const folder = runFolder();
    const publish = folder.publish;
    let barrier: Promise<void> | undefined;
    let writes = 0;
    const { host, held } = await boot({
      ...folder,
      publish: async (...args) => {
        writes += 1;
        await barrier;
        await publish(...args);
      },
    });
    const release = Promise.withResolvers<void>();
    try {
      const gh = held.items.find(entry => entry.id === 'git-accounts-gh');
      await gh?.item.parts({ folder: '/anywhere' });
      writes = 0;
      barrier = release.promise;
      const launches = Array.from({ length: 4 }, () => gh?.item.parts({ folder: '/anywhere' }));
      for (let tick = 0; writes === 0 && tick < 1000; tick += 1) await Bun.sleep(1);
      expect(writes).toBe(1);
      release.resolve();
      for (const parts of await Promise.all(launches)) expect(parts?.[0]).toHaveProperty('pathPrepend');
      expect(writes).toBe(3); // one shared repair publishes gh, git-ssh and the program that refuses to sign
    } finally {
      release.resolve();
      await host.stop();
    }
  });

  test('a run folder that is not private starts the daemon and gives launches the closed config, never the host’s', async () => {
    const folder = runFolder();
    chmodSync(folder.path, 0o755);
    const { held } = await boot(folder);
    await expect(held.items[1]!.item.parts({ folder: '/linked' })).rejects.toThrow('GitHub client unavailable');
  });
});

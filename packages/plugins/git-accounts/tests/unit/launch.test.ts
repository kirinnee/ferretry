import { fakeCheckouts } from './fake-checkouts.ts';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { decideFolder, type ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import { forgeFor } from '../../daemon/forges/index.ts';
import { type CommonDirectory, accountForFolder as resolveAccount } from '../../daemon/lib/account-for-folder.ts';
import {
  type AccountKit,
  gitEnvironment,
  noIdentityEnvironment,
  sshCommand,
} from '../../daemon/features/launch/environment.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';
import type { GpgKit } from '../../daemon/features/gpg-keys/signer.ts';

const account = (id: number, login: string, extra: Partial<GitAccount> = {}): GitAccount => ({
  id: `github-${String(id)}` as GitAccount['id'],
  provider: 'github',
  host: 'github.com',
  hostUserId: String(id),
  login,
  scopes: [],
  keys: {},
  createdAt: '2026-11-19T00:00:00.000Z',
  ...extra,
});
const project = (path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: `00000000-0000-4000-8000-${String(path.length).padStart(12, '0')}`,
    name: path,
    path,
    source: 'existing-folder',
    createdAt: '2026-11-19T00:00:00.000Z',
    ...extra,
  }) as ProjectInfo;

const KIT: AccountKit = {
  socket: '/run/fy/github-1.sock',
  publicKeyFile: '/run/fy/github-1.pub',
  knownHosts: '/run/fy/known_hosts',
  auth: true,
  signing: true,
};
const everyone = () => true;
const trees = { '/work-worktrees/app-3f2b8c1e/feature-x': '/work/app' };
const accountForFolder = (folder: string, projects: readonly ProjectInfo[], exists: (id: string) => boolean) =>
  resolveAccount(folder, projects, exists, fakeCheckouts(projects, trees));

describe('which account a folder pushes as (one resolver)', () => {
  const a = account(1, 'alice');
  test('the folder is inside a project: the project’s FIRST linked account', async () => {
    const projects = [project('/work/app', { accounts: [a.id, 'github-2'] })];
    expect((await accountForFolder('/work/app', projects, everyone))?.account).toBe(a.id);
    expect((await accountForFolder('/work/app/packages/x', projects, everyone))?.account).toBe(a.id);
    expect((await accountForFolder('/work/app/', projects, everyone))?.account).toBe(a.id);
  });
  test('outside every project, or a sibling that only shares a prefix: nothing', async () => {
    const projects = [project('/work/app', { accounts: [a.id] })];
    expect(await accountForFolder('/work/app-two', projects, everyone)).toBeUndefined();
    expect(await accountForFolder('/work', projects, everyone)).toBeUndefined();
    expect(await accountForFolder('/elsewhere', projects, everyone)).toBeUndefined();
  });
  test('a project with no linked account gives nothing', async () => {
    expect(await accountForFolder('/work/app', [project('/work/app')], everyone)).toBeUndefined();
  });
  test('the repository the folder is in names its own account over the project’s', async () => {
    const projects = [
      project('/work/app', {
        accounts: ['github-1'],
        repos: [{ path: 'api', account: 'github-2' }, { path: 'web' }, { path: 'api/vendor/lib', account: 'github-3' }],
      }),
    ];
    expect((await accountForFolder('/work/app/api/src', projects, everyone))?.account).toBe('github-2');
    expect((await accountForFolder('/work/app/api/vendor/lib/x', projects, everyone))?.account).toBe('github-3');
    expect((await accountForFolder('/work/app/web', projects, everyone))?.account).toBe('github-1');
    expect((await accountForFolder('/work/app', projects, everyone))?.account).toBe('github-1');
  });
  test('every clone a grouped repository holds gets the repository’s account, not only the first', async () => {
    const projects = [
      project('/work/nitroso', {
        accounts: ['github-1'],
        repos: [
          { path: 'argon', checkouts: 2, checkoutPaths: ['argon', 'argon-2'] },
          { path: 'other', account: 'github-2' },
        ],
      }),
    ];
    expect((await accountForFolder('/work/nitroso/argon', projects, everyone))?.account).toBe('github-1');
    expect((await accountForFolder('/work/nitroso/argon-2', projects, everyone))?.account).toBe('github-1');
    expect((await accountForFolder('/work/nitroso/argon-2/src', projects, everyone))?.account).toBe('github-1');
  });
  test('a folder that is not one of the grouped checkouts still gets nothing', async () => {
    const projects = [
      project('/elsewhere/nitroso', {
        accounts: ['github-1'],
        repos: [{ path: 'argon', checkouts: 2, checkoutPaths: ['argon', 'argon-2'] }],
      }),
    ];
    // Git says a clone nobody registered (inside the project folder or not) has a common directory of its own.
    const own: CommonDirectory = async folder => `${folder.split('/src')[0]}/.git`;
    expect(await resolveAccount('/elsewhere/nitroso/argon-3', projects, everyone, own)).toBeUndefined();
    expect(await resolveAccount('/elsewhere/other-clone', projects, everyone, own)).toBeUndefined();
    expect((await resolveAccount('/elsewhere/nitroso/argon-2', projects, everyone, own))?.account).toBe('github-1');
  });
  test('two projects that both hold a clone of one repository stay ambiguous: refused', async () => {
    const projects = [
      project('/a', { accounts: ['github-1'], repos: [{ path: 'x', checkouts: 2, checkoutPaths: ['x', 'x-2'] }] }),
      project('/b', { accounts: ['github-2'], repos: [{ path: 'y' }] }),
    ];
    const shared: CommonDirectory = async folder =>
      folder.startsWith('/a/x-2') || folder.startsWith('/b/y') ? '/g' : undefined;
    expect(await resolveAccount('/b/y', projects, everyone, shared)).toBeUndefined();
  });
  test('the longest project wins when projects nest', async () => {
    const projects = [project('/work', { accounts: ['github-1'] }), project('/work/inner', { accounts: ['github-2'] })];
    expect((await accountForFolder('/work/inner/x', projects, everyone))?.account).toBe('github-2');
    expect((await accountForFolder('/work/other', projects, everyone))?.account).toBe('github-1');
  });
  test('an account that no longer exists is never swapped for another', async () => {
    const projects = [
      project('/work/app', { accounts: ['github-1', 'github-2'], repos: [{ path: 'api', account: 'github-9' }] }),
    ];
    const exists = (id: string) => id !== 'github-1' && id !== 'github-9';
    expect((await accountForFolder('/work/app', projects, exists))?.available).toBe(false);
    expect((await accountForFolder('/work/app/api', projects, exists))?.available).toBe(false);
  });
});

describe('what the ferret is handed', () => {
  const a = account(4242, 'octo-fake', { name: 'Octo Fake' });
  const config = (env: Readonly<Record<string, string>>) =>
    Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [
      env[`GIT_CONFIG_KEY_${String(i)}`],
      env[`GIT_CONFIG_VALUE_${String(i)}`],
    ]);

  test('the noreply address, the signing settings, the agent socket and the pinned ssh command', () => {
    const env = gitEnvironment(a, KIT);
    expect(env.SSH_AUTH_SOCK).toBe('/run/fy/github-1.sock');
    expect(config(env)).toEqual([
      ['user.name', 'Octo Fake'],
      ['user.email', '4242+octo-fake@users.noreply.github.com'],
      ['gpg.format', 'ssh'],
      ['user.signingkey', '/run/fy/github-1.pub'],
      ['commit.gpgsign', 'true'],
      ['tag.gpgsign', 'true'],
      [
        'core.sshCommand',
        'ssh -F none -o IdentitiesOnly=yes -o IdentityFile=/run/fy/github-1.pub -o IdentityAgent=/run/fy/github-1.sock -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/fy/known_hosts -o GlobalKnownHostsFile=none',
      ],
      ['url.git@github.com:.insteadOf', 'https://github.com/'],
    ]);
    expect(Object.keys(env).sort()).toEqual(
      [
        'GIT_CONFIG_COUNT',
        ...config(env).flatMap((_, i) => [`GIT_CONFIG_KEY_${String(i)}`, `GIT_CONFIG_VALUE_${String(i)}`]),
        'SSH_AUTH_SOCK',
      ].sort(),
    );
  });

  test('a key registered only for signing sets no push rewrite; one only for pushing signs nothing', () => {
    const signingOnly = config(gitEnvironment(a, { ...KIT, auth: false })).map(([key]) => key);
    expect(signingOnly).not.toContain('core.sshCommand');
    expect(signingOnly).not.toContain('url.git@github.com:.insteadOf');
    expect(signingOnly).toContain('commit.gpgsign');
    const authOnly = config(gitEnvironment(a, { ...KIT, signing: false })).map(([key]) => key);
    expect(authOnly).not.toContain('commit.gpgsign');
    expect(authOnly).not.toContain('user.signingkey');
    expect(authOnly).toContain('core.sshCommand');
  });

  test('a name with control characters, or none, is made plain; the login stands in', () => {
    expect(config(gitEnvironment(account(1, 'zed', { name: 'Zed\nEvil=1' }), KIT))[0]).toEqual([
      'user.name',
      'Zed Evil=1',
    ]);
    expect(config(gitEnvironment(account(1, 'zed'), KIT))[0]).toEqual(['user.name', 'zed']);
    expect(forgeFor('github').noreplyEmail(account(7, 'x'))).toBe('7+x@users.noreply.github.com');
  });

  test('a path with a space or a quote is one shell word', () => {
    const odd = sshCommand({ ...KIT, socket: "/Users/o n'e/a.sock" });
    expect(odd).toContain("-o IdentityAgent='/Users/o n'\\''e/a.sock'");
    expect(odd.startsWith('ssh -F none -o IdentitiesOnly=yes ')).toBe(true);
  });

  test('nothing in it is key material or a token', () => {
    const text = JSON.stringify(gitEnvironment(a, KIT));
    expect(text).not.toMatch(/PRIVATE|BEGIN|gho_|GH_TOKEN|GITHUB_TOKEN/u);
    expect(
      Object.keys(gitEnvironment(a, KIT)).every(name => /^(SSH_AUTH_SOCK|GIT_CONFIG_[A-Z_0-9]+)$/u.test(name)),
    ).toBe(true);
  });
});

describe('the launch source', () => {
  const a = account(1, 'alice');
  const b = account(2, 'bob');
  const spec = (folder: string) => ({ folder }) as unknown as Omit<LaunchSpec, 'parts' | 'credential'>;
  function source(projects: readonly ProjectInfo[], kits: Record<string, AccountKit> = {}) {
    const asked: string[] = [];
    return {
      asked,
      source: accountLaunchParts({
        commonDirectory: fakeCheckouts(projects, trees),
        projects: async () => projects,
        accounts: async () => [a, b],
        // `launchKit(account, project)`: the one function a launch and the push check both call.
        kit: async (id, projectId) => {
          asked.push(`${id}@${projectId}`);
          return kits[id] ?? (id === 'github-1' ? KIT : { ...KIT, socket: '/run/fy/github-2.sock' });
        },
        // The ferret's only agent socket: signing-only, in front of the project agent's own.
        signingAgent: async (_id, _projectId, real) => real.replace('.sock', '.sig'),
      }),
    };
  }
  const envOf = (parts: readonly LaunchPart[]) => parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []));

  test('a launch inside a linked project gets the PROJECT’S key env, a launch outside gets none', async () => {
    const app = project('/work/app', { accounts: ['github-1'] });
    const world = source([app]);
    const inside = await world.source.parts(spec('/work/app/src'));
    expect(inside).toHaveLength(1);
    expect(inside[0]).toMatchObject({ kind: 'pane-env', plugin: 'git-accounts' });
    expect(envOf(inside)[0]?.SSH_AUTH_SOCK).toBe('/run/fy/github-1.sig');
    expect(JSON.stringify(inside)).not.toContain('github-1.sock');
    expect(await world.source.parts(spec('/elsewhere'))).toEqual([]);
    expect(world.asked).toEqual([`github-1@${app.id}`]);
  });

  test('two accounts on two projects get two sockets', async () => {
    const world = source([
      project('/work/a', { accounts: ['github-1'] }),
      project('/work/b', { accounts: ['github-2'] }),
    ]);
    const one = envOf(await world.source.parts(spec('/work/a')))[0];
    const two = envOf(await world.source.parts(spec('/work/b')))[0];
    expect([one?.SSH_AUTH_SOCK, two?.SSH_AUTH_SOCK]).toEqual(['/run/fy/github-1.sig', '/run/fy/github-2.sig']);
    expect(one?.GIT_CONFIG_VALUE_1).toBe('1+alice@users.noreply.github.com');
    expect(two?.GIT_CONFIG_VALUE_1).toBe('2+bob@users.noreply.github.com');
  });

  test('a work tree OUTSIDE the project folder is handed the project’s key too (it used to get nothing and push with the host’s ssh)', async () => {
    const app = project('/work/app', {
      id: '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc' as ProjectInfo['id'],
      name: 'App',
      accounts: ['github-1'],
    });
    const world = source([app]);
    const tree = await world.source.parts(spec('/work-worktrees/app-3f2b8c1e/feature-x'));
    expect(envOf(tree)[0]?.SSH_AUTH_SOCK).toBe('/run/fy/github-1.sig');
    expect(world.asked).toEqual([`github-1@${app.id}`]);
    // Another project's group, a folder that only looks like one, and a group not under a `-worktrees` folder: nothing.
    expect(await world.source.parts(spec('/work-worktrees/other-99999999/x'))).toEqual([]);
    expect(await world.source.parts(spec('/work/app-3f2b8c1e/x'))).toEqual([]);
  });

  test('a project the registry does not know, or an account that is not connected, gives nothing', async () => {
    expect(await source([]).source.parts(spec('/work/app'))).toEqual([]);
    const parts = await source([project('/work/app', { accounts: ['github-77'] })]).source.parts(spec('/work/app'));
    expect(envOf(parts)[0]?.GIT_SSH_COMMAND).toContain('IdentityAgent=none');
  });
});

describe('a key that cannot be served says so in the pane, and runs with no identity', () => {
  const launch = (who: GitAccount, kit: () => Promise<AccountKit>, gpg?: () => Promise<GpgKit | undefined>) =>
    accountLaunchParts({
      commonDirectory: fakeCheckouts([project('/work/app')]),
      projects: async () => [project('/work/app', { accounts: ['github-1'] })],
      accounts: async () => [who],
      kit,
      ...(gpg === undefined ? {} : { gpg }),
    }).parts({ folder: '/work/app' } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>);
  const paneEnv = (parts: readonly LaunchPart[]): Record<string, string> =>
    parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0] ?? {};
  const config = (parts: readonly LaunchPart[]): Record<string, string> => {
    const env = paneEnv(parts);
    return Object.fromEntries(
      Array.from({ length: Number(env.GIT_CONFIG_COUNT ?? 0) }, (_, i) => [
        env[`GIT_CONFIG_KEY_${String(i)}`] as string,
        env[`GIT_CONFIG_VALUE_${String(i)}`] as string,
      ]),
    );
  };
  const unavailable = async (): Promise<AccountKit> => {
    throw new Error('ssh-agent did not start');
  };

  test('the kit throws: the "key unavailable" sentence, and git is given no identity at all (no agent, no key file, no https)', async () => {
    const parts = await launch(account(1, 'alice'), unavailable);
    const text = parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])).join('\n');
    expect(text).toContain('Git key for this project is unavailable');
    expect(text).toContain('given no identity at all');
    expect(text).not.toContain('did not start');
    const settings = config(parts);
    expect(settings['core.sshCommand']).toContain('IdentityAgent=none');
    expect(settings['core.sshCommand']).toContain('IdentityFile=/dev/null');
    expect(settings['core.sshCommand']).toContain('IdentitiesOnly=yes');
    expect(paneEnv(parts).GIT_SSH_COMMAND).toBe(settings['core.sshCommand'] as string);
    expect(settings['url.git@github.com:.insteadOf']).toBe('https://github.com/');
    expect([settings['commit.gpgsign'], settings['tag.gpgsign']]).toEqual(['false', 'false']);
    // Nothing of any key is handed over, and no socket is named.
    expect(JSON.stringify(parts)).not.toContain('.sock');
    expect(JSON.stringify(parts)).not.toContain('.pub');
  });

  test('a project key that fails does not take the account’s GPG signer with it', async () => {
    const gpg: GpgKit = { home: '/run/fy/gpg-public', fingerprint: 'A'.repeat(40), program: '/run/fy/shim' };
    const parts = await launch(account(1, 'alice'), unavailable, async () => gpg);
    const settings = config(parts);
    expect(settings['gpg.format']).toBe('openpgp');
    expect(settings['user.signingkey']).toBe(gpg.fingerprint);
    expect(settings['core.sshCommand']).toContain('IdentityAgent=none');
    // Signing is the GPG signer's: it is not switched off.
    expect(settings['commit.gpgsign']).toBe('true');
    expect(paneEnv(parts).GIT_CONFIG_PARAMETERS).toBeUndefined();
  });

  test('a GPG signer that fails is the same sentence and signing is switched off', async () => {
    const parts = await launch(
      account(1, 'alice'),
      async () => KIT,
      async () => {
        throw new Error('gpg did not start');
      },
    );
    const settings = config(parts);
    expect(parts.some(part => part.kind === 'instruction')).toBe(true);
    expect([settings['commit.gpgsign'], settings['tag.gpgsign']]).toEqual(['false', 'false']);
    expect(JSON.stringify(parts)).not.toContain('.sock');
  });

  // Git applies GIT_CONFIG_PARAMETERS AFTER GIT_CONFIG_COUNT, and a configured login may set it to keep signing on; core
  // ferrets APPENDS the part's value to the login's (pinned in core-ferrets launch-login-env.test.ts, with real git on the
  // merged env). So the part must end the parameters with signing off, and real git must read it that way.
  const mergedEnv = (part: Record<string, string>, login: string): Record<string, string> => ({
    PATH: process.env.PATH ?? '',
    HOME: '/nonexistent-fy-home',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    ...part,
    GIT_CONFIG_PARAMETERS: `${login} ${part.GIT_CONFIG_PARAMETERS ?? ''}`,
  });
  // EVERY git-config(1) key that makes git sign by default (spelled out here, not read from the code under test), each
  // enabled by a login in turn, after the core merge rule: real git must read it false.
  const SIGNING_ON: readonly (readonly [string, string])[] = [
    ['commit.gpgsign', 'true'],
    ['tag.gpgsign', 'true'],
    ['tag.forceSignAnnotated', 'true'],
    ['push.gpgSign', 'true'],
    ['push.gpgSign', 'if-asked'],
  ];

  test.each(SIGNING_ON)('a login enabling %s=%s: after the merge, real git reads it false', async (key, value) => {
    const part = paneEnv(await launch(account(1, 'alice'), unavailable));
    const out = Bun.spawnSync(['git', 'config', '--get', key], { env: mergedEnv(part, `'${key}'='${value}'`) });
    expect(new TextDecoder().decode(out.stdout).trim()).toBe('false');
  });

  test('a login that turns signing ON through GIT_CONFIG_PARAMETERS keeps its own other settings', async () => {
    const login = `'commit.gpgsign'='true' 'user.signingkey'='/login/key.pub' 'http.proxy'='http://login.example.test'`;
    const part = paneEnv(await launch(account(1, 'alice'), unavailable));
    const git = (name: string): string =>
      new TextDecoder()
        .decode(Bun.spawnSync(['git', 'config', '--get', name], { env: mergedEnv(part, login) }).stdout)
        .trim();
    expect(git('commit.gpgsign')).toBe('false');
    expect(git('http.proxy')).toBe('http://login.example.test');
  });

  test('a login with tag.forceSignAnnotated and an unusable gpg: real `git tag -m` still succeeds (unsigned)', async () => {
    const part = paneEnv(await launch(account(1, 'alice'), unavailable));
    const dir = mkdtempSync(join(tmpdir(), 'fy-sign-'));
    try {
      const login = `'tag.forceSignAnnotated'='true' 'user.signingkey'='/login/key.pub' 'gpg.format'='ssh' 'gpg.ssh.program'='/bin/false'`;
      const env = {
        ...mergedEnv(part, login),
        GIT_DIR: join(dir, '.git'),
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.test',
      };
      const run = (...args: string[]) => Bun.spawnSync(['git', ...args], { cwd: dir, env });
      run('init', '-q');
      const commit = run(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.test',
        'commit',
        '--allow-empty',
        '-q',
        '-m',
        'x',
      );
      expect(commit.exitCode).toBe(0);
      const tag = run('tag', '-m', 'msg', 'v1');
      expect(new TextDecoder().decode(tag.stderr)).toBe('');
      expect(tag.exitCode).toBe(0);
      expect(new TextDecoder().decode(run('cat-file', '-p', 'v1').stdout)).not.toContain('BEGIN SSH SIGNATURE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('git itself reads the no-identity command as: no agent, only /dev/null as an identity file, no default key', async () => {
    const ssh = Bun.which('ssh');
    if (ssh === null) return;
    const command = noIdentityEnvironment(account(1, 'alice')).GIT_SSH_COMMAND as string;
    const run = Bun.spawnSync([ssh, ...command.split(' ').slice(1), '-G', 'github.com'], {
      env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent-fy-home' },
    });
    const effective = new TextDecoder().decode(run.stdout);
    expect(effective).toContain('identityagent none');
    expect(effective).toContain('identitiesonly yes');
    expect(effective).toContain('identityfile /dev/null');
    expect(effective).not.toMatch(/identityfile .*id_(ed25519|rsa|ecdsa)/u);
  });
});

describe('a repository from elsewhere belongs to its project', () => {
  const extra = (path: string) => ({
    path,
    commonDirectory: `${path}/.git`,
    addedAt: '2026-12-14T00:00:00.000Z' as never,
  });
  const projects = [{ ...project('/work/app', { accounts: ['github-1'] }), extraRepos: [extra('/srv/lib')] }];
  const resolve = (folder: string, trees: Record<string, string> = {}, list: readonly ProjectInfo[] = projects) =>
    resolveAccount(folder, list, everyone, fakeCheckouts(list, trees));

  test('an extra repository, a folder in it and a work tree of it anywhere take the project’s key account, and the project is named', async () => {
    const trees = { '/anywhere/lib-feature': '/srv/lib' };
    for (const folder of ['/srv/lib', '/srv/lib/src', '/anywhere/lib-feature', '/anywhere/lib-feature/src']) {
      const found = await resolve(folder, trees);
      expect(found?.account).toBe('github-1');
      expect(found?.project).toBe(projects[0]?.id);
      expect(found?.repo).toBeUndefined();
    }
  });
  test('a folder that is not a verified checkout gets nothing: a sibling with the same prefix, a group-shaped name, a stranger', async () => {
    expect(await resolve('/srv/library')).toBeUndefined();
    expect(await resolve('/srv')).toBeUndefined();
    expect(await resolve('/srv/lib-worktrees/lib-3f2b8c1e/feature')).toBeUndefined();
    expect(await resolve('/anywhere/lib-feature')).toBeUndefined();
  });
  test('a project with no account gives its extra repository nothing', async () => {
    const bare = [{ ...project('/work/app'), extraRepos: [extra('/srv/lib')] }];
    expect(await resolve('/srv/lib/src', {}, bare)).toBeUndefined();
  });
});

describe('one folder resolves to one account with ONE disk read (no spawn per checkout)', () => {
  const counted = (projects: readonly ProjectInfo[], trees: Record<string, string> = {}) => {
    const base = fakeCheckouts(projects, trees);
    const asked: string[] = [];
    const commonDirectory: CommonDirectory = async folder => {
      asked.push(folder);
      return await base(folder);
    };
    return { commonDirectory, asked };
  };
  const nitroso = project('/work/nitroso', {
    accounts: ['github-1'],
    git: { commonDirectory: '/work/nitroso/.git' },
    repos: Array.from({ length: 16 }, (_, index) => ({
      path: `repo-${String(index)}`,
      checkouts: 6,
      checkoutPaths: Array.from({ length: 6 }, (_unused, clone) =>
        clone === 0 ? `repo-${String(index)}` : `repo-${String(index)}-${String(clone)}`,
      ),
    })),
  });

  test('a clone of a project of about 95 checkouts asks Git about the folder only', async () => {
    const world = counted([nitroso]);
    const found = await resolveAccount('/work/nitroso/repo-9-4/src', [nitroso], everyone, world.commonDirectory);
    expect(found?.account).toBe('github-1');
    expect(world.asked).toEqual(['/work/nitroso/repo-9-4/src']);
  });

  test('a folder in no repository, or in one nobody registered, asks once and gets nothing', async () => {
    const world = counted([nitroso]);
    expect(await resolveAccount('/home/me/other', [nitroso], everyone, world.commonDirectory)).toBeUndefined();
    expect(world.asked).toHaveLength(1);
    const foreign: CommonDirectory = async () => '/home/me/other/.git';
    expect(await resolveAccount('/home/me/other', [nitroso], everyone, foreign)).toBeUndefined();
  });

  test('the 2nd clone of a grouped repository that is PINNED to another account gets that pin', async () => {
    const projects = [
      project('/work/nitroso', {
        accounts: ['github-1'],
        repos: [
          { path: 'argon', account: 'github-2', checkouts: 3, checkoutPaths: ['argon', 'argon-2', 'wt/argon-3'] },
          { path: 'zinc' },
        ],
      }),
    ];
    const own = async (folder: string) => `${folder.split('/src')[0]}/.git`;
    expect((await resolveAccount('/work/nitroso/argon-2/src', projects, everyone, own))?.account).toBe('github-2');
    expect((await resolveAccount('/work/nitroso/wt/argon-3', projects, everyone, own))?.account).toBe('github-2');
    expect((await resolveAccount('/work/nitroso/zinc', projects, everyone, own))?.account).toBe('github-1');
  });

  test('a repository from elsewhere is matched on the common directory it was added with, and a work tree of it too', async () => {
    const projects = [
      project('/work/app', {
        accounts: ['github-1'],
        extraRepos: [
          { path: '/srv/tool', commonDirectory: '/real/tool/.git', addedAt: '2026-12-19T00:00:00.000Z' as never },
        ],
      }),
    ];
    const at =
      (common: string): CommonDirectory =>
      async () =>
        common;
    expect((await resolveAccount('/home/me/s/t', projects, everyone, at('/real/tool/.git')))?.account).toBe('github-1');
    expect((await resolveAccount('/srv/tool', projects, everyone, at('/srv/tool/.git')))?.account).toBe('github-1');
    expect(await resolveAccount('/srv/tool', projects, everyone, at('/srv/else/.git'))).toBeUndefined();
  });

  test('a work tree whose main checkout is outside the project folder, and the project’s own repository, resolve', async () => {
    const projects = [
      project('/work/app', {
        accounts: ['github-1'],
        git: { commonDirectory: '/real/app/.git' },
        repos: [{ path: 'zinc', commonDirectories: ['/main/zinc/.git'] }],
      }),
    ];
    const at =
      (common: string): CommonDirectory =>
      async () =>
        common;
    expect((await resolveAccount('/home/me/s/z', projects, everyone, at('/main/zinc/.git')))?.repo?.path).toBe('zinc');
    expect((await resolveAccount('/home/me/s/a', projects, everyone, at('/real/app/.git/')))?.account).toBe('github-1');
  });
});

describe('a clone past the cap is unlisted: it is told, never handed the host’s identity', () => {
  const cut = project('/work/big', {
    accounts: ['github-1'],
    repos: [
      {
        path: 'argon',
        checkouts: 201,
        checkoutPaths: Array.from({ length: 200 }, (_unused, index) => `argon-${String(index).padStart(3, '0')}`),
      },
    ],
  });
  const whole = project('/work/small', {
    accounts: ['github-1'],
    repos: [{ path: 'argon', checkouts: 2, checkoutPaths: ['argon', 'argon-2'] }],
  });
  test('only a repository nobody names, inside a linked project whose list is cut, is flagged (table line 7)', () => {
    const unlisted = (folder: string, projects: readonly ProjectInfo[]) => {
      const decided = decideFolder({ projects, folder, commonDirectory: `${folder}/.git` }).account;
      return decided.kind === 'unlisted' ? decided.project : undefined;
    };
    expect(unlisted('/work/big/argon-201', [cut, whole])?.path).toBe('/work/big');
    expect(unlisted('/work/big/x', [cut])?.path).toBe('/work/big');
    expect(unlisted('/work/small/argon-9', [cut, whole])).toBeUndefined();
    expect(unlisted('/work/bigger/x', [cut])).toBeUndefined();
    expect(unlisted('/elsewhere', [cut])).toBeUndefined();
    expect(unlisted('/work/big/x', [{ ...cut, accounts: [] }])).toBeUndefined();
    // A listed clone is its row's, not unlisted.
    expect(unlisted('/work/big/argon-001', [cut])).toBeUndefined();
  });

  const launch = (folder: string, common: string | undefined) =>
    accountLaunchParts({
      commonDirectory: async () => common,
      projects: async () => [cut],
      accounts: async () => [account(1, 'alice')],
      kit: async () => KIT,
    }).parts({ folder } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>);

  test('a launch there is told so and given no identity at all', async () => {
    const parts = await launch('/work/big/argon-201', '/work/big/argon-201/.git');
    const text = parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])).join('\n');
    expect(text).toContain('cut short');
    const env = parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0] ?? {};
    expect(JSON.stringify(env)).toContain('IdentityAgent=none');
  });

  test('a folder there that is no repository, or one outside every project, launches as it always did', async () => {
    expect(await launch('/work/big/docs', undefined)).toEqual([]);
    expect(await launch('/elsewhere', '/elsewhere/.git')).toEqual([]);
  });
});

describe('the ferret never holds the project’s SSH authentication', () => {
  const a = account(1, 'alice');
  const app = project('/work/app', { accounts: ['github-1'] });
  const spec = { folder: '/work/app' } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>;
  const launch = (kit: AccountKit, rest: { signing?: (real: string) => Promise<string>; helper?: boolean } = {}) =>
    accountLaunchParts({
      commonDirectory: fakeCheckouts([app]),
      projects: async () => [app],
      accounts: async () => [a],
      kit: async () => kit,
      ...(rest.helper === false ? {} : { sshHelper: async () => '/managed/git-ssh' }),
      ...(rest.signing === undefined ? {} : { signingAgent: async (_id, _project, real) => await rest.signing!(real) }),
    }).parts(spec);
  const env = (parts: readonly LaunchPart[]) =>
    (parts.find(part => part.kind === 'pane-env') as { env: Record<string, string> }).env;

  test('a project with a signing key gets the signing-only socket, and nothing it is handed names the real one', async () => {
    const parts = await launch(KIT, { signing: async real => real.replace('.sock', '.sig') });
    expect(env(parts)['SSH_AUTH_SOCK']).toBe('/run/fy/github-1.sig');
    expect(JSON.stringify(parts)).not.toContain(KIT.socket);
  });

  test('without the managed helper the ssh command still never names the real socket', async () => {
    const parts = await launch(KIT, { helper: false, signing: async real => real.replace('.sock', '.sig') });
    expect(JSON.stringify(parts)).not.toContain(KIT.socket);
    expect(JSON.stringify(parts)).toContain('IdentityAgent=/run/fy/github-1.sig');
  });

  test('a project with no signing key gets no agent socket at all', async () => {
    let asked = false;
    const parts = await launch(
      { ...KIT, signing: false },
      {
        signing: async real => {
          asked = true;
          return real;
        },
      },
    );
    expect(env(parts)['SSH_AUTH_SOCK']).toBeUndefined();
    expect(asked).toBe(false);
    expect(JSON.stringify(parts)).not.toContain(KIT.socket);
  });

  test('with no signing proxy wired a ferret gets no agent socket either', async () => {
    const parts = await launch(KIT);
    expect(env(parts)['SSH_AUTH_SOCK']).toBeUndefined();
    expect(JSON.stringify(parts)).not.toContain(KIT.socket);
  });

  test('a signing socket that cannot be served leaves the ferret with no identity, never the real socket', async () => {
    const parts = await launch(KIT, {
      signing: async () => {
        throw new Error('no listener');
      },
    });
    expect(parts.some(part => part.kind === 'instruction' && part.id === 'git-accounts-key-unavailable')).toBe(true);
    expect(JSON.stringify(parts)).not.toContain(KIT.socket);
  });
});

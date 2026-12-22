import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import { remoteRepository } from '../../contract/repository.ts';
import { GitSshCheck } from '../../daemon/features/push-check/check.ts';
import { gitSshRoutes } from '../../daemon/features/push-check/routes.ts';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { MergeVerdict } from '../../daemon/features/merge-consent/resolver.ts';
import { UNREAD_FOR_GOOD } from '../../daemon/features/push-check/default-branch.ts';
import { gitRemoteCommand, gitSshInvocation, projectWriteRefusal } from '../../daemon/features/push-check/policy.ts';
import { ghWriteRefusal } from '../../daemon/features/push-check/gh-write.ts';
import { gitEnvironment } from '../../daemon/features/launch/environment.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { gitSshVerb } from '../../cli/git-ssh.ts';
import { fakeCheckouts } from './fake-checkouts.ts';

const account: GitAccount = {
  id: 'github-1' as GitAccount['id'],
  provider: 'github',
  host: 'github.com',
  hostUserId: '1',
  login: 'octo',
  scopes: [],
  keys: {},
  createdAt: '2026-11-19T00:00:00.000Z',
};
const other: GitAccount = { ...account, id: 'github-2' as GitAccount['id'], login: 'right' };
const project = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'app',
  path: '/work',
  source: 'existing-folder',
  createdAt: account.createdAt,
  accounts: [account.id],
  repos: [{ path: '.', remote: 'https://github.com/acme/app' }],
} as ProjectInfo;
const kit = {
  socket: '/run/project.sock',
  publicKeyFile: '/run/project.pub',
  knownHosts: '/run/known_hosts',
  auth: true,
  signing: false,
};
const refused =
  'Refused: acme/other is not a repo of project app. Add it to the project, or push from its own project.';
const check = (projects: readonly ProjectInfo[] = [project]) =>
  new GitSshCheck({
    commonDirectory: fakeCheckouts(projects),
    accounts: { list: async () => [account, other] },
    projects: async () => projects,
    workFolder: async id => (id === 'mine' ? '/work' : undefined),
    kit: async () => kit,
    ssh: async () => '/usr/bin/ssh',
    decidePush: async () => ({ allowed: false, sentence: 'no' }),
    audit: async () => {},
    defaultBranch: async () => 'main',
  });

describe('whole Git remote commands', () => {
  test('dot-prefixed repository names are valid, while dot path components are refused', () => {
    for (const name of ['.github', '.github-private'])
      expect(gitRemoteCommand(`git-receive-pack 'Acme/${name}.git'`)).toEqual({
        repository: `acme/${name}`,
        write: true,
      });
    for (const path of ['acme/.', 'acme/..', './app', '../app'])
      expect(gitRemoteCommand(`git-receive-pack '${path}'`)).toBeUndefined();
  });
  for (const path of ['Acme/App', '/Acme/App.git', 'acme/app.GIT']) {
    for (const [command, write] of [
      ['git-receive-pack', true],
      ['git-upload-pack', false],
      ['git-upload-archive', false],
    ] as const)
      test(`${command} ${path}`, () =>
        expect(gitRemoteCommand(`${command} '${path}'`)).toEqual({ repository: 'acme/app', write }));
    for (const command of ['git-lfs-authenticate', 'git-lfs-transfer'])
      for (const op of ['download', 'upload'])
        for (const quoted of [path, `'${path}'`])
          test(`${command} ${quoted} ${op}`, () =>
            expect(gitRemoteCommand(`${command} ${quoted} ${op}`)).toEqual({
              repository: 'acme/app',
              write: op === 'upload',
            }));
  }
  for (const command of [
    "git-receive-pack 'acme/app'; whoami",
    "git-receive-pack 'acme/../app'",
    'bash',
    "git-upload-pack 'acme/app'\n",
    "git-upload-pack 'acme/app' extra",
    "git-upload-pack 'acme/app/extra'",
    'git-receive-pack acme/app',
    'git-lfs-transfer acme/app delete',
    "git-lfs-authenticate 'acme/app' upload;id",
  ])
    test(`refuses ${JSON.stringify(command)}`, () => expect(gitRemoteCommand(command)).toBeUndefined());
});

test('canonical remote forms match; an SSH nickname must first be rewritten', () => {
  for (const remote of ['https://github.com/Acme/App', 'git@github.com:/Acme/App.git', 'ssh://git@github.com/Acme/App'])
    expect(remoteRepository(remote, 'github.com')).toBe('acme/app');
  expect(remoteRepository('https://github.com/Acme/App.git', 'github.com')).toBe('acme/app.git');
  for (const remote of ['git@work:acme/app', 'https://evil.example/acme/app', 'https://token@github.com/acme/app'])
    expect(remoteRepository(remote, 'github.com')).toBeUndefined();
});

test('git options keep protocol/port and cannot replace the pinned identity or run a local command', () => {
  const args = ['-p', '22', '-o', 'SendEnv=GIT_PROTOCOL', 'git@github.com', "git-upload-pack 'acme/app'"];
  expect(gitSshInvocation(args, 'github.com')?.argv).toEqual(args);
  for (const option of [
    'ProxyCommand=sh',
    'IdentityAgent=/other',
    'IdentityFile=/other',
    'HostName=evil',
    'UserKnownHostsFile=/other',
  ])
    expect(gitSshInvocation(['-o', option, ...args.slice(-2)], 'github.com')).toBeUndefined();
  expect(gitSshInvocation(['-p', '0', ...args.slice(-2)], 'github.com')).toBeUndefined();
  expect(gitSshInvocation(['-G', ...args.slice(-2)], 'github.com')).toBeUndefined();
  expect(gitSshInvocation(['git@evil.example', args.at(-1) as string], 'github.com')).toBeUndefined();
});

test('the caller’s project fences pushes; fetches and LFS downloads stay open', async () => {
  for (const command of [
    "git-receive-pack 'acme/other'",
    'git-lfs-authenticate acme/other upload',
    'git-lfs-transfer acme/other upload',
  ])
    expect(await check().check('mine', { argv: ['git@github.com', command] })).toEqual({ refused });
  for (const command of [
    "git-upload-pack 'acme/other'",
    "git-upload-archive 'acme/other'",
    'git-lfs-transfer acme/other download',
  ]) {
    const answer = await check().check('mine', { argv: ['git@github.com', command] });
    expect(answer).toMatchObject({
      argv: expect.arrayContaining(['IdentityAgent=/run/project.sock', 'StrictHostKeyChecking=yes']),
    });
  }
  expect(await check().check('mine', { argv: ['git@github.com', "git-receive-pack '/ACME/App.git'"] })).toHaveProperty(
    'argv',
  );
  expect(await check().check('neighbour', { argv: ['git@github.com', "git-receive-pack 'acme/app'"] })).toHaveProperty(
    'refused',
  );
  expect(await check().check(undefined, { argv: ['git@github.com', "git-receive-pack 'acme/app'"] })).toHaveProperty(
    'refused',
  );
});

test('the check takes the project’s key from the one launchKit(account, project) function, also from a work tree', async () => {
  const asked: string[] = [];
  const ssh = new GitSshCheck({
    commonDirectory: fakeCheckouts([project], { '/trees/feature': '/work' }),
    accounts: { list: async () => [account, other] },
    projects: async () => [project],
    workFolder: async id => (id === 'tree' ? '/trees/feature' : undefined),
    kit: async (accountId, projectId) => {
      asked.push(`${accountId}@${projectId}`);
      return kit;
    },
    ssh: async () => '/usr/bin/ssh',
    decidePush: async () => ({ allowed: false, sentence: 'no' }),
    audit: async () => {},
    defaultBranch: async () => 'main',
  });
  const answer = await ssh.check('tree', { argv: ['git@github.com', "git-receive-pack 'acme/app'"] });
  expect(answer).toHaveProperty('argv');
  expect(asked).toEqual([`${account.id}@${project.id}`]);
  expect(JSON.stringify(answer)).toContain('IdentityAgent=/run/project.sock');
  // A key that cannot be served is refused in one sentence, never replaced by another key.
  const down = new GitSshCheck({
    commonDirectory: fakeCheckouts([project]),
    accounts: { list: async () => [account] },
    projects: async () => [project],
    workFolder: async () => '/work',
    kit: async () => {
      throw new Error('no agent');
    },
    ssh: async () => '/usr/bin/ssh',
    decidePush: async () => ({ allowed: false, sentence: 'no' }),
    audit: async () => {},
    defaultBranch: async () => 'main',
  });
  expect(await down.check('mine', { argv: ['git@github.com', "git-upload-pack 'acme/app'"] })).toEqual({
    refused: 'Refused: this project’s SSH key is unavailable. Open the Git accounts page and try again.',
  });
});

test('repo account pins refuse the wrong identity', () => {
  const pinned = { ...project, repos: [{ ...project.repos?.[0], path: '.', account: other.id }] };
  expect(projectWriteRefusal('acme/app', pinned, account, [account, other])).toBe(
    'Refused: acme/app writes as @right, not as @octo.',
  );
  expect(projectWriteRefusal('acme/app', pinned, account, [account])).toContain('pinned Git account is unavailable');
  expect(projectWriteRefusal('acme/app', pinned, other, [account, other])).toBeUndefined();
});

describe('a write goes out as the TARGET repository’s account (pin, else the project default)', () => {
  // The default account is @octo. A sibling checkout is pinned to @right, so a ferret there resolves to @right.
  const sibling = {
    ...project,
    repos: [
      { path: '.', remote: 'https://github.com/acme/app' },
      { path: 'sib', remote: 'https://github.com/acme/sib', account: other.id },
    ],
    extraRepos: [
      {
        path: '/srv/zinc',
        commonDirectory: '/srv/zinc/.git',
        addedAt: account.createdAt,
        remote: 'https://github.com/acme/zinc',
      },
    ],
  } as ProjectInfo;
  const expected = (repository: string) => `Refused: ${repository} writes as @octo, not as @right.`;
  test('an unpinned scanned repository refuses a ferret that resolved to the sibling’s pinned account', () => {
    expect(projectWriteRefusal('acme/app', sibling, other, [account, other])).toBe(expected('acme/app'));
    expect(projectWriteRefusal('acme/app', sibling, account, [account, other])).toBeUndefined();
  });
  test('an unpinned attached repository refuses it too', () => {
    expect(projectWriteRefusal('acme/zinc', sibling, other, [account, other])).toBe(expected('acme/zinc'));
    expect(projectWriteRefusal('acme/zinc', sibling, account, [account, other])).toBeUndefined();
  });
  test('the sibling’s own pinned repository takes its own account, and refuses the default one', () => {
    expect(projectWriteRefusal('acme/sib', sibling, other, [account, other])).toBeUndefined();
    expect(projectWriteRefusal('acme/sib', sibling, account, [account, other])).toBe(
      'Refused: acme/sib writes as @right, not as @octo.',
    );
  });
  test('a gh write follows the same rule', () => {
    const write = ['api', 'repos/acme/app/issues', '-X', 'POST'];
    expect(ghWriteRefusal(write, undefined, sibling, other, [account, other])).toBe(expected('acme/app'));
    expect(ghWriteRefusal(write, undefined, sibling, account, [account, other])).toBeUndefined();
    expect(
      ghWriteRefusal(['api', 'repos/acme/zinc/issues', '-X', 'POST'], undefined, sibling, other, [account, other]),
    ).toBe(expected('acme/zinc'));
  });
  test('a managed push as the wrong account is refused before any key is asked for', async () => {
    const asked: string[] = [];
    const guarded = new GitSshCheck({
      commonDirectory: fakeCheckouts([sibling], {}),
      accounts: { list: async () => [account, other] },
      projects: async () => [sibling],
      workFolder: async () => '/work/sib',
      kit: async (id: GitAccount['id']) => {
        asked.push(id);
        return kit;
      },
      ssh: async () => '/usr/bin/ssh',
      decidePush: async () => ({ allowed: false, sentence: 'no' }),
      audit: async () => {},
      defaultBranch: async () => 'main',
    });
    expect(await guarded.check('mine', { argv: ['git@github.com', "git-receive-pack 'acme/app'"] })).toEqual({
      refused: expected('acme/app'),
    });
    expect(asked).toEqual([]);
  });
});

test('the scan’s canonical .git repo name is not stripped twice or confused with another repo', async () => {
  const literal = { ...project, repos: [{ path: '.', remote: 'https://github.com/acme/app.git' }] };
  expect(
    await check([literal]).check('mine', { argv: ['git@github.com', "git-receive-pack 'acme/app.git.git'"] }),
  ).toHaveProperty('argv');
  expect(
    await check([literal]).check('mine', { argv: ['git@github.com', "git-receive-pack 'acme/app.git'"] }),
  ).toHaveProperty('refused');
  expect(
    ghWriteRefusal(['api', 'repos/acme/app.git/issues', '-X', 'POST'], undefined, literal, account, [account]),
  ).toBeUndefined();
  expect(
    ghWriteRefusal(['api', 'repos/acme/app/issues', '-X', 'POST'], undefined, literal, account, [account]),
  ).toContain('not a repo');
});

test('dot-prefixed project repos allow both SSH pushes and gh writes', async () => {
  for (const name of ['.github', '.github-private']) {
    const dotted = { ...project, repos: [{ path: '.', remote: `https://github.com/acme/${name}` }] };
    expect(
      await check([dotted]).check('mine', { argv: ['git@github.com', `git-receive-pack 'acme/${name}.git'`] }),
    ).toHaveProperty('argv');
    expect(
      ghWriteRefusal(['pr', 'edit', '1', '-R', `acme/${name}`, '--title', 'x'], undefined, dotted, account, [account]),
    ).toBeUndefined();
  }
});

test('unconfigured projects and plain folders get no SSH helper', async () => {
  const unset = [{ ...project, accounts: [] }];
  const source = accountLaunchParts({
    commonDirectory: fakeCheckouts(unset),
    projects: async () => unset,
    accounts: async () => [account],
    kit: async () => {
      throw new Error('must not ask');
    },
    sshHelper: async () => {
      throw new Error('must not install');
    },
  });
  for (const folder of ['/work', '/plain']) expect(await source.parts({ folder } as LaunchSpec)).toEqual([]);
});

test('linked launches pin both git SSH settings, set the variant and rewrite nickname hosts', () => {
  const env = gitEnvironment(account, kit, undefined, '/managed/git-ssh', [{ name: 'work-host' }]);
  const entries = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, at) => [
    env[`GIT_CONFIG_KEY_${at}`],
    env[`GIT_CONFIG_VALUE_${at}`],
  ]);
  expect(entries).toContainEqual(['core.sshCommand', '/managed/git-ssh']);
  expect(entries).toContainEqual(['ssh.variant', 'ssh']);
  expect(entries).toContainEqual(['url.git@github.com:.insteadOf', 'git@work-host:']);
  expect(entries).toContainEqual(['url.git@github.com:.insteadOf', 'work-host:']);
  expect(entries).toContainEqual(['url.ssh://git@github.com/.insteadOf', 'ssh://git@work-host/']);
  expect(entries).toContainEqual(['url.ssh://git@github.com/.insteadOf', 'ssh://work-host/']);
  expect(env.GIT_SSH_COMMAND).toBe('/managed/git-ssh');
});

test('a nickname is rewritten as written: its letter case and its explicit port', () => {
  const env = gitEnvironment(account, kit, undefined, '/managed/git-ssh', [
    { name: 'GitHub-Work' },
    { name: 'github-work', port: 22 },
  ]);
  const entries = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, at) => [
    env[`GIT_CONFIG_KEY_${at}`],
    env[`GIT_CONFIG_VALUE_${at}`],
  ]);
  for (const prefix of ['git@GitHub-Work:', 'GitHub-Work:', 'git@github-work:', 'github-work:'])
    expect(entries).toContainEqual(['url.git@github.com:.insteadOf', prefix]);
  for (const prefix of ['ssh://GitHub-Work/', 'ssh://github-work:22/', 'ssh://git@github-work:22/'])
    expect(entries).toContainEqual(['url.ssh://git@github.com/.insteadOf', prefix]);
});

describe('real git with the managed environment sends a nickname remote to the helper as GitHub', () => {
  const root = mkdtempSync(`${tmpdir()}/p8-nickname-`);
  const recorder = `${root}/git-ssh`;
  const log = `${root}/argv`;
  writeFileSync(recorder, `#!/bin/sh\nfor word in "$@"; do printf '%s\\n' "$word"; done > ${log}\nexit 1\n`);
  chmodSync(recorder, 0o755);
  const nicknamed = {
    ...project,
    repos: [
      { path: 'a', remote: 'https://github.com/acme/app', via: 'GitHub-Work' },
      { path: 'b', remote: 'https://github.com/acme/web', via: 'github-work', viaPort: 22 },
    ],
  } as ProjectInfo;
  const nicknames = nicknamed.repos?.flatMap(repo =>
    repo.via === undefined ? [] : [{ name: repo.via, ...(repo.viaPort === undefined ? {} : { port: repo.viaPort }) }],
  );
  const own = {
    PATH: process.env.PATH ?? '',
    HOME: `${root}/home`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'x',
    GIT_AUTHOR_EMAIL: 'x@example.com',
    GIT_COMMITTER_NAME: 'x',
    GIT_COMMITTER_EMAIL: 'x@example.com',
  };
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root, env: own });
  spawnSync('git', ['commit', '--allow-empty', '-q', '-m', 'x'], { cwd: root, env: own });
  const git = (args: string[]) => {
    const env = gitEnvironment(account, kit, undefined, recorder, nicknames);
    rmSync(log, { force: true });
    spawnSync('git', args, { cwd: root, env: { ...own, ...env } });
    return readFileSync(log, 'utf8').trimEnd().split('\n');
  };
  for (const [remote, repository] of [
    ['GitHub-Work:acme/app.git', 'acme/app'],
    ['git@GitHub-Work:acme/app.git', 'acme/app'],
    ['ssh://GitHub-Work/acme/app.git', 'acme/app'],
    ['ssh://github-work:22/acme/web.git', 'acme/web'],
    ['ssh://git@github-work:22/acme/web.git', 'acme/web'],
    ['github-work:acme/web.git', 'acme/web'],
  ] as const)
    test(`${remote}`, async () => {
      const argv = git(['ls-remote', remote]);
      expect(argv.at(-2)).toBe('git@github.com');
      expect(argv.at(-1)).toMatch(new RegExp(`^git-upload-pack '/?${repository}\\.git'$`, 'u'));
      expect(await check([nicknamed]).check('mine', { argv })).toHaveProperty('argv');
      const push = git(['push', remote, 'HEAD:refs/heads/x']);
      expect(push.at(-2)).toBe('git@github.com');
      expect(push.at(-1)).toMatch(new RegExp(`^git-receive-pack '/?${repository}\\.git'$`, 'u'));
      expect(await check([nicknamed]).check('mine', { argv: push })).toHaveProperty('argv');
    });
  test('cleanup', () => rmSync(root, { recursive: true, force: true }));
});

test('managed LFS disables multiplexing and accepts git-lfs’s default argv after that setting', async () => {
  const env = gitEnvironment(account, kit, undefined, '/managed/git-ssh');
  const entries = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, at) => [
    env[`GIT_CONFIG_KEY_${at}`],
    env[`GIT_CONFIG_VALUE_${at}`],
  ]);
  expect(entries).toContainEqual(['lfs.ssh.automultiplex', 'false']);
  // git-lfs ssh.GetLFSExeAndArgs: optional port, host, one shell-quoted command; no ControlMaster/ControlPath.
  for (const port of [[], ['-p', '2222']]) {
    for (const command of ['git-lfs-transfer acme/app.git upload', 'git-lfs-authenticate acme/app.git download']) {
      const argv = [...port, 'git@github.com', command];
      expect(gitSshInvocation(argv, 'github.com')?.argv).toEqual(argv);
      expect(await check().check('mine', { argv })).toHaveProperty('argv');
    }
  }
  expect(
    gitSshInvocation(
      ['-oControlMaster=no', '-oControlPath=/tmp/lfs.sock', 'git@github.com', 'git-lfs-transfer acme/app.git upload'],
      'github.com',
    ),
  ).toBeUndefined();
});

describe('gh writes use the project fence', () => {
  const judge = (argv: readonly string[]) => ghWriteRefusal(argv, 'acme/app', project, account, [account, other]);
  for (const argv of [
    ['pr', 'create', '--head', 'branch', '-R', 'acme/other'],
    ['pr', 'edit', '12', '--repo=ACME/other'],
    ['pr', 'merge', 'https://github.com/acme/other/pull/12', '-R', 'acme/app'],
    ['issue', 'comment', 'https://github.com/acme/other/issues/1', '--body', 'text'],
    ['run', 'cancel', '12', '-R', 'acme/other'],
    ['api', 'repos/acme/other/issues', '-f', 'title=text'],
    ['api', '-X', 'DELETE', '/repos/acme/other/issues/comments/1'],
    ['pr', 'edit', '5', '--remove-milestone', '-R', 'acme/other', '--title', 'x'],
    ['issue', 'edit', '5', '--remove-milestone', '--repo=acme/other', '--title', 'x'],
    ['pr', 'edit', '5', '--body', '-R', 'acme/other', '--title', 'x'],
    ['pr', 'edit', '5', '--body', '--repo', 'acme/other', '--title', 'x'],
    ['pr', 'edit', '5', '--body', '--repo=acme/other', '--title', 'x'],
    ['pr', 'create', '--fill', '-R', 'acme/other'],
    ['run', 'rerun', '12', '-d', '-R', 'acme/other'],
  ])
    test(`${argv.join(' ')} refused`, () => expect(judge(argv)).toBe(refused));
  for (const argv of [
    ['pr', 'create', '--head', 'branch', '--body', 'https://github.com/acme/other/pull/12'],
    ['pr', 'review', '12', '--approve'],
    ['issue', 'close', '12', '--repo', 'github.com/ACME/App'],
    ['run', 'rerun', '12'],
    ['api', 'repos/acme/app/issues', '-X', 'POST', '-f', 'title=x'],
    ['pr', 'view', '12', '-R', 'acme/other'],
    ['api', 'repos/acme/other/issues'],
    ['api', 'user', '-X', 'GET'],
    ['api', 'graphql', '-f', 'query={viewer{login}}'],
    ['api', 'graphql', '--method=POST', '--raw-field=query=query{viewer{login}}'],
    ['api', 'https://api.github.com/graphql', '-f', 'query={viewer{login}}'],
    ['pr', 'edit', '5', '--remove-milestone', '-R', 'acme/app', '--title', 'x'],
    ['issue', 'edit', '5', '--remove-milestone', '--repo=acme/app'],
    ['pr', 'close', '5', '-c', 'https://github.com/acme/other/pull/1'],
    ['pr', 'close', '5', '--comment', 'https://github.com/acme/other/pull/1'],
    ['issue', 'close', '5', '-r', 'completed', '-c', 'https://github.com/acme/other/issues/1'],
    ['issue', 'close', '5', '--reason', 'completed'],
    ['issue', 'create', '-m', 'https://github.com/acme/other/issues/1'],
    ['issue', 'create', '--milestone', 'https://github.com/acme/other/issues/1'],
    ['pr', 'comment', '5', '--edit-last', '--body', 'hello'],
    ['pr', 'create', '--fill'],
    ['pr', 'create', '-f', '-d', '--head', 'branch'],
    ['pr', 'create', '--fill-first', '--base', 'main'],
    ['pr', 'create', '--fill-verbose', '--dry-run'],
    ['pr', 'create', '--template', 'default.md', '--title', 'x'],
    ['run', 'rerun', '12', '-d'],
  ])
    test(`${argv.join(' ')} allowed`, () => expect(judge(argv)).toBeUndefined());
  for (const argv of [
    ['api', 'user', '-X', 'PATCH'],
    ['api', 'graphql', '-f', 'query=mutation{}'],
    ['pr', 'merge', '--unknown', 'value'],
  ])
    test(`${argv.join(' ')} unresolved`, () => expect(judge(argv)).toContain('this write must name a repo'));
  for (const endpoint of [
    'forks',
    'transfer',
    'hooks',
    'keys',
    'collaborators/person',
    'contents/file',
    'git/refs',
    'settings',
    'pulls/1/unknown',
    'issues/1/transfer',
    'issues/1/../../other/forks',
    'issues/1%2ftransfer',
    'issues/1/',
  ])
    test(`REST ${endpoint} is outside the supported operations`, () => {
      expect(judge(['api', `repos/acme/app/${endpoint}`, '-X', 'POST'])).toContain(
        'not a supported project repository operation',
      );
    });
  for (const [method, endpoint] of [
    ['POST', 'pulls'],
    ['PATCH', 'pulls/1'],
    ['POST', 'pulls/1/reviews'],
    ['POST', 'pulls/1/comments'],
    ['POST', 'pulls/1/comments/2/replies'],
    ['POST', 'pulls/1/requested_reviewers'],
    ['DELETE', 'pulls/1/requested_reviewers'],
    ['PUT', 'pulls/1/merge'],
    ['POST', 'issues'],
    ['PATCH', 'issues/1'],
    ['POST', 'issues/1/comments'],
    ['PATCH', 'issues/comments/1'],
    ['POST', 'issues/1/labels'],
    ['PUT', 'issues/1/labels'],
    ['DELETE', 'issues/1/labels/bug'],
    ['POST', 'issues/1/assignees'],
    ['DELETE', 'issues/1/assignees'],
    ['POST', 'actions/runs/1/rerun'],
    ['POST', 'actions/runs/1/rerun-failed-jobs'],
    ['POST', 'actions/runs/1/cancel'],
    ['POST', 'actions/jobs/1/rerun'],
    ['POST', 'check-runs/1/rerequest'],
    ['POST', 'statuses/abc123'],
  ])
    test(`REST ${method} ${endpoint} stays in the project`, () => {
      expect(judge(['api', `repos/acme/app/${endpoint}`, '-X', method as string])).toBeUndefined();
      expect(judge(['api', `repos/acme/other/${endpoint}`, '-X', method as string])).toBe(refused);
    });
  test('REST allow-list is method-specific and unsupported endpoints remain readable', () => {
    expect(judge(['api', 'repos/acme/app/pulls/1/merge', '-X', 'POST'])).toContain('not a supported');
    expect(judge(['api', 'repos/acme/app/pulls/1/update-branch', '-X', 'PUT'])).toContain('not a supported');
    expect(judge(['api', 'repos/acme/other/hooks', '-X', 'GET'])).toBeUndefined();
    expect(judge(['api', 'graphql', '-f', 'query=mutation {addComment}'])).toBeDefined();
  });
  test('REST and gh selectors keep literal .git names; only Git transport paths strip the suffix', () => {
    for (const argv of [
      ['api', 'repos/acme/app.git/issues', '-X', 'POST'],
      ['pr', 'close', '1', '-R', 'acme/app.git'],
      ['pr', 'close', 'https://github.com/acme/app.git/pull/1'],
    ])
      expect(judge(argv)).toContain('acme/app.git is not a repo');
  });
});

describe('a push to the default branch needs the owner’s yes (Q4, D18)', () => {
  const PUSH = { argv: ['git@github.com', "git-receive-pack 'Acme/App.git'"] };
  const ASK = { ...PUSH, ref: 'refs/heads/main', from: '1'.repeat(40), to: '2'.repeat(40) };
  const without = (options: {
    branch?: string | undefined | typeof UNREAD_FOR_GOOD | Error;
    asked?: unknown[];
    verdict?: MergeVerdict;
    audits?: AuditDraft[];
  }) =>
    new GitSshCheck({
      commonDirectory: fakeCheckouts([project]),
      accounts: { list: async () => [account, other] },
      projects: async () => [project],
      workFolder: async id => (id === 'mine' ? '/work' : undefined),
      kit: async () => kit,
      ssh: async () => '/usr/bin/ssh',
      decidePush: async push => {
        options.asked?.push(['ask', push]);
        return options.verdict ?? { allowed: false, sentence: 'Still waiting.' };
      },
      audit: async draft => void options.audits?.push(draft),
      defaultBranch: async (accountId, repository) => {
        options.asked?.push(['default', accountId, repository]);
        if (options.branch instanceof Error) throw options.branch;
        return options.branch;
      },
    });

  test('every ferret push is told which ref it may not change by itself: the one GitHub names as the default', async () => {
    const asked: unknown[] = [];
    const answer = await without({ branch: 'trunk-2', asked }).check('mine', PUSH);
    expect(answer).toMatchObject({ pushed: true, protect: ['refs/heads/trunk-2'] });
    expect(asked).toEqual([['default', account.id, 'acme/app']]);
  });

  test('when GitHub cannot say which branch is the default, a ferret’s push may only create branches, and is told to retry', async () => {
    for (const branch of [undefined, new Error('GitHub down'), 'has space', '', 'x'.repeat(300)]) {
      const answer = await without({ branch }).check('mine', PUSH);
      expect(answer).toMatchObject({
        pushed: true,
        createOnly:
          'Refused: Ferretry could not read which branch is acme/app’s default, so a push may only create new branches, not change one. Try again in a moment.',
      });
      expect(answer).not.toHaveProperty('protect');
      expect(answer).not.toHaveProperty('refused');
    }
  });

  test('a 401, 403 or 404 on the default branch is permanent: the sentence says to reconnect the account, not to try again', async () => {
    const answer = await without({ branch: UNREAD_FOR_GOOD }).check('mine', PUSH);
    expect(answer).toMatchObject({ pushed: true });
    const said = (answer as { createOnly: string }).createOnly;
    expect(said).toContain('Reconnect the Git account');
    expect(said).toContain('can see the repository');
    expect(said).not.toContain('Try again');
  });

  test('an unreadable default branch refuses nothing else: a fetch goes on', async () => {
    const fetch = await without({ branch: undefined }).check('mine', {
      argv: ['git@github.com', "git-upload-pack 'acme/app.git'"],
    });
    expect(fetch).not.toHaveProperty('refused');
  });

  test('the ask is about this push in the caller’s own project, and his answer is what comes back', async () => {
    const asked: unknown[] = [];
    expect(await without({ asked }).ask('mine', ASK, { kind: 'host' })).toEqual({
      refused: 'Refused: Still waiting.',
    });
    expect(asked).toEqual([
      [
        'ask',
        {
          project: project.id,
          account: account.id,
          repo: 'acme/app',
          ferret: 'mine',
          ref: 'refs/heads/main',
          oldSha: ASK.from,
          newSha: ASK.to,
        },
      ],
    ]);
  });

  test('a push his yes lets through is recorded as a merge', async () => {
    for (const source of [
      { kind: 'owner-yes', ask: 'A7' },
      { kind: 'topic-grant', tasks: ['F1'], topics: ['A1'] },
    ] as const) {
      const audits: AuditDraft[] = [];
      const ssh = without({ verdict: { allowed: true, source } as MergeVerdict, audits });
      expect(await ssh.ask('mine', ASK, { kind: 'host' })).toEqual({ allowed: true });
      expect(audits).toMatchObject([
        { outcome: 'succeeded', detail: { command: 'git push', repo: 'acme/app', consent: source.kind } },
      ]);
    }
  });

  test('only a push of this project can ask', async () => {
    const asked: unknown[] = [];
    const ssh = without({ asked });
    for (const [ferret, command] of [
      ['mine', "git-upload-pack 'acme/app'"],
      ['mine', "git-receive-pack 'acme/other'"],
      ['neighbour', "git-receive-pack 'acme/app'"],
    ] as const)
      expect(await ssh.ask(ferret, { ...ASK, argv: ['git@github.com', command] }, { kind: 'host' })).toHaveProperty(
        'refused',
      );
    expect(asked).toEqual([]);
  });

  test('a fetch and an LFS call have no refs to protect', async () => {
    const asked: unknown[] = [];
    const ssh = without({ branch: 'main', asked });
    for (const command of ["git-upload-pack 'acme/app'", 'git-lfs-authenticate acme/app upload'])
      expect(await ssh.check('mine', { argv: ['git@github.com', command] })).not.toHaveProperty('protect');
    expect(asked).toEqual([]);
  });

  test('a refused push (a repo outside the project) is refused before the default branch is read', async () => {
    const asked: unknown[] = [];
    const answer = await without({ asked }).check('mine', {
      argv: ['git@github.com', "git-receive-pack 'acme/other'"],
    });
    expect(answer).toEqual({ refused });
    expect(asked).toEqual([]);
  });

  test('the helper hands what the daemon protected to the runner, and only then', async () => {
    const runs: unknown[] = [];
    const answers = [
      { program: '/usr/bin/ssh', argv: ['-F', 'none', 'git@github.com', PUSH.argv[1]], protect: ['refs/heads/main'] },
      { program: '/usr/bin/ssh', argv: ['-F', 'none', 'git@github.com', PUSH.argv[1]] },
    ];
    const verb = gitSshVerb(
      { client: { call: async () => answers.shift() }, io: { err: () => undefined } } as never,
      async (_program, _argv, options) => {
        runs.push(options);
        return 0;
      },
    );
    const invocation = { words: ['--', ...PUSH.argv], args: [], options: {} };
    await verb(invocation);
    await verb(invocation);
    expect(runs).toEqual([{ protect: ['refs/heads/main'], ask: expect.any(Function) }, undefined]);
  });

  test('a create-only answer reaches the runner as its sentence, with or without a protected ref', async () => {
    const runs: unknown[] = [];
    const base = { program: '/usr/bin/ssh', argv: ['-F', 'none', 'git@github.com', PUSH.argv[1]] };
    const answers = [
      { ...base, createOnly: 'Refused: only new branches.' },
      { ...base, protect: ['refs/heads/main'], createOnly: 'Refused: only new branches.' },
    ];
    const verb = gitSshVerb(
      { client: { call: async () => answers.shift() }, io: { err: () => undefined } } as never,
      async (_program, _argv, options) => {
        runs.push(options);
        return 0;
      },
    );
    const invocation = { words: ['--', ...PUSH.argv], args: [], options: {} };
    await verb(invocation);
    await verb(invocation);
    expect(runs).toEqual([
      { createOnly: 'Refused: only new branches.' },
      // A protected ref also carries the owner ask (D18): the helper asks before it sends a push that names it.
      { protect: ['refs/heads/main'], createOnly: 'Refused: only new branches.', ask: expect.any(Function) },
    ]);
  });
});

test('fy git-ssh sends arguments to a fake daemon, then streams only approved SSH arguments and exit status', async () => {
  const runs: (readonly string[])[] = [];
  const errors: string[] = [];
  let denied = false;
  const context = {
    client: {
      call: async (route: string, request: { body: unknown }) => {
        expect(route).toBe('POST /v1/git-accounts/ssh/check');
        expect(request.body).toEqual({ argv: ['git@github.com', "git-receive-pack 'acme/app'"] });
        return denied
          ? { refused }
          : { program: '/usr/bin/ssh', argv: ['-F', 'none', 'git@github.com', "git-receive-pack 'acme/app'"] };
      },
    },
    io: { err: (text: string) => errors.push(text) },
  };
  const verb = gitSshVerb(context as never, async (program, argv) => {
    expect(program).toBe('/usr/bin/ssh');
    runs.push(argv);
    return 23;
  });
  const invocation = { words: ['--', 'git@github.com', "git-receive-pack 'acme/app'"], args: [], options: {} };
  expect(await verb(invocation)).toBe(23);
  expect(runs).toHaveLength(1);
  denied = true;
  expect(await verb(invocation)).toBe(1);
  expect(errors).toEqual([`${refused}\n`]);
  expect(runs).toHaveLength(1);
});

describe('the push nudge (P10 poke)', () => {
  const PUSH = { argv: ['git@github.com', "git-receive-pack 'Acme/App.git'"] };
  const pokes = (poked: unknown[], fail = false) =>
    new GitSshCheck({
      commonDirectory: fakeCheckouts([project]),
      accounts: { list: async () => [account, other] },
      projects: async () => [project],
      workFolder: async id => (id === 'mine' ? '/work' : undefined),
      kit: async () => kit,
      ssh: async () => '/usr/bin/ssh',
      decidePush: async () => ({ allowed: false, sentence: 'no' }),
      audit: async () => {},
      defaultBranch: async () => 'main',
      poke: async request => {
        poked.push(request);
        if (fail) throw new Error('the PR tool is down');
      },
    });

  test('a push is marked for the helper; a fetch and an LFS call are not', async () => {
    const ssh = pokes([]);
    expect(await ssh.check('mine', PUSH)).toMatchObject({ pushed: true });
    for (const command of ["git-upload-pack 'acme/app'", 'git-lfs-authenticate acme/app upload'])
      expect(await ssh.check('mine', { argv: ['git@github.com', command] })).not.toHaveProperty('pushed');
  });

  test('after a push the caller’s project allowed, the repository is poked (no branch is known over SSH)', async () => {
    const poked: unknown[] = [];
    expect(await pokes(poked).pushed('mine', PUSH)).toEqual({ poked: true });
    expect(poked).toEqual([{ owner: 'acme', repo: 'app', reason: 'push' }]);
  });

  test('nothing is poked for a fetch, a repo outside the project, another ferret, or an unknown ferret', async () => {
    const poked: unknown[] = [];
    const ssh = pokes(poked);
    for (const [ferret, command] of [
      ['mine', "git-upload-pack 'acme/app'"],
      ['mine', 'git-lfs-authenticate acme/app upload'],
      ['mine', "git-receive-pack 'acme/other'"],
      ['neighbour', "git-receive-pack 'acme/app'"],
      [undefined, "git-receive-pack 'acme/app'"],
    ] as const)
      expect(await ssh.pushed(ferret, { argv: ['git@github.com', command] })).toEqual({ poked: false });
    expect(poked).toEqual([]);
  });

  test('a PR tool that is off, or that fails, never turns into an error', async () => {
    expect(await check().pushed('mine', PUSH)).toEqual({ poked: false });
    const poked: unknown[] = [];
    expect(await pokes(poked, true).pushed('mine', PUSH)).toEqual({ poked: false });
    expect(poked).toHaveLength(1);
  });

  const verbWith = (calls: string[], code: number, pushed: boolean, nudge: () => Promise<unknown>) =>
    gitSshVerb(
      {
        client: {
          call: async (route: string) => {
            calls.push(route);
            if (route === 'POST /v1/git-accounts/ssh/pushed') return await nudge();
            return {
              program: '/usr/bin/ssh',
              argv: ['-F', 'none', 'git@github.com', PUSH.argv[1]],
              ...(pushed ? { pushed: true } : {}),
            };
          },
        },
        io: { err: () => undefined },
      } as never,
      async () => code,
      10,
    );
  const invocation = { words: ['--', ...PUSH.argv], args: [], options: {} };

  test('the helper tells the daemon only after ssh exits 0 for a push, and the exit status stays ssh’s own', async () => {
    const calls: string[] = [];
    expect(await verbWith(calls, 0, true, async () => ({ poked: true }))(invocation)).toBe(0);
    expect(calls).toEqual(['POST /v1/git-accounts/ssh/check', 'POST /v1/git-accounts/ssh/pushed']);
    for (const [code, pushed] of [
      [1, true],
      [0, false],
    ] as const) {
      const seen: string[] = [];
      expect(await verbWith(seen, code, pushed, async () => ({ poked: true }))(invocation)).toBe(code);
      expect(seen).toEqual(['POST /v1/git-accounts/ssh/check']);
    }
  });

  test('a nudge that fails or hangs never changes the push result (the wait is cut short)', async () => {
    const calls: string[] = [];
    expect(
      await verbWith(calls, 0, true, async () => {
        throw new Error('daemon gone');
      })(invocation),
    ).toBe(0);
    expect(await verbWith([], 0, true, async () => await new Promise(() => undefined))(invocation)).toBe(0);
  });
});

describe('a repository added from elsewhere', () => {
  const withExtra = {
    ...project,
    extraRepos: [
      {
        path: '/srv/zinc',
        commonDirectory: '/srv/zinc/.git',
        addedAt: account.createdAt,
        remote: 'https://github.com/acme/zinc',
      },
      { path: '/srv/bare', commonDirectory: '/srv/bare/.git', addedAt: account.createdAt },
    ],
  } as ProjectInfo;
  test('pushes under the project’s account, and the policy allows it', async () => {
    expect(projectWriteRefusal('acme/zinc', withExtra, account, [account])).toBeUndefined();
    expect(
      await check([withExtra]).check('mine', { argv: ['git@github.com', "git-receive-pack 'acme/zinc'"] }),
    ).toHaveProperty('argv');
  });
  test('a gh write to it is allowed too', () => {
    expect(
      ghWriteRefusal(['api', 'repos/acme/zinc/issues', '-X', 'POST'], undefined, withExtra, account, [account]),
    ).toBeUndefined();
  });
  test('another remote is still refused, and so is one whose own remote was never read', async () => {
    expect(projectWriteRefusal('acme/other', withExtra, account, [account])).toBe(refused);
    expect(projectWriteRefusal('acme/bare', withExtra, account, [account])).toContain('not a repo of project app');
    expect(
      await check([withExtra]).check('mine', { argv: ['git@github.com', "git-receive-pack 'acme/other'"] }),
    ).toEqual({ refused });
  });
});

describe('the helper’s ask, from the pushed ref to the daemon and back', () => {
  const PUSH = { argv: ['git@github.com', "git-receive-pack 'acme/app'"] };
  const change = { ref: 'refs/heads/main', from: '1'.repeat(40), to: '2'.repeat(40) };

  test('the helper posts the change and hands on the daemon’s sentence, or nothing for a yes', async () => {
    const bodies: unknown[] = [];
    const answers: unknown[] = [{ refused: 'Refused: not yet.' }, { allowed: true }];
    const said: unknown[] = [];
    const verb = gitSshVerb(
      {
        client: {
          call: async (route: string, request: { body: unknown }) => {
            if (route !== 'POST /v1/git-accounts/ssh/ask')
              return { program: '/usr/bin/ssh', argv: ['-F', 'none'], protect: ['refs/heads/main'] };
            bodies.push(request.body);
            return answers.shift();
          },
        },
        io: { err: () => undefined },
      } as never,
      async (_program, _argv, options) => {
        said.push(await options?.ask?.(change), await options?.ask?.(change));
        return 0;
      },
    );
    await verb({ words: ['--', ...PUSH.argv], args: [], options: {} });
    expect(said).toEqual(['Refused: not yet.', undefined]);
    expect(bodies[0]).toEqual({ ...PUSH, ...change });
  });

  test('the routes parse the body and pass the caller on', async () => {
    const seen: unknown[] = [];
    const routes = gitSshRoutes({
      check: async () => ({ refused: 'c' }),
      pushed: async () => ({ poked: false }),
      ask: async (ferret: string | undefined, request: unknown) => {
        seen.push([ferret, request]);
        return { allowed: true };
      },
    } as never);
    const call = (body: string) => ({ request: { text: async () => body }, params: new Map() }) as never;
    const ask = routes['POST /v1/git-accounts/ssh/ask'];
    expect((await ask(call(JSON.stringify({ ...PUSH, ...change })))).status).toBe(200);
    expect(seen).toEqual([[undefined, { ...PUSH, ...change }]]);
    expect((await routes['POST /v1/git-accounts/ssh/check'](call(JSON.stringify(PUSH)))).status).toBe(200);
    expect((await routes['POST /v1/git-accounts/ssh/pushed'](call(JSON.stringify(PUSH)))).status).toBe(200);
    await expect(ask(call('{'))).rejects.toThrow('not valid JSON');
    await expect(ask(call(JSON.stringify(PUSH)))).rejects.toThrow('is invalid');
  });
});

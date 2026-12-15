import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import { remoteRepository } from '../../contract/repository.ts';
import { GitSshCheck } from '../../daemon/features/push-check/check.ts';
import { gitRemoteCommand, gitSshInvocation, projectWriteRefusal } from '../../daemon/features/push-check/policy.ts';
import { ghWriteRefusal } from '../../daemon/features/push-check/gh-write.ts';
import { gitEnvironment } from '../../daemon/features/launch/environment.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { gitSshVerb } from '../../cli/git-ssh.ts';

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
    accounts: { list: async () => [account, other] },
    projects: async () => projects,
    workFolder: async id => (id === 'mine' ? '/work' : undefined),
    kit: async () => kit,
    ssh: async () => '/usr/bin/ssh',
  });

describe('whole Git remote commands', () => {
  test('dot-prefixed repository names are valid, while dot path components are refused', () => {
    expect(gitRemoteCommand("git-receive-pack 'Acme/.github.git'")).toEqual({
      repository: 'acme/.github',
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

test('repo account pins refuse the wrong identity, and a missing pin never chooses a default', () => {
  const pinned = { ...project, repos: [{ ...project.repos?.[0], path: '.', account: other.id }] };
  expect(projectWriteRefusal('acme/app', pinned, account, [account, other])).toBe(
    'Refused: acme/app pushes as @right; this project is @octo.',
  );
  expect(projectWriteRefusal('acme/app', pinned, account, [account])).toContain('pinned Git account is unavailable');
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

test('unconfigured projects and plain folders get no SSH helper', async () => {
  const source = accountLaunchParts({
    projects: async () => [{ ...project, accounts: [] }],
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
  const env = gitEnvironment(account, kit, undefined, '/managed/git-ssh', ['work-host']);
  const entries = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, at) => [
    env[`GIT_CONFIG_KEY_${at}`],
    env[`GIT_CONFIG_VALUE_${at}`],
  ]);
  expect(entries).toContainEqual(['core.sshCommand', '/managed/git-ssh']);
  expect(entries).toContainEqual(['ssh.variant', 'ssh']);
  expect(entries).toContainEqual(['url.git@github.com:.insteadOf', 'git@work-host:']);
  expect(env.GIT_SSH_COMMAND).toBe('/managed/git-ssh');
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
    ['api', '-X', 'DELETE', '/repos/acme/other/issues/1'],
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
  ])
    test(`${argv.join(' ')} allowed`, () => expect(judge(argv)).toBeUndefined());
  for (const argv of [
    ['api', 'user', '-X', 'PATCH'],
    ['api', 'graphql', '-f', 'query=mutation{}'],
    ['pr', 'merge', '--unknown', 'value'],
  ])
    test(`${argv.join(' ')} unresolved`, () => expect(judge(argv)).toContain('this write must name a repo'));
  test('REST and gh selectors keep literal .git names; only Git transport paths strip the suffix', () => {
    for (const argv of [
      ['api', 'repos/acme/app.git/issues', '-X', 'POST'],
      ['pr', 'close', '1', '-R', 'acme/app.git'],
      ['pr', 'close', 'https://github.com/acme/app.git/pull/1'],
    ])
      expect(judge(argv)).toContain('acme/app.git is not a repo');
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

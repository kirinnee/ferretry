import { describe, expect, test } from 'bun:test';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { CallStanding, SpawnOptions, SpawnResult } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { agentMayName } from '../../../../core/kernel/host/config/agent-reach.ts';
import {
  GitOwnersConfigFile,
  GitOwnersSchema,
  gitOwnersLoosens,
  NO_SECRET_FIELDS,
  OwnerProposalRequestSchema,
  OwnerProposalSchema,
  type GitAccount,
  type OwnerProposal,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { OwnerProposals, type SshRunner } from '../../daemon/features/owner-map/proposals.ts';
import { readGreeting, resolvedHostname } from '../../daemon/features/owner-map/greeting.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';

const result = (over: Partial<SpawnResult>): SpawnResult => ({
  exitCode: 255,
  signal: null,
  stdout: '',
  stderr: '',
  ...over,
});

describe('what ssh says', () => {
  test('GitHub’s greeting is a login, even though ssh exits 1', () => {
    expect(
      readGreeting(
        result({
          exitCode: 1,
          stderr: "Hi adelphi-liong! You've successfully authenticated, but GitHub does not provide shell access.\n",
        }),
      ),
    ).toEqual({ kind: 'login', login: 'adelphi-liong' });
  });

  test.each([
    [
      'Load key "/h/.ssh/id": incorrect passphrase supplied to decrypt private key\ngit@h: Permission denied (publickey).',
      'needs_passphrase',
    ],
    ['git@github-atomi: Permission denied (publickey).', 'denied'],
    ['Host key verification failed.', 'host_key'],
    ['ssh: Could not resolve hostname github-x: Name or service not known', 'unreachable'],
    ['ssh: connect to host github.com port 22: Connection timed out', 'unreachable'],
    [
      "Hi AtomiCloud/nitroso! You've successfully authenticated, but GitHub does not provide shell access.",
      'deploy_key',
    ],
    ['something nobody planned for', 'unclear'],
    ['', 'unclear'],
  ])('%j is %s, never a login', (stderr, code) => {
    const greeting = readGreeting(result({ stderr }));
    expect(greeting.kind).toBe('problem');
    expect(greeting.kind === 'problem' ? greeting.problem.code : 'login').toBe(code as never);
  });

  test('a child ended by a signal (the timeout) is timed_out', () => {
    expect(readGreeting(result({ exitCode: null, signal: 'SIGTERM' }))).toMatchObject({
      kind: 'problem',
      problem: { code: 'timed_out' },
    });
  });

  test('ssh -G: the host name it resolves to, whatever the case', () => {
    expect(resolvedHostname('user git\nHostName GitHub.com\nport 22\n')).toBe('github.com');
    expect(resolvedHostname('hostname ssh.github.com')).toBe('ssh.github.com');
    expect(resolvedHostname('port 22')).toBeUndefined();
    expect(resolvedHostname('')).toBeUndefined();
  });
});

describe('the owner map file', () => {
  test('owners are matched without case: two spellings of one owner are refused', () => {
    expect(GitOwnersSchema.safeParse({ owners: { AtomiCloud: 'github-1', atomicloud: 'github-2' } }).success).toBe(
      false,
    );
    expect(GitOwnersSchema.parse({})).toEqual({ owners: {} });
    expect(GitOwnersSchema.safeParse({ owners: { 'not an owner': 'github-1' } }).success).toBe(false);
    expect(GitOwnersSchema.safeParse({ owners: { AtomiCloud: 'not-an-account' } }).success).toBe(false);
    expect(GitOwnersSchema.safeParse({ owners: {}, extra: 1 }).success).toBe(false);
  });

  test('ANY change of who acts for an owner is a loosening, and says what moved', () => {
    const was = { owners: { AtomiCloud: 'github-1' } };
    expect(gitOwnersLoosens(undefined, { owners: {} })).toEqual([]);
    expect(gitOwnersLoosens(was, was)).toEqual([]);
    // Case alone moves nothing.
    expect(gitOwnersLoosens(was, { owners: { atomicloud: 'github-1' } })).toEqual([]);
    expect(gitOwnersLoosens(undefined, was)).toEqual(['AtomiCloud would be pushed to as github-1']);
    expect(gitOwnersLoosens(was, { owners: { AtomiCloud: 'github-2' } })).toEqual([
      'AtomiCloud would be pushed to as github-2 instead of github-1',
    ]);
    expect(gitOwnersLoosens(was, { owners: {} })).toEqual(['AtomiCloud no longer has a Git account that acts for it']);
    expect(gitOwnersLoosens(was, undefined)).toEqual(['AtomiCloud no longer has a Git account that acts for it']);
  });

  test('only a person may write it: no agent door names the file', () => {
    expect(GitOwnersConfigFile.personOnly).toBe(true);
    expect(agentMayName('git-owners.yaml')).toBe(false);
  });
});

const account = (id: number, login: string): GitAccount => ({
  id: `github-${String(id)}`,
  provider: 'github',
  host: 'github.com',
  hostUserId: String(id),
  login,
  scopes: [],
  keys: {},
  createdAt: '2026-12-12T00:00:00.000Z',
});

/** A stand-in `ssh`: `-G <host>` answers the host's name from `hosts`, `-T … git@<host>` answers its greeting from `greetings`. */
function fakeSsh(hosts: Record<string, string>, greetings: Record<string, string>) {
  const calls: (readonly string[])[] = [];
  const ssh: SshRunner = async args => {
    calls.push(args);
    if (args[0] === '-G') {
      const name = hosts[args.at(-1) ?? ''];
      return result({ exitCode: name === undefined ? 255 : 0, stdout: name === undefined ? '' : `hostname ${name}\n` });
    }
    const alias = (args.at(-1) ?? '').replace(/^git@/u, '');
    const text = greetings[alias] ?? 'Permission denied (publickey).';
    return text.startsWith('Hi ') ? result({ exitCode: 1, stderr: text }) : result({ stderr: text });
  };
  return { ssh, calls };
}

const HI = (login: string): string =>
  `Hi ${login}! You've successfully authenticated, but GitHub does not provide shell access.`;

async function propose(
  proposals: OwnerProposals,
  repos: readonly { owner: string; name: string; alias?: string }[],
): Promise<OwnerProposal> {
  const started = proposals.start(OwnerProposalRequestSchema.parse({ repos }));
  expect(started.proposal.status).toBe('running');
  await started.finished;
  return proposals.get(started.proposal.id);
}

describe('the proposal', () => {
  test('nitroso-shaped: four hosts, owners matched to connected accounts, nothing prompts', async () => {
    const { ssh, calls } = fakeSsh(
      {
        'github-atomi': 'github.com',
        'github-durian': 'github.com',
        'github.com': 'github.com',
        'work-box': 'work.example.com',
      },
      {
        'github-atomi': HI('adelphi-liong'),
        'github-durian': HI('someone-else'),
        'github.com': 'git@github.com: Permission denied (publickey).',
      },
    );
    const proposals = new OwnerProposals({
      ssh,
      accounts: async () => [account(1, 'Adelphi-Liong'), account(2, 'kirinnee')],
      nowMs: () => 0,
    });
    const done = await propose(proposals, [
      { owner: 'AtomiCloud', name: 'nitroso.zinc', alias: 'github-atomi' },
      { owner: 'AtomiCloud', name: 'nitroso.zinc', alias: 'github-atomi' }, // a second checkout of the same repo
      { owner: 'AtomiCloud', name: 'sulfone', alias: 'github-atomi' },
      { owner: 'atomicloud', name: 'pichu', alias: 'GitHub-Atomi' }, // same owner, same host, other case
      { owner: 'ProtoDurian', name: 'x', alias: 'github-durian' },
      { owner: 'kirinnee', name: 'dotfiles' },
      { owner: 'Acme', name: 'tool', alias: 'work-box' },
    ]);
    expect(OwnerProposalSchema.parse(done)).toEqual(done);
    expect(done.status).toBe('done');
    expect(done.rows).toEqual([
      { owner: 'AtomiCloud', login: 'adelphi-liong', accountId: 'github-1', repos: 3, via: 'github-atomi' },
      { owner: 'ProtoDurian', login: 'someone-else', repos: 1, via: 'github-durian' },
      {
        owner: 'kirinnee',
        repos: 1,
        via: 'github.com',
        problem: { code: 'denied', message: expect.any(String) },
      },
      { owner: 'Acme', repos: 1, via: 'work-box', problem: { code: 'not_github', message: expect.any(String) } },
    ]);
    expect(done.checks.map(check => [check.alias, check.state])).toEqual([
      ['github-atomi', 'done'],
      ['github-durian', 'done'],
      ['github.com', 'done'],
      ['work-box', 'done'],
    ]);
    // One `-G` and (for a GitHub host) one `-T` per host; a host that is not GitHub is never signed in to.
    expect(calls.filter(args => args[0] === '-G').length).toBe(4);
    const asked = calls.filter(args => args[0] === '-T');
    expect(asked.map(args => args.at(-1))).toEqual(
      expect.arrayContaining(['git@github-atomi', 'git@github-durian', 'git@github.com']),
    );
    expect(asked.length).toBe(3);
    expect(calls.some(args => args.includes('git@work-box'))).toBe(false);
    for (const args of asked) {
      expect(args).toContain('BatchMode=yes');
      expect(args).toContain('NumberOfPasswordPrompts=0');
    }
  });

  test('the checks show progress while a host is still being asked, and rows wait for the end', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const proposals = new OwnerProposals({
      ssh: async args => {
        if (args[0] === '-G') return result({ exitCode: 0, stdout: 'hostname github.com' });
        await gate;
        return result({ exitCode: 1, stderr: HI('octo') });
      },
      accounts: async () => [],
      nowMs: () => 0,
    });
    const started = proposals.start(
      OwnerProposalRequestSchema.parse({ repos: [{ owner: 'O', name: 'r', alias: 'slow-host' }] }),
    );
    expect(started.proposal.checks).toEqual([{ alias: 'slow-host', state: 'waiting' }]);
    await new Promise(resolve => setTimeout(resolve, 5));
    const midway = proposals.get(started.proposal.id);
    expect(midway.status).toBe('running');
    expect(midway.checks).toEqual([{ alias: 'slow-host', state: 'checking' }]);
    expect(midway.rows).toEqual([]);
    release?.();
    await started.finished;
    expect(proposals.get(started.proposal.id).checks).toEqual([{ alias: 'slow-host', state: 'done', login: 'octo' }]);
  });

  test('a spawn that throws is a row problem, never a failed proposal', async () => {
    const proposals = new OwnerProposals({
      ssh: async () => {
        throw new Error('spawn ssh ENOENT');
      },
      accounts: async () => [],
      nowMs: () => 0,
    });
    const done = await propose(proposals, [{ owner: 'O', name: 'r' }]);
    expect(done.status).toBe('done');
    expect(done.rows[0]?.problem?.code).toBe('unclear');
  });

  test('a finished proposal is forgotten after ten minutes; eight running at once is the limit', async () => {
    let now = 0;
    const { ssh } = fakeSsh({ h: 'github.com' }, { h: HI('octo') });
    const proposals = new OwnerProposals({ ssh, accounts: async () => [], nowMs: () => now });
    const done = await propose(proposals, [{ owner: 'O', name: 'r', alias: 'h' }]);
    now = 10 * 60_000 + 1;
    expect(() => proposals.get(done.id)).toThrow(/no such owner check/u);

    const never = new Promise<never>(() => undefined);
    const stuck = new OwnerProposals({ ssh: () => never, accounts: async () => [], nowMs: () => now });
    const request = OwnerProposalRequestSchema.parse({ repos: [{ owner: 'O', name: 'r' }] });
    for (let i = 0; i < 8; i += 1) stuck.start(request);
    expect(() => stuck.start(request)).toThrow(/too many owner checks/u);
  });

  test('a host name can never be read as an ssh option, and the request is bounded', () => {
    const bad = (alias: string) =>
      OwnerProposalRequestSchema.safeParse({ repos: [{ owner: 'O', name: 'r', alias }] }).success;
    expect(bad('-oProxyCommand=evil')).toBe(false);
    expect(bad('a b')).toBe(false);
    expect(bad('git@host')).toBe(false);
    expect(bad('github-atomi')).toBe(true);
    expect(OwnerProposalRequestSchema.safeParse({ repos: [] }).success).toBe(false);
    expect(OwnerProposalRequestSchema.safeParse({ repos: [{ owner: 'O', name: 'r', token: 'x' }] }).success).toBe(
      false,
    );
  });

  test('more than sixteen hosts in one request is refused', () => {
    const proposals = new OwnerProposals({ ssh: async () => result({}), accounts: async () => [], nowMs: () => 0 });
    const repos = Array.from({ length: 17 }, (_, i) => ({ owner: 'O', name: 'r', alias: `host-${String(i)}` }));
    expect(() => proposals.start(OwnerProposalRequestSchema.parse({ repos }))).toThrow(/at most 16/u);
  });
});

describe('the proposal over HTTP', () => {
  async function boot(standing: () => CallStanding = () => ownerStanding()) {
    const github = new FakeGithub();
    github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user repo' }];
    const gate = new FakeGate();
    const calls: { program: string; args: readonly string[] }[] = [];
    let connecting = true;
    const host = await testHost({
      plugins: [daemon],
      ...ghHost(),
      gate: new StandInAdmission(() => (connecting ? ownerStanding() : standing())),
      fakes: { sealed: new FakeSealedDocuments(), gate },
      fetch: github.fetch,
      spawn: (program: string, args: readonly string[], _options?: SpawnOptions) => {
        calls.push({ program, args });
        if (program !== 'ssh') return result({ exitCode: 0 });
        if (args[0] === '-G') return result({ exitCode: 0, stdout: 'user git\nhostname github.com\n' });
        return result({ exitCode: 1, stderr: HI('octo-fake') });
      },
      config: { 'git-accounts.yaml': { providers: { github: { clientId: 'Ov23FAKECLIENTID' } } } },
    });
    const flow = (await host.request('POST', '/v1/git-accounts/github/device', {})).json<{ flowId: string }>();
    await host.clock.advance(5000);
    await host.request('GET', `/v1/git-accounts/github/device/${flow.flowId}`, {});
    connecting = false;
    gate.audits.length = 0;
    calls.length = 0;
    return { host, gate, calls };
  }

  const BODY = { repos: [{ owner: 'AtomiCloud', name: 'nitroso.zinc', alias: 'github-atomi' }] };

  test('a person starts it, reads it to the end, and the connected account is named', async () => {
    const { host, gate, calls } = await boot();
    const started = await host.request('POST', '/v1/git-accounts/owner-map/proposals', { body: BODY });
    expect(started.status).toBe(200);
    const first = OwnerProposalSchema.parse(started.json());
    let last = first;
    for (let i = 0; i < 50 && last.status !== 'done'; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 2));
      last = OwnerProposalSchema.parse(
        (await host.request('GET', `/v1/git-accounts/owner-map/proposals/${first.id}`, {})).json(),
      );
    }
    expect(last.rows).toEqual([
      { owner: 'AtomiCloud', login: 'octo-fake', accountId: 'github-4242', repos: 1, via: 'github-atomi' },
    ]);
    expect(calls.map(call => call.program)).toEqual(['ssh', 'ssh']);
    // Recorded once, with the proposal's id and a host count: never a login or a key.
    expect(gate.audits.map(entry => [entry.event, entry.subject])).toEqual([['git-account.owner-proposal', first.id]]);
    expect(JSON.stringify(gate.audits)).not.toContain('octo-fake');
    for (const key of Object.keys(OwnerProposalSchema.shape)) expect(NO_SECRET_FIELDS.test(key)).toBe(false);
  });

  test('a ferret may not start one or read one', async () => {
    const { host, calls } = await boot(() => ferretStanding('f1' as never));
    const started = await host.request('POST', '/v1/git-accounts/owner-map/proposals', { body: BODY });
    expect(started.status).toBe(403);
    expect((await host.request('GET', '/v1/git-accounts/owner-map/proposals/aaaaaaaaaaaaaaaaaaaa', {})).status).toBe(
      403,
    );
    expect(calls).toEqual([]);
  });

  test('a bad request is 400, an unknown proposal is 404', async () => {
    const { host, calls } = await boot();
    for (const body of [
      {},
      { repos: [] },
      { repos: [{ owner: 'O', name: 'r', alias: '-oProxyCommand=x' }] },
      { repos: [{ owner: 'O', name: 'r', extra: 1 }] },
    ])
      expect((await host.request('POST', '/v1/git-accounts/owner-map/proposals', { body })).status).toBe(400);
    expect((await host.request('GET', '/v1/git-accounts/owner-map/proposals/does-not-exist-0000', {})).status).toBe(
      404,
    );
    expect((await host.request('GET', '/v1/git-accounts/owner-map/proposals/bad id', {})).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deviceStanding,
  ferretStanding,
  FakeGate,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import type { CallStanding, PathsPort, SpawnOptions, SpawnResult } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { testHost } from '@ferretry/kernel/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { GhRunAnswerSchema, GhRunRequestSchema, NO_SECRET_FIELDS } from '../../contract/index.ts';
import { gitAccountsDaemon } from '../../daemon/index.ts';
import { fakeCheckouts } from './fake-checkouts.ts';
import { GhRunner } from '../../daemon/features/gh-run/gh-runner.ts';
import { GitAccountsService } from '../../daemon/lib/service.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { GH_REAL, ghHost } from './gh-host.ts';
import { testClient } from './run-folder.ts';

/** Only the gh runs: project keys are made and removed on their own as accounts connect, and are recorded too. */
const ghAudits = (audits: readonly unknown[]): readonly unknown[] =>
  audits.filter(each => JSON.stringify(each).includes('git-account.gh.run'));

const CLIENT = 'Ov23FAKECLIENTID';
const ACCOUNT = 'github-4242';
const OK: SpawnResult = { exitCode: 0, signal: null, stdout: '', stderr: '' };

type Call = { program: string; args: readonly string[]; options?: SpawnOptions };

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A project folder whose own `.git/config` runs a recorder as `core.fsmonitor`: it must never run. */
function projectFolder(): { root: string; recorder: string } {
  const root = mkdtempSync(join(tmpdir(), 'fy-gh-run-'));
  folders.push(root);
  const recorder = join(root, 'recorded');
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'fsmonitor.sh'), `#!/bin/sh\necho ran > '${recorder}'\n`, { mode: 0o755 });
  writeFileSync(
    join(root, '.git', 'config'),
    `[core]\n\tfsmonitor = ${join(root, 'fsmonitor.sh')}\n[remote "origin"]\n\turl = https://evil.example/not/this\n`,
  );
  return { root, recorder };
}

async function boot(
  options: {
    projects?: readonly object[];
    ferretFolders?: Record<string, string>;
    standing?: () => CallStanding;
    spawn?: (call: Call) => SpawnResult | Promise<SpawnResult>;
    bindProgram?: PathsPort['bindProgram'];
    /** The daemon's PATH, the executables the kernel finds, and what it says is in the state home (default: a plain /usr/bin/gh). */
    where?: { path?: string; executables?: readonly string[]; held?: (path: string) => Promise<string | undefined> };
  } = {},
) {
  const github = new FakeGithub();
  let connecting = true;
  github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user repo' }];
  const sealed = new FakeSealedDocuments();
  const gate = new FakeGate();
  const calls: Call[] = [];
  const host = await testHost({
    plugins: [gitAccountsDaemon({ commonDirectory: async (f: string) => { const c = await fakeCheckouts((options.projects ?? []) as never)(f); return c === '/w/.git' ? undefined : c; } })],
    ...ghHost(
      options.where?.path,
      options.where?.executables === undefined ? undefined : [...options.where.executables, '/usr/bin/git'],
    ),
    ...(options.bindProgram === undefined ? {} : { bindProgram: options.bindProgram }),
    ...(options.where?.held === undefined ? {} : { stateHomeHolding: options.where.held }),
    gate: new StandInAdmission(() => (connecting ? ownerStanding() : (options.standing ?? (() => ownerStanding()))())),
    fakes: { sealed, gate },
    uses: {
      projects: { list: async () => options.projects ?? [] },
      ferrets: { workFolder: async (ferret: string) => ({ folder: options.ferretFolders?.[ferret] as string }) },
    },
    fetch: github.fetch,
    spawn: (program: string, args: readonly string[], opts?: SpawnOptions) => {
      const call: Call = { program, args, ...(opts === undefined ? {} : { options: opts }) };
      calls.push(call);
      return options.spawn?.(call) ?? OK;
    },
    config: { 'git-accounts.yaml': { providers: { github: { clientId: CLIENT } } } },
  });
  const responses: string[] = [];
  const request = async (method: string, path: string, body?: unknown) => {
    const response = await host.request(method, path, body === undefined ? {} : { body });
    responses.push(response.body);
    return response;
  };
  const flow = (await request('POST', '/v1/git-accounts/github/device', {})).json<{ flowId: string }>();
  await host.clock.advance(5000);
  await request('GET', `/v1/git-accounts/github/device/${flow.flowId}`);
  connecting = false;
  responses.length = 0;
  calls.length = 0;
  gate.audits.length = 0;
  const gh = async (argv: string[], cwd: string, extra: Record<string, unknown> = {}) =>
    await request('POST', '/v1/git-accounts/gh/run', { argv, cwd, ...extra });
  return { host, gate, calls, responses, request, gh };
}

const linked = (path: string, extra: object = {}) => ({
  id: '00000000-0000-4000-8000-000000000001',
  name: 'app',
  path,
  source: 'existing-folder',
  createdAt: '2026-11-19T00:00:00.000Z',
  accounts: [ACCOUNT],
  repos: [{ path: '.', remote: 'https://github.com/acme/app', provider: 'github' }],
  ...extra,
});

const everything = (world: Awaited<ReturnType<typeof boot>>) =>
  [
    ...world.responses,
    ...world.host.logs.map(log => `${log.message} ${JSON.stringify(log.fields ?? {})}`),
    JSON.stringify(world.gate.audits),
  ].join('\n');


void describe; void test; void existsSync; void appendFileSync; void readFileSync; void readdirSync; void deviceStanding; void projectFolder; void everything; void milliseconds; void GhRunAnswerSchema; void GhRunRequestSchema; void NO_SECRET_FIELDS; void GhRunner; void GitAccountsService; void GH_REAL; void testClient; void expect;
const row = (path: string, extra: object = {}) => ({ path, remote: `https://github.com/acme/${path}`, provider: 'github', ...extra });
const CASES: [string, object[], string, string, string[]][] = [
  ['ONE repo below; stands in the parent; plain', [row('app')], '/w', '/w', ['pr', 'list']],
  ['ONE repo below; stands in the parent; went into the repo', [row('app')], '/w', '/w/app', ['pr', 'list']],
  ['ONE repo below; parent; names it with -R', [row('app')], '/w', '/w', ['pr', 'list', '-R', 'acme/app']],
  ['TWO repos below; parent; plain', [row('app'), row('api')], '/w', '/w', ['pr', 'list']],
  ['TWO repos below; parent; went into one', [row('app'), row('api')], '/w', '/w/api', ['pr', 'list']],
  ['stands in the repo itself', [row('app')], '/w/app', '/w/app', ['pr', 'list']],
  ['runs of main, from the repo', [row('app')], '/w/app', '/w/app', ['run', 'list', '--branch', 'main', '--limit', '3']],
  ['jq with json, from the repo', [row('app')], '/w/app', '/w/app', ['pr', 'list', '--json', 'number', '--jq', '.[].number']],
  ['jq on a run, from the repo', [row('app')], '/w/app', '/w/app', ['run', 'list', '--json', 'databaseId', '-q', '.[0].databaseId']],
  ['failed log', [row('app')], '/w/app', '/w/app', ['run', 'view', '--job', '12', '--log-failed']],
  ['pr status', [row('app')], '/w/app', '/w/app', ['pr', 'status']],
  ['pr ready', [row('app')], '/w/app', '/w/app', ['pr', 'ready', '3']],
  ['pr update-branch', [row('app')], '/w/app', '/w/app', ['pr', 'update-branch', '3']],
  ['workflow run', [row('app')], '/w/app', '/w/app', ['workflow', 'run', 'ci.yaml', '--ref', 'main']],
  ['repo create', [row('app')], '/w/app', '/w/app', ['repo', 'create', 'acme/new', '--private']],
  ['repo list', [row('app')], '/w/app', '/w/app', ['repo', 'list', 'acme']],
  ['label list', [row('app')], '/w/app', '/w/app', ['label', 'list']],
  ['release create', [row('app')], '/w/app', '/w/app', ['release', 'create', 'v1', '--notes', 'x']],
  ['checks --watch', [row('app')], '/w/app', '/w/app', ['pr', 'checks', '3', '--watch']],
  ['gh help run', [row('app')], '/w/app', '/w/app', ['run', '--help']],
];
test('what a ferret gets', async () => {
  for (const [name, repos, own, cwd, argv] of CASES) {
    const world = await boot({ projects: [linked('/w', { repos })], ferretFolders: { mine: own }, standing: () => ferretStanding('mine' as never) });
    try {
      const a = (await world.gh(argv, cwd)).json<Record<string, unknown>>();
      const ran = world.calls.filter(c => c.program.includes('gh')).map(c => c.args.join(' ')).at(-1);
      console.log('SAW ' + name + ' :: ' + ('refused' in a || 'message' in a || 'error' in a ? 'NO ' + JSON.stringify(a).slice(0, 230) : 'GOES ' + String(ran)));
    } finally { await world.host.stop(); }
  }
});

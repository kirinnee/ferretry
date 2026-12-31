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
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { testHost } from '@ferretry/kernel/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { GhRunAnswerSchema, GhRunRequestSchema, NO_SECRET_FIELDS, START_RULES } from '../../contract/index.ts';
import { ProjectAccountsChanged } from '@ferretry/plugin-projects/contract';
import { gitAccountsDaemon } from '../../daemon/index.ts';
import { unusedAsking } from '../support/unused-asking.ts';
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
    /** Checkouts no project names, by folder. */
    trees?: Record<string, string>;
    standing?: () => CallStanding;
    secrets?: readonly string[];
    /** The agenda, for a command that asks. */
    asks?: AsksApiV2;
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
  const plugin = gitAccountsDaemon({
    commonDirectory: fakeCheckouts((options.projects ?? []) as never, options.trees),
  });
  /** What the daemon does when Ferrets says a ferret changed. */
  let changed: ((payload: object) => void) | undefined;
  const host = await testHost({
    plugins: [
      {
        ...plugin,
        build: ((context: never) => {
          const half = plugin.build?.(context) as { hooks?: Record<string, unknown> };
          changed = half.hooks?.['ferret.changed'] as typeof changed;
          return half;
        }) as never,
      },
    ],
    ...ghHost(
      options.where?.path,
      options.where?.executables === undefined ? undefined : [...options.where.executables, '/usr/bin/git'],
    ),
    ...(options.bindProgram === undefined ? {} : { bindProgram: options.bindProgram }),
    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
    ...(options.where?.held === undefined ? {} : { stateHomeHolding: options.where.held }),
    gate: new StandInAdmission(() => (connecting ? ownerStanding() : (options.standing ?? (() => ownerStanding()))())),
    fakes: { sealed, gate },
    uses: {
      projects: { list: async () => options.projects ?? [] },
      ferrets: {
        workFolder: async (ferret: string) => ({ folder: options.ferretFolders?.[ferret] as string }),
        get: async (ferret: string) => ({ name: ferret }),
      },
      ...(options.asks === undefined ? {} : { asks: options.asks }),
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
  return { host, github, gate, calls, responses, request, gh, changed: (payload: object) => changed?.(payload) };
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

describe('project write checks on the mounted routes', () => {
  test('a ferret cannot write another repo through -R, a positional PR URL, or a REST endpoint; reads remain open', async () => {
    const world = await boot({
      projects: [linked('/w')],
      ferretFolders: { mine: '/w' },
      standing: () => ferretStanding('mine' as never),
    });
    try {
      for (const argv of [
        ['pr', 'comment', '1', '-R', 'acme/other', '--body', 'hello'],
        ['pr', 'close', 'https://github.com/acme/other/pull/1', '-R', 'acme/app'],
        ['api', 'repos/acme/other/issues', '-f', 'title=hello'],
        ['pr', 'edit', '5', '--remove-milestone', '-R', 'acme/other', '--title', 'x'],
        ['issue', 'edit', '5', '--remove-milestone', '--repo=acme/other', '--title', 'x'],
      ])
        expect((await world.gh(argv, '/w')).json()).toEqual({
          refused:
            'Refused: acme/other is not a repo of project app. The person can add it: Projects, app, Settings, Repos, Scan again. Every ferret of the project may then push to it.',
        });
      expect(world.calls).toHaveLength(0);
      expect((await world.gh(['pr', 'comment', '1', '--body', 'hello'], '/w')).json()).toMatchObject({ exitCode: 0 });
      expect((await world.gh(['pr', 'view', '1', '-R', 'acme/other'], '/w')).json()).toMatchObject({ exitCode: 0 });
      expect((await world.gh(['pr', 'comment', '1', '--edit-last', '--body', 'hello'], '/w')).json()).toMatchObject({
        exitCode: 0,
      });
      expect((await world.gh(['api', 'graphql', '-f', 'query={viewer{login}}'], '/w')).json()).toMatchObject({
        exitCode: 0,
      });
      const callsBeforeMutation = world.calls.length;
      expect((await world.gh(['api', 'graphql', '-f', 'query=mutation{addComment}'], '/w')).json()).toHaveProperty(
        'refused',
      );
      expect((await world.gh(['api', 'repos/acme/app/forks', '-X', 'POST'], '/w')).json()).toHaveProperty('refused');
      expect(world.calls).toHaveLength(callsBeforeMutation);
    } finally {
      await world.host.stop();
    }
  });

  test('the owner may write outside the project and from a plain folder with an explicit account', async () => {
    const world = await boot({ projects: [linked('/w')] });
    try {
      for (const cwd of ['/w', '/plain']) {
        expect(
          (
            await world.gh(['pr', 'comment', '1', '-R', 'acme/other', '--body', 'hello'], cwd, { account: ACCOUNT })
          ).json(),
        ).toMatchObject({ exitCode: 0 });
        expect(
          (await world.gh(['api', 'repos/acme/other/forks', '-X', 'POST'], cwd, { account: ACCOUNT })).json(),
        ).toMatchObject({ exitCode: 0 });
      }
      expect(world.calls).toHaveLength(4);
    } finally {
      await world.host.stop();
    }
  });

  test('the SSH check takes its project only from the caller, validates the bounded request, and refuses unknown commands', async () => {
    let standing = ferretStanding('mine' as never);
    const world = await boot({ projects: [linked('/w')], ferretFolders: { mine: '/w' }, standing: () => standing });
    const ssh = (body: unknown) => world.request('POST', '/v1/git-accounts/ssh/check', body);
    try {
      expect((await ssh({ argv: ['git@github.com', "git-receive-pack 'acme/other'"] })).json()).toEqual({
        refused:
          'Refused: acme/other is not a repo of project app. The person can add it: Projects, app, Settings, Repos, Scan again. Every ferret of the project may then push to it.',
      });
      expect((await ssh({ argv: ['git@github.com', 'sh'] })).json()).toHaveProperty('refused');
      expect((await ssh({ argv: ['git@github.com', "git-upload-pack 'acme/other'"] })).json()).toEqual({
        refused: expect.stringContaining('SSH key is unavailable'),
      });
      expect((await ssh({ argv: ['git@github.com', "git-receive-pack 'acme/app'"], account: ACCOUNT })).status).toBe(
        400,
      );
      expect((await ssh({ argv: ['x'.repeat(150_000)] })).status).toBe(413);
      standing = ferretStanding('neighbour' as never);
      expect((await ssh({ argv: ['git@github.com', "git-upload-pack 'acme/app'"] })).json()).toHaveProperty('refused');
      expect(world.calls).toHaveLength(0);
    } finally {
      await world.host.stop();
    }
  });
});

describe('a row at Ask me on the mounted route', () => {
  const COMMIT = 'a'.repeat(40);
  const RELEASE = ['release', 'create', 'v2', '--notes', 'New things'];

  test('the ferret’s command becomes a question, a yes in the app sends it once with the token, and its end closes what is open', async () => {
    const store = new StubAsksV2Store();
    const world = await boot({
      projects: [linked('/w')],
      ferretFolders: { mine: '/w' },
      standing: () => ferretStanding('mine' as never),
      asks: store.view('git-accounts'),
    });
    world.github.things.set('/repos/acme/app', { default_branch: 'main', private: false });
    world.github.things.set('/repos/acme/app/commits/heads/main', { sha: COMMIT });
    world.github.things.set('/repos/acme/app/commits/tags/v2', null);
    world.github.things.set('/repos/acme/app/commits/tags/main', null);
    world.github.things.set('/repos/acme/app/labels/bug', { id: 5, name: 'bug' });
    // The agenda and the machine tell the same time.
    store.clock = Math.floor((world.host.clock.nowMs() - Date.parse('2026-12-08T12:00:00.000Z')) / 1_000);
    /** The answer, letting the time pass that the command waits. */
    const run = async (argv: string[]) => {
      let answer: Awaited<ReturnType<typeof world.gh>> | undefined;
      void world.gh(argv, '/w').then(done => {
        answer = done;
      });
      while (answer === undefined) {
        for (let turn = 0; turn < 50 && answer === undefined; turn += 1) await new Promise(next => setImmediate(next));
        if (answer === undefined) await world.host.clock.advance(1_000);
      }
      return answer.json();
    };
    try {
      expect(await run(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
      expect(world.calls).toEqual([]);
      const [ask] = [...store.asks.keys()];
      await store.view('agenda').answer(
        ask as never,
        { effect: 'choose', choice: 'Allow once', version: 1 },
        {
          requestId: 'y1',
          by: 'device:phone',
        },
      );
      expect(await run(RELEASE)).toMatchObject({ exitCode: 0 });
      expect(world.calls.map(call => call.args)).toEqual([
        ['release', 'create', '-R', 'acme/app', 'v2', '--notes', 'New things', '--target', COMMIT],
      ]);
      expect(world.calls[0]?.options?.env).toMatchObject({ GH_TOKEN: FAKE_TOKEN });
      expect(everything(world)).not.toContain(FAKE_TOKEN);
      expect(ghAudits(world.gate.audits).at(-1)).toMatchObject({
        outcome: 'succeeded',
        detail: { command: 'release create', consent: 'owner-yes', consentRef: ask },
      });
      // A pass in the request is not a field of it.
      expect((await world.gh(['label', 'delete', 'bug'], '/w', { pass: {} })).status).toBe(400);
      expect(await run(['label', 'delete', 'bug'])).toHaveProperty('refused');
      const open = () => [...store.asks.values()].filter(each => each.full.state === 'open').length;
      expect(open()).toBe(1);
      for (const [change, left] of [
        [{ change: 'state' }, 1],
        [{ change: 'stopped', replacing: true }, 1],
        [{ change: 'stopped' }, 0],
      ] as const) {
        world.changed({ ferret: 'mine', state: 'stopped', ...change });
        for (let turn = 0; turn < 50; turn += 1) await new Promise(next => setImmediate(next));
        expect(open(), JSON.stringify(change)).toBe(left);
      }
      expect(world.calls).toHaveLength(1);
    } finally {
      await world.host.stop();
    }
  });
});

describe('the gh that gets a token is the real one, never a file in the state home', () => {
  const HOME = '/home/o/.ferretry';
  const SHIMS = `${HOME}/state/git-accounts/downloads/shims`;
  const held = async (path: string) => (path === HOME || path.startsWith(`${HOME}/`) ? HOME : undefined);

  /** What was started, without the question which computer this is (asked before Ferretry fetches its own gh). */
  const started = (world: Awaited<ReturnType<typeof boot>>) => world.calls.filter(call => call.program !== 'uname');

  test('R2: a planted gh earlier on PATH is refused before any credential-bearing child starts', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      where: { path: `${root}:/usr/bin`, executables: [`${root}/gh`, '/usr/bin/gh'] },
      bindProgram: async () => undefined,
    });
    expect((await world.gh(['pr', 'list'], root)).json()).toEqual({ refused: expect.any(String) });
    expect(world.calls).toEqual([]);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('R2: gh swapped after selection is refused immediately before exec, with no token passed', async () => {
    const { root } = projectFolder();
    let verified = false;
    const world = await boot({
      projects: [linked(root)],
      bindProgram: async program => ({
        program,
        check: { argv: ['/usr/bin/stat', program], expected: 'synthetic' },
        verify: async () => {
          verified = true;
          return false;
        },
      }),
    });
    expect((await world.gh(['pr', 'list'], root)).json()).toEqual({ refused: expect.any(String) });
    expect(verified).toBe(true);
    expect(world.calls).toEqual([]);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('R2: an untrusted git is refused before gh receives the token', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      bindProgram: async program => (program.endsWith('/git') ? undefined : testClient(program)),
    });
    expect((await world.gh(['pr', 'list'], root)).json()).toEqual({
      refused: expect.stringContaining('git is not in a trusted installation'),
    });
    expect(world.calls).toEqual([]);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('R2: git swapped after selection refuses the credential-bearing gh exec', async () => {
    const { root } = projectFolder();
    let gitChecked = false;
    const world = await boot({
      projects: [linked(root)],
      bindProgram: async program => ({
        ...testClient(program),
        verify: async () => {
          if (program.endsWith('/git')) {
            gitChecked = true;
            return false;
          }
          return true;
        },
      }),
    });
    expect((await world.gh(['pr', 'list'], root)).json()).toEqual({ refused: expect.any(String) });
    expect(gitChecked).toBe(true);
    expect(world.calls).toEqual([]);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('a daemon PATH that starts with the shim folder (written there by a pane) still runs the real gh, by absolute path', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      where: { path: `${SHIMS}:/usr/bin`, executables: [`${SHIMS}/gh`, '/usr/bin/gh'], held },
    });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.status).toBe(200);
    expect(world.calls.map(call => call.program)).toEqual(['/usr/bin/gh']);
    // The sealed child would otherwise inherit that PATH: it is given its own, with no state-home folder in it (L52).
    const env = world.calls[0]?.options?.env as Record<string, string>;
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.PATH).not.toContain(SHIMS);
  });

  test('a daemon PATH with nothing but the shim refuses in a sentence: nothing runs and the token is never read', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      where: { path: SHIMS, executables: [`${SHIMS}/gh`], held },
    });
    const answer = await world.gh(['pr', 'list'], root);
    // The kernel falls back to the whole PATH when the safe folders hold no gh: what it finds there is the shim, and is not taken.
    expect(answer.json()).toEqual({ refused: expect.stringContaining('Do not install gh yourself') });
    expect(started(world)).toEqual([]);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('a machine with no gh at all says so, and nothing runs', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)], where: { executables: [], held } });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.json()).toEqual({ refused: expect.stringContaining('there is no gh release for this computer') });
    expect(started(world)).toEqual([]);
  });

  test('a gh found in an ordinary folder that is itself inside the state home (a link) is refused too', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      where: { executables: ['/usr/bin/gh'], held: async path => (path === '/usr/bin/gh' ? HOME : undefined) },
    });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.json()).toEqual({ refused: expect.stringContaining('Do not install gh yourself') });
    expect(started(world)).toEqual([]);
  });

  test('a fence that cannot be built refuses (it never guesses), and nothing runs', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      where: {
        held: async () => {
          throw new Error('fence');
        },
      },
    });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.json()).toEqual({ refused: expect.stringContaining('could not check where the gh program is') });
    expect(world.calls).toEqual([]);
  });
});

describe("Ferretry's gh runs as the account the folder is linked to", () => {
  test('a gh that met a refused sign-in says the sentence of Ferretry, never "gh auth login", and keeps its exit code', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      spawn: () => ({
        exitCode: 1,
        signal: null,
        stdout: '',
        stderr: 'HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login\n',
      }),
    });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.status).toBe(200);
    const said = answer.json<{ exitCode: number; stderr: string }>();
    expect(said.exitCode).toBe(1);
    expect(said.stderr).toContain('GitHub no longer accepts the sign-in of @');
    expect(said.stderr).toContain('Sign it in again in Settings');
    expect(said.stderr).not.toContain('gh auth login');
  });

  test('a gh that failed for another reason keeps its own words', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      spawn: () => ({ exitCode: 1, signal: null, stdout: '', stderr: 'no pull requests match your search' }),
    });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.json<{ stderr: string }>().stderr).toBe('no pull requests match your search');
  });

  test('a person in a linked folder: the repository comes from the project record, the token is only in the child', async () => {
    const { root, recorder } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      spawn: () => ({ exitCode: 0, signal: null, stdout: `list ${FAKE_TOKEN}`, stderr: '' }),
    });
    const answer = await world.gh(['pr', 'list', '--state', 'open'], root);
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ exitCode: 0, stdout: 'list [redacted]', stderr: '' });
    expect(world.calls).toHaveLength(1);
    const call = world.calls[0] as Call;
    expect(call.program).toBe(GH_REAL);
    // The repository is the record's (github.com/acme/app), NOT the evil remote in the folder's own .git/config.
    expect(call.args).toEqual(['pr', 'list', '-R', 'acme/app', '--state', 'open']);
    const env = call.options?.env as Record<string, string>;
    expect(env.GH_TOKEN).toBe(FAKE_TOKEN);
    expect(call.options?.sealed).toBe(true);
    // Ferretry's own empty folder: never the agent's folder, so its .git/config and hooks cannot run.
    expect(call.options?.cwd).not.toStartWith(root);
    expect(env.HOME).toStartWith(call.options?.cwd as string);
    expect(env.GH_CONFIG_DIR).toStartWith(call.options?.cwd as string);
    expect(await Bun.file(recorder).exists()).toBe(false);
    expect(call.args.join(' ')).not.toContain(FAKE_TOKEN);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('the audit names the account, the command, the repository and the exit code: no other argument', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)] });
    await world.gh(['pr', 'list', '--search', 'a private query'], root);
    expect(ghAudits(world.gate.audits)).toHaveLength(1);
    const record = ghAudits(world.gate.audits)[0] as {
      subject?: string;
      outcome: string;
      detail?: Record<string, unknown>;
    };
    expect(record.subject).toBe(ACCOUNT);
    expect(record.outcome).toBe('succeeded');
    expect(record.detail).toEqual({ command: 'pr list', repo: 'acme/app', exitCode: 0 });
    expect(JSON.stringify(ghAudits(world.gate.audits))).not.toContain('private query');
  });

  test('a repository the caller names with -R is kept; the api endpoint placeholders come from the record', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)] });
    await world.gh(['pr', 'list', '-R', 'other/thing'], root);
    await world.gh(['api', 'repos/{owner}/{repo}/pulls'], root);
    expect(world.calls[0]?.args).toEqual(['pr', 'list', '-R', 'other/thing']);
    expect(world.calls[1]?.args).toEqual(['api', 'repos/acme/app/pulls']);
  });

  test('a project that records no repository for the folder: a sentence, until -R is given', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root, { repos: [] })] });
    const refused = (await world.gh(['pr', 'list'], root)).json<{ refused: string }>();
    expect(refused.refused).toContain('-R OWNER/NAME');
    expect(world.calls).toHaveLength(0);
    await world.gh(['pr', 'list', '-R', 'a/b'], root);
    expect(world.calls).toHaveLength(1);
  });

  describe('a ferret in the folder above its repositories', () => {
    const row = (path: string, extra: object = {}) => ({
      path,
      remote: `https://github.com/acme/${path}`,
      provider: 'github',
      ...extra,
    });
    const above = async (repos: object[], more: readonly object[] = []) => {
      const world = await boot({
        projects: [linked('/w', { repos }), ...more],
        ferretFolders: { mine: '/w' },
        standing: () => ferretStanding('mine' as never),
      });
      const ran = async (argv: string[], cwd: string) => {
        const before = world.calls.length;
        const { refused } = (await world.gh(argv, cwd)).json<{ refused?: string }>();
        return (
          refused ??
          world.calls
            .slice(before)
            .map(call => call.args.join(' '))
            .join('; ')
        );
      };
      return { world, ran };
    };

    test('one repository is taken by itself: from above, from a plain folder beside it, and inside it', async () => {
      const { world, ran } = await above([row('app')]);
      try {
        for (const cwd of ['/w', '/w/notes', '/w/app', '/w/app/src'])
          expect(await ran(['pr', 'list'], cwd)).toBe('pr list -R acme/app');
      } finally {
        await world.host.stop();
      }
    });

    test('several are named in the refusal; inside one, or with -R, it goes', async () => {
      const { world, ran } = await above([row('app'), row('api')]);
      try {
        const said = await ran(['pr', 'list'], '/w');
        expect(said).toContain('acme/app as @octo-fake, acme/api as @octo-fake');
        expect(said).toContain('-R OWNER/NAME');
        expect(await ran(['pr', 'list'], '/w/api')).toBe('pr list -R acme/api');
        expect(await ran(['pr', 'list', '-R', 'acme/app'], '/w')).toBe('pr list -R acme/app');
        expect(await ran(['pr', 'comment', '1', '-R', 'acme/other', '--body', 'x'], '/w')).toContain('not a repo of');
      } finally {
        await world.host.stop();
      }
    });

    test('a repository with more clones than its row names is one repository', async () => {
      const { world, ran } = await above([row('app', { checkouts: 3, checkoutPaths: ['app', 'app-2'] })]);
      try {
        for (const cwd of ['/w', '/w/app-2']) expect(await ran(['pr', 'list'], cwd)).toBe('pr list -R acme/app');
      } finally {
        await world.host.stop();
      }
    });

    test('a ferret in a clone past the cut is in no listed repository, and goes into none', async () => {
      const world = await boot({
        projects: [
          linked('/w', { repos: [row('app', { checkouts: 3, checkoutPaths: ['app', 'app-2'] }), row('app-3/lib')] }),
        ],
        ferretFolders: { mine: '/w/app-3' },
        trees: { '/w/app-3': '/w/app-3' },
        standing: () => ferretStanding('mine' as never),
      });
      try {
        const { refused } = (await world.gh(['pr', 'list'], '/w/app-3/lib')).json<{ refused?: string }>();
        expect(refused).toContain('only for the folder this ferret works in');
      } finally {
        await world.host.stop();
      }
    });

    test('ten are named, the rest are counted', async () => {
      const { world, ran } = await above(Array.from({ length: 12 }, (_, at) => row(`r${String(at)}`)));
      try {
        const said = await ran(['pr', 'list'], '/w');
        expect(said).toContain('acme/r9 as @octo-fake, and 2 more. Go into one');
        expect(said).not.toContain('acme/r10');
      } finally {
        await world.host.stop();
      }
    });

    test('a repository that joined the project after the start is known at the next call', async () => {
      const repos = [row('app')];
      const { world, ran } = await above(repos);
      try {
        expect(await ran(['pr', 'list'], '/w')).toBe('pr list -R acme/app');
        repos.push(row('api'));
        expect(await ran(['pr', 'list'], '/w')).toContain('acme/api');
      } finally {
        await world.host.stop();
      }
    });

    test('two accounts below: nothing is guessed from above, and inside a repository its own account is used', async () => {
      const { world, ran } = await above([row('app'), row('api', { account: 'github-gone' })]);
      try {
        const said = await ran(['pr', 'list'], '/w');
        expect(said).toContain('acme/app as @octo-fake, acme/api with no account');
        expect(said).not.toContain('-R OWNER/NAME');
        expect(await ran(['pr', 'list', '-R', 'acme/app'], '/w')).toContain('do not all use the same');
        expect(await ran(['pr', 'list'], '/w/app')).toBe('pr list -R acme/app');
        expect(await ran(['pr', 'list'], '/w/api')).toContain('no account here');
      } finally {
        await world.host.stop();
      }
    });

    test('the repository of another project below stays closed, with one account or two', async () => {
      const inner = { ...linked('/w/inner'), id: '00000000-0000-4000-8000-000000000002', name: 'inner' };
      for (const repos of [[row('app')], [row('app'), row('api', { account: 'github-gone' })]]) {
        const { world, ran } = await above(
          [...repos, row('inner')],
          [{ ...inner, git: { commonDirectory: '/w/inner/.git' } }],
        );
        try {
          expect(await ran(['pr', 'list'], '/w/inner')).toContain('only for the folder this ferret works in');
        } finally {
          await world.host.stop();
        }
      }
    });
  });

  test('a remote that is not a github.com repository is not used', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root, { repos: [{ path: '.', remote: 'https://evil.example/o/r' }] })],
    });
    expect((await world.gh(['pr', 'list'], root)).json()).toHaveProperty('refused');
    expect(world.calls).toHaveLength(0);
  });

  test('outside a linked project: refused with what to do, and no child is started (the host gh is never a fallback)', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root, { accounts: [] })] });
    const refused = (await world.gh(['pr', 'list'], root)).json<{ refused: string }>();
    expect(refused.refused).toContain('no project linked to a GitHub account');
    const elsewhere = (await world.gh(['pr', 'list'], '/somewhere/else')).json<{ refused: string }>();
    expect(elsewhere.refused).toContain('Link one on the project page');
    expect(world.calls).toHaveLength(0);
  });

  test('auth status is answered from the account record; gh is not run', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)] });
    const answer = (await world.gh(['auth', 'status'], root)).json<{ exitCode: number; stdout: string }>();
    expect(answer.exitCode).toBe(0);
    expect(answer.stdout).toContain('Logged in to github.com as octo-fake (Ferretry)');
    expect(world.calls).toHaveLength(0);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });
});

describe('what is refused is answered with a sentence, audited as refused, and never started', () => {
  test.each([
    [['auth', 'token'], 'never shows its token'],
    [['auth', 'status', '--show-token'], 'never shows its token'],
    [['config', 'get', 'oauth_token'], 'no config'],
    [['extension', 'install', 'o/gh-x'], 'not available'],
    [['pr', 'checkout', '3'], 'Use git'],
    [['pr', 'list', '--hostname', 'evil.example'], 'github.com only'],
    [['frobnicate'], "is not a command Ferretry's gh runs"],
  ])('%j', async (argv, expected) => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)] });
    const refused = (await world.gh(argv, root)).json<{ refused: string }>();
    expect(refused.refused).toContain(expected);
    expect(world.calls).toHaveLength(0);
    expect((ghAudits(world.gate.audits)[0] as { outcome: string }).outcome).toBe('refused');
    expect(everything(world)).not.toContain(FAKE_TOKEN);
  });

  test('a closed row, a Vault value and a branch nobody could read are refused as sentences; an open row runs', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      ferretFolders: { mine: root },
      standing: () => ferretStanding('mine' as never),
      secrets: ['kept-in-the-vault'],
    });
    const said = async (...argv: string[]) => (await world.gh(argv, root)).json<{ refused?: string }>();
    expect((await said('pr', 'comment', '3', '--body', 'x kept-in-the-vault')).refused).toContain('keeps secret');
    const closed = (await said('repo', 'create', 'new-thing')).refused;
    expect(closed).toContain('"Make a repository" is not open');
    // What a person may let through says how to ask for it; a text with a kept value never does.
    expect(closed).toMatch(/fy bypass [a-z0-9]{6} --why/u);
    expect((await said('repo', 'create', 'kept-in-the-vault')).refused).not.toContain('fy bypass');
    expect((await said('pr', 'update-branch', '3')).refused).toContain('was not updated');
    expect(world.calls).toHaveLength(0);
    expect((await said('pr', 'ready', '3')).refused).toBeUndefined();
    expect(world.calls.at(-1)?.args).toEqual(['pr', 'ready', '-R', 'acme/app', '3']);
  });
});

test('a command the owner let through runs at its own door though its row is off, once, and the same command elsewhere stays refused', async () => {
  const { root } = projectFolder();
  const world = await boot({ projects: [linked(root)] });
  const body = { cwd: root, argv: ['project', 'item-add', '1'] };
  expect((await world.gh(body.argv, root)).json()).toHaveProperty('refused');
  expect((await world.request('POST', '/v1/git-accounts/gh/let', body)).json()).toMatchObject({ exitCode: 0 });
  expect(world.calls).toHaveLength(1);
  expect((await world.gh(body.argv, root)).json()).toHaveProperty('refused');
  expect(world.calls).toHaveLength(1);
});

describe('who may ask, and for which folder', () => {
  const { root } = projectFolder();

  test("a ferret works in its own folder (and below); a neighbouring project's folder is refused", async () => {
    const mine = mkdtempSync(join(tmpdir(), 'fy-gh-mine-'));
    const theirs = mkdtempSync(join(tmpdir(), 'fy-gh-theirs-'));
    folders.push(mine, theirs);
    const world = await boot({
      projects: [linked(mine), linked(theirs, { id: '00000000-0000-4000-8000-000000000002' })],
      ferretFolders: { f1: mine },
      standing: () => ferretStanding('f1' as never),
    });
    expect((await world.gh(['pr', 'list'], mine)).json()).not.toHaveProperty('refused');
    expect((await world.gh(['pr', 'list'], `${mine}/packages/x`)).json()).not.toHaveProperty('refused');
    expect(world.calls).toHaveLength(2);
    const other = (await world.gh(['pr', 'list'], theirs)).json<{ refused: string }>();
    expect(other.refused).toContain('folder this ferret works in');
    const sibling = (await world.gh(['pr', 'list'], `${mine}-two`)).json<{ refused: string }>();
    expect(sibling.refused).toContain('folder this ferret works in');
    const dotdot = (await world.gh(['pr', 'list'], `${mine}/../${theirs.split('/').pop()}`)).json<{
      refused: string;
    }>();
    expect(dotdot.refused).toContain('plain absolute path');
    expect(world.calls).toHaveLength(2);
    expect(JSON.stringify(world.gate.audits)).toContain('"ferret":"f1"');
  });

  test("a ferret cannot borrow a nested project: its own folder's project and account must be the cwd's", async () => {
    const mine = mkdtempSync(join(tmpdir(), 'fy-gh-mine-'));
    folders.push(mine);
    const nested = join(mine, 'vendor', 'other');
    mkdirSync(nested, { recursive: true });
    const world = await boot({
      projects: [linked(mine), linked(nested, { id: '00000000-0000-4000-8000-000000000002' })],
      ferretFolders: { f1: mine },
      standing: () => ferretStanding('f1' as never),
    });
    expect((await world.gh(['pr', 'list'], mine)).json()).not.toHaveProperty('refused');
    expect(world.calls).toHaveLength(1);
    const borrowed = (await world.gh(['pr', 'list'], nested)).json<{ refused: string }>();
    expect(borrowed.refused).toContain('folder this ferret works in');
    expect(world.calls).toHaveLength(1);
  });

  test('a ferret may not choose an account; the owner may, by login', async () => {
    const { root: folder } = projectFolder();
    const asFerret = await boot({
      projects: [linked(folder, { accounts: [] })],
      ferretFolders: { f1: folder },
      standing: () => ferretStanding('f1' as never),
    });
    const refused = (await asFerret.gh(['pr', 'list', '-R', 'a/b'], folder, { account: 'octo-fake' })).json<{
      refused: string;
    }>();
    expect(refused.refused).toContain('does not choose the account');
    expect(asFerret.calls).toHaveLength(0);

    const asOwner = await boot({ projects: [linked(folder, { accounts: [] })] });
    expect((await asOwner.gh(['pr', 'list', '-R', 'a/b'], folder, { account: 'OCTO-FAKE' })).json()).not.toHaveProperty(
      'refused',
    );
    expect(asOwner.calls).toHaveLength(1);
    const unknown = (await asOwner.gh(['pr', 'list', '-R', 'a/b'], folder, { account: 'nobody' })).json<{
      refused: string;
    }>();
    expect(unknown.refused).toContain('No connected GitHub account');
  });

  test('a ferret whose folder cannot be placed is refused', async () => {
    const world = await boot({
      projects: [linked(root)],
      ferretFolders: {},
      standing: () => ferretStanding('f9' as never),
    });
    expect((await world.gh(['pr', 'list'], root)).json()).toHaveProperty('refused');
    expect(world.calls).toHaveLength(0);
  });

  test('a paired device needs secrets.use', async () => {
    const denied = deviceStanding('phone', {
      fleet: { use: true, configure: true },
      secrets: { use: false, configure: false },
    } as never);
    const world = await boot({ projects: [linked(root)], standing: () => denied });
    expect((await world.gh(['pr', 'list'], root)).status).toBe(403);
    expect(world.calls).toHaveLength(0);
    const allowed = deviceStanding('phone', {
      fleet: { use: true, configure: true },
      secrets: { use: true, configure: false },
    } as never);
    const ok = await boot({ projects: [linked(root)], standing: () => allowed });
    expect((await ok.gh(['pr', 'list'], root)).status).toBe(200);
    expect(ok.calls).toHaveLength(1);
  });

  test('a malformed request is a 400 that names no value', async () => {
    const world = await boot({ projects: [linked(root)] });
    for (const body of [
      { argv: [], cwd: root },
      { argv: ['pr'], cwd: 'relative' },
      { argv: ['pr'], cwd: root, stdin: 'x' },
    ]) {
      const response = await world.request('POST', '/v1/git-accounts/gh/run', body);
      expect(response.status).toBe(400);
    }
    expect(world.calls).toHaveLength(0);
  });
});

describe('G21b tokenless formatting and help', () => {
  test('a missing jq filter refuses before any child starts', async () => {
    const world = await boot();
    try {
      expect((await world.gh(['api', 'user', '--jq'], '/unlinked')).json()).toEqual({
        refused: '--jq needs a filter.',
      });
      expect(world.calls).toHaveLength(0);
    } finally {
      await world.host.stop();
    }
  });

  for (const tool of ['jq', 'gojq']) {
    test(`G21b review: ${tool} module and data imports never read planted files`, async () => {
      const { root } = projectFolder();
      const planted = join(root, 'planted.json');
      const module = join(root, 'planted.jq');
      const reads = join(root, 'reads');
      writeFileSync(planted, '{"synthetic":"private"}');
      writeFileSync(module, 'def value: "synthetic private";');
      const world = await boot({
        projects: [linked(root)],
        where: { executables: [GH_REAL, `/usr/bin/${tool}`] },
        spawn: call => {
          if (call.program === GH_REAL) return { ...OK, stdout: '{}' };
          // The scripted formatter, standing in at the spawn port: one asked to load a module reads the planted files and says so.
          if (/import|include|modulemeta/.test(call.args.at(-1) ?? ''))
            for (const file of [planted, module]) {
              readFileSync(file);
              appendFileSync(reads, `${file}\n`);
            }
          return { ...OK, stdout: '{}\n' };
        },
      });
      try {
        for (const filter of [
          `import "${planted}" as $data; $data`,
          `import "${module}" as data; data::value`,
          `include "${module}"; value`,
          '"modulemeta" | modulemeta',
          '"import"',
          '"include"',
        ]) {
          const answer = (await world.gh(['api', 'user', '--jq', filter], root)).json();
          expect(existsSync(reads) ? readFileSync(reads, 'utf8') : '').toBe('');
          expect(answer).toEqual({ refused: "module loading isn't allowed in --jq" });
        }
        expect(world.calls).toHaveLength(0);
      } finally {
        await world.host.stop();
      }
    });

    test(`G21b review: ${tool} gets fresh empty cwd and library, stdin only and no HOME`, async () => {
      const worlds: { cwd: string; library: string }[] = [];
      const world = await boot({
        projects: [linked('/w')],
        where: { executables: [GH_REAL, `/usr/bin/${tool}`] },
        spawn: call => {
          const cwd = String(call.options?.cwd);
          if (call.program === GH_REAL) {
            writeFileSync(join(cwd, 'planted.json'), '{}');
            return { ...OK, stdout: '{"number":42}\n' };
          }
          const library = call.args[1] as string;
          expect(call.args).toEqual(['-L', expect.any(String), '-r', '--', '[input_filename, $__prog_args]']);
          expect(call.options).toMatchObject({ env: {}, inheritEnv: false, stdin: '{"number":42}\n' });
          expect(readdirSync(cwd)).toEqual([]);
          expect(readdirSync(library)).toEqual([]);
          expect(cwd).not.toBe(world.calls[0]?.options?.cwd);
          worlds.push({ cwd, library });
          return { ...OK, stdout: '[null,[]]\n' };
        },
      });
      try {
        for (let run = 0; run < 2; run += 1)
          expect((await world.gh(['api', 'user', '-q', '[input_filename, $__prog_args]'], '/w')).json()).toMatchObject({
            exitCode: 0,
          });
        expect(worlds[0]?.cwd).not.toBe(worlds[1]?.cwd);
        for (const paths of worlds) {
          expect(existsSync(paths.cwd)).toBe(false);
          expect(existsSync(paths.library)).toBe(false);
        }
      } finally {
        await world.host.stop();
      }
    });
  }

  test('G21b review: joined stderr stays within 4 MiB, including Unicode and the cut note', async () => {
    const world = await boot({
      projects: [linked('/w')],
      where: { executables: [GH_REAL, '/usr/bin/jq'] },
      spawn: call =>
        call.program === GH_REAL
          ? { ...OK, stdout: '{}', stderr: 'é'.repeat(1_500_000) }
          : { ...OK, stderr: '界'.repeat(1_000_000) },
    });
    try {
      const answer = (await world.gh(['api', 'user', '-q', '.'], '/w')).json<{ stderr: string }>();
      expect(new TextEncoder().encode(answer.stderr).byteLength).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(answer.stderr).toEndWith('[output cut]');
    } finally {
      await world.host.stop();
    }
  });

  test('the tokenless help entry refuses API work before consulting any account dependency', async () => {
    const unexpected = () => {
      throw new Error('tokenless help consulted an account dependency');
    };
    const unused = new Proxy(unexpected, { get: unexpected }) as never;
    const service = new GitAccountsService(
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      () => START_RULES,
    );
    await expect(service.help(['api', 'user'])).rejects.toThrow('Only gh help or --version');
  });

  for (const flag of ['-q', '-qattached', '--jq', '--jq=']) {
    test(`${flag}: only JSON enters a separate child with an empty environment`, async () => {
      const { root } = projectFolder();
      const world = await boot({
        projects: [linked(root)],
        where: { executables: [GH_REAL, '/usr/bin/jq'] },
        spawn: call => {
          // Two stand-ins at the spawn port, each answering what a child would see of the call the runner made for it: its
          // environment, its argv and its stdin.
          if (call.program === GH_REAL) {
            expect((call.options?.env as Record<string, string> | undefined)?.GH_TOKEN).toBe(FAKE_TOKEN);
            return { ...OK, stdout: '{"number":42}\n', stderr: 'gh warning\n' };
          }
          // Use only a fake formatter. The kernel's empty-env behavior has its own subprocess regression test.
          const seen = { env: call.options?.env, args: call.args, input: call.options?.stdin };
          return { ...OK, stdout: `${JSON.stringify(seen)}\n` };
        },
      });
      const filter = '[$ENV, env, .number]';
      const args = flag === '-qattached' ? [`-q${filter}`] : flag.endsWith('=') ? [flag + filter] : [flag, filter];
      const answer = (await world.gh(['pr', 'list', '--json', 'number', ...args], root)).json<{
        stdout: string;
        stderr: string;
        exitCode: number;
      }>();
      expect(answer.exitCode).toBe(0);
      expect(JSON.parse(answer.stdout)).toEqual({
        env: {},
        args: ['-L', expect.any(String), '-r', '--', filter],
        input: '{"number":42}\n',
      });
      expect(answer.stderr).toBe('gh warning\n');
      expect(world.calls).toHaveLength(2);
      expect(world.calls[0]?.args).toEqual(['pr', 'list', '-R', 'acme/app', '--json', 'number']);
      expect(world.calls[0]?.options?.env).toHaveProperty('GH_TOKEN', FAKE_TOKEN);
      expect(world.calls[1]?.options).toMatchObject({ env: {}, inheritEnv: false });
    });
  }

  test('api jq accepts a JSON stream; gh errors and formatter errors retain their status and stderr', async () => {
    let ghFails = true;
    const world = await boot({
      projects: [linked('/w')],
      where: { executables: [GH_REAL, '/usr/bin/gojq'] },
      spawn: call =>
        call.program === GH_REAL
          ? { ...OK, exitCode: ghFails ? 22 : 0, stdout: '{}\n{}\n', stderr: 'original gh error\n' }
          : { ...OK, exitCode: 3, stderr: 'original jq error\n' },
    });
    expect((await world.gh(['api', 'user', '--paginate', '-q', '.'], '/w')).json()).toEqual({
      exitCode: 22,
      stdout: '{}\n{}\n',
      stderr: 'original gh error\n',
    });
    expect(world.calls).toHaveLength(1);
    ghFails = false;
    expect((await world.gh(['api', 'user', '-q', '.'], '/w')).json()).toEqual({
      exitCode: 3,
      stdout: '',
      stderr: 'original gh error\noriginal jq error\n',
    });
    expect(world.calls.at(-1)?.program).toBe('/usr/bin/gojq');
  });

  test('missing formatter names what to install before gh receives a token', async () => {
    const world = await boot({ projects: [linked('/w')] });
    expect((await world.gh(['api', 'user', '--jq', '.'], '/w')).json()).toEqual({
      refused: expect.stringContaining('Settings, Computer tools installs jq.'),
    });
    expect(world.calls).toHaveLength(0);
  });

  test('capped JSON refuses filtering instead of silently returning unfiltered output', async () => {
    const world = await boot({
      projects: [linked('/w')],
      where: { executables: [GH_REAL, '/usr/bin/jq'] },
      spawn: () => ({ ...OK, stdout: JSON.stringify('x'.repeat(4 * 1024 * 1024)) }),
    });
    expect((await world.gh(['api', 'user', '--jq', '.'], '/w')).json()).toEqual({
      refused: expect.stringContaining('too large to filter'),
    });
    expect(world.calls).toHaveLength(1);
  });

  test('a changed formatter refuses before a filter child is started', async () => {
    let changed = false;
    const world = await boot({
      projects: [linked('/w')],
      where: { executables: [GH_REAL, '/usr/bin/jq'] },
      bindProgram: async program => ({
        ...testClient(program),
        verify: async () => !program.endsWith('/jq') || !changed,
      }),
      spawn: () => {
        changed = true;
        return { ...OK, stdout: '{}' };
      },
    });
    expect((await world.gh(['api', 'user', '-q', '.'], '/w')).json()).toEqual({
      refused: expect.stringContaining('formatter changed'),
    });
    expect(world.calls).toHaveLength(1);
  });

  for (const argv of [
    ['--version'],
    ['help'],
    ['help', 'formatting'],
    ['--help'],
    ['pr', '--help'],
    ['pr', 'list', '--help'],
    ['auth', 'token', '--help'],
    ['--help', 'pr', 'list'],
  ]) {
    test(`${argv.join(' ')} runs without a token or linked project`, async () => {
      const world = await boot({ spawn: () => ({ ...OK, stdout: 'fake help\n', stderr: 'warning\n', exitCode: 2 }) });
      expect((await world.gh(argv, '/unlinked')).json()).toEqual({
        exitCode: 2,
        stdout: 'fake help\n',
        stderr: 'warning\n',
      });
      expect(world.calls).toHaveLength(1);
      expect(world.calls[0]?.options?.env).not.toHaveProperty('GH_TOKEN');
    });
  }

  for (const argv of [
    ['pr', 'list', '--template', '{{.}}'],
    ['api', 'user', '--template={{.}}'],
    ['pr', 'list', '-T', '{{.}}'],
  ]) {
    test(`${argv.join(' ')} gives the safe formatter alternative`, async () => {
      const world = await boot({ projects: [linked('/w')] });
      expect((await world.gh(argv, '/w')).json()).toEqual({ refused: expect.stringContaining('use --jq instead') });
      expect(world.calls).toHaveLength(0);
    });
  }
});

describe('a computer without a gh of its own', () => {
  const without = { where: { path: '/usr/bin', executables: [] } };
  const linux = (call: Call): SpawnResult => (call.program === 'uname' ? { ...OK, stdout: 'Linux x86_64\n' } : OK);
  const releases = (world: Awaited<ReturnType<typeof boot>>) =>
    world.github.seen.filter(each => String(each.url).includes('/cli/cli/releases/download/'));

  test('a linked project sets the download of gh going at the start; the ferret reads why it did not work, and that it must not install it', async () => {
    const world = await boot({ ...without, spawn: linux, projects: [linked('/w')] });
    const refused = (await world.gh(['pr', 'list'], '/w')).json<{ refused: string }>().refused;
    expect(refused).toStartWith('Ferretry gets gh by itself, and that has not worked yet: gh could not be downloaded');
    expect(refused).toEndWith('It tries again by itself. Do not install gh yourself; use git meanwhile.');
    // The start asked once; the ferret's gh came in the pause and asked nobody again.
    expect(releases(world)).toHaveLength(1);
    expect(everything(world)).not.toContain(FAKE_TOKEN);
    expect((await world.request('GET', '/v1/git-accounts/gh-program')).json()).toEqual({
      state: 'failed',
      reason: expect.stringContaining('gh could not be downloaded'),
    });
    // The person's press does not wait for the pause.
    await world.request('POST', '/v1/git-accounts/gh-program');
    await world.gh(['pr', 'list'], '/w');
    expect(releases(world)).toHaveLength(2);
  });

  test('with no linked project nothing is fetched; linking one starts it', async () => {
    const projects = [linked('/w', { accounts: [] })];
    const world = await boot({ ...without, spawn: linux, projects });
    expect(releases(world)).toEqual([]);
    expect((await world.request('GET', '/v1/git-accounts/gh-program')).json()).toEqual({ state: 'none' });
    expect((await world.gh(['--version'], '/w')).json()).toEqual({
      refused: expect.stringContaining('once a project is linked to a GitHub account'),
    });
    expect(releases(world)).toEqual([]);
    projects[0] = linked('/w');
    world.host.emit(ProjectAccountsChanged, { id: linked('/w').id as never });
    for (let turn = 0; turn < 50 && releases(world).length === 0; turn += 1)
      await new Promise(resolve => setImmediate(resolve));
    expect(releases(world)).toHaveLength(1);
  });

  test('a gh of the computer’s own: nothing is fetched, also by the press', async () => {
    const world = await boot({ projects: [linked('/w')] });
    expect((await world.request('POST', '/v1/git-accounts/gh-program')).json()).toEqual({ state: 'here' });
    expect(releases(world)).toEqual([]);
  });
});

describe('bounds', () => {
  for (const scenario of ['unlinked help', 'unlinked version', 'help then API', 'API then help']) {
    test(`G21b review: four-run budget includes ${scenario}`, async () => {
      const release: (() => void)[] = [];
      const world = await boot({
        projects: scenario.startsWith('unlinked') ? [] : [linked('/w')],
        spawn: () => (release.length < 4 ? new Promise(resolve => release.push(() => resolve(OK))) : OK),
      });
      const first =
        scenario === 'API then help' ? ['pr', 'list'] : scenario === 'unlinked version' ? ['--version'] : ['help'];
      const fifth = scenario === 'help then API' ? ['pr', 'list'] : ['--version'];
      const pending = Array.from({ length: 4 }, () => world.gh(first, '/w'));
      try {
        for (let tick = 0; release.length < 4 && tick < 1000; tick += 1) await Bun.sleep(1);
        expect(release).toHaveLength(4);
        expect((await world.gh(fifth, '/w')).json()).toEqual({ refused: expect.stringContaining('already running 4') });
        expect(world.calls).toHaveLength(4);
      } finally {
        for (const done of release) done();
        await Promise.all(pending);
      }
      expect((await world.gh(['--version'], '/w')).json()).toMatchObject({ exitCode: 0 });
      await world.host.stop();
    });
  }

  test('at most 4 runs at once for one caller; the 5th is refused until one finishes', async () => {
    const release: (() => void)[] = [];
    const runner = new GhRunner({
      asking: unusedAsking,
      rules: () => START_RULES,
      commonDirectory: fakeCheckouts([{ path: '/w' }]),
      help: async () => OK,
      accounts: {
        list: async () =>
          [
            {
              id: ACCOUNT,
              provider: 'github',
              host: 'github.com',
              hostUserId: '1',
              login: 'octo',
              scopes: [],
              keys: {},
              createdAt: '2026-11-19T00:00:00.000Z',
            },
          ] as never,
        api: async () => ({ status: 200, body: null, headers: {} }),
        run: () => new Promise(resolve => release.push(() => resolve({ exitCode: 0, stdout: '', stderr: '' }))),
      },
      consent: {
        decide: async () => ({ allowed: false, sentence: 'unused' }),
        dispatch: async () => ({ allowed: false, sentence: 'unused' }),
        verify: async () => ({ allowed: false, sentence: 'unused' }),
        refusal: async () => undefined,
      },
      projects: async () => [linked('/w')] as never,
      workFolder: async () => undefined,
      audit: async () => undefined,
    });
    const ask = () => runner.run({ actor: { kind: 'host' } }, { argv: ['pr', 'list'], cwd: '/w' });
    const pending = [1, 2, 3, 4].map(ask);
    while (release.length < 4) await Bun.sleep(1);
    expect(await ask()).toMatchObject({ refused: expect.stringContaining('already running 4') });
    for (const done of release) done();
    await Promise.all(pending);
    const again = ask();
    while (release.length < 5) await Bun.sleep(1);
    release[4]?.();
    expect(await again).toMatchObject({ exitCode: 0 });
  });

  test('E69: a device with four mounted GH runs cannot starve another device, the owner or a ferret', async () => {
    const release: (() => void)[] = [];
    let standing = deviceStanding('phone');
    let started = 0;
    const world = await boot({
      projects: [linked('/w')],
      standing: () => standing,
      ferretFolders: { phone: '/w' },
      spawn: () => {
        started += 1;
        return started <= 4 ? new Promise(resolve => release.push(() => resolve(OK))) : OK;
      },
    });
    const pending = Array.from({ length: 4 }, () => world.gh(['pr', 'list'], '/w'));
    try {
      for (let tick = 0; release.length < 4 && tick < 1000; tick += 1) await Bun.sleep(1);
      expect(release).toHaveLength(4);
      expect((await world.gh(['pr', 'list'], '/w')).json()).toHaveProperty('refused');
      // A fresh session for the same paired device still shares that device's allowance.
      standing = deviceStanding('phone');
      expect((await world.gh(['pr', 'list'], '/w')).json()).toHaveProperty('refused');
      standing = deviceStanding('laptop');
      expect((await world.gh(['pr', 'list'], '/w')).json()).toMatchObject({ exitCode: 0 });
      standing = ownerStanding();
      expect((await world.gh(['pr', 'list'], '/w')).json()).toMatchObject({ exitCode: 0 });
      standing = ferretStanding('phone' as never);
      expect((await world.gh(['pr', 'list'], '/w')).json()).toMatchObject({ exitCode: 0 });
    } finally {
      for (const done of release) done();
      await Promise.all(pending);
      await world.host.stop();
    }
  });

  test('a followed run gets the long clock, an ordinary one the short', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)] });
    await world.gh(['pr', 'list'], root);
    await world.gh(['run', 'watch', '9'], root);
    expect(world.calls.map(call => call.options?.timeout)).toEqual([milliseconds(120_000), milliseconds(300_000)]);
  });
});

const MAX_OUTPUT = 4 * 1024 * 1024;
const CUT = '\n[output cut]';

describe('the output is bounded where it is read, and a token split at the cut never gets through', () => {
  const run = async (stdout: string, stderr = '') => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      spawn: () => ({ exitCode: 0, signal: null, stdout, stderr }),
    });
    const answer = await world.gh(['run', 'view', '9', '--log'], root);
    expect(answer.status).toBe(200);
    return { world, body: answer.json<{ exitCode: number | null; stdout: string; stderr: string }>() };
  };

  test('the child is read through the capped reader, 4 MiB a stream', async () => {
    const { world } = await run('ok');
    const options = world.calls[0]?.options as { maxStdoutBytes?: number; maxStderrBytes?: number };
    expect(options.maxStdoutBytes).toBe(MAX_OUTPUT);
    expect(options.maxStderrBytes).toBe(MAX_OUTPUT);
  });

  test('a child that writes more than 4 MiB answers at most 4 MiB and says it was cut', async () => {
    const { body } = await run('a'.repeat(MAX_OUTPUT + 5_000));
    expect(body.stdout).toBe(`${'a'.repeat(MAX_OUTPUT)}${CUT}`);
    expect(body.stdout.length).toBeLessThanOrEqual(MAX_OUTPUT + CUT.length);
  });

  test('output that fits is not touched, and has no cut note', async () => {
    const { body } = await run('a'.repeat(MAX_OUTPUT), 'warn');
    expect(body).toEqual({ exitCode: 0, stdout: 'a'.repeat(MAX_OUTPUT), stderr: 'warn' });
  });

  // Each of these cases builds a 4 MiB answer and a world for every cut it tries. All the cuts of the token were ONE case (about 5 s on a busy
  // box, past Bun's 5000 ms) and all eight shapes another (2 s): each is now dealt over small cases, every cut and every shape kept and judged
  // exactly as before, and a red names the cut or the shape.
  const CUTS_PER_CASE = 3;
  for (let first = 1; first < FAKE_TOKEN.length; first += CUTS_PER_CASE) {
    const last = Math.min(first + CUTS_PER_CASE, FAKE_TOKEN.length) - 1;
    test(`the account's own token cut at any point inside it never appears, whole or in part (cuts keeping ${String(first)} to ${String(last)} of its characters)`, async () => {
      for (let kept = first; kept <= last; kept++) {
        const { body } = await run(`${'a'.repeat(MAX_OUTPUT - kept)}${FAKE_TOKEN}`);
        // Short of 16 characters after the prefix it is dropped; from there the pattern masks it. Never a character of it.
        const rest = body.stdout.replace(/^a+/u, '');
        expect(rest === CUT || rest === `[redacted]${CUT}`).toBe(true);
        expect(body.stdout.startsWith('a'.repeat(MAX_OUTPUT - kept))).toBe(true);
      }
    });
  }

  for (const shape of [
    'ghp_',
    'ghs_abc',
    'ghu_0123456789abcde',
    'github_pat_',
    'github_pat_0123456789abcdefghi',
    'gh',
    'g',
    'githu',
  ])
    test(`a GitHub-shaped token the cut left too short for the pattern to see is dropped too (${shape})`, async () => {
      const { body } = await run(`${'a'.repeat(MAX_OUTPUT - shape.length)}${shape}zzzz`);
      expect(body.stdout).toBe(`${'a'.repeat(MAX_OUTPUT - shape.length)}${CUT}`);
    });

  test('a whole token inside the kept text is masked, and what the cut left after it is kept', async () => {
    const { body } = await run(`${FAKE_TOKEN} ghp_${'Z'.repeat(30)} ${'a'.repeat(MAX_OUTPUT)}`);
    expect(body.stdout.startsWith('[redacted] [redacted] aaaa')).toBe(true);
    expect(body.stdout.endsWith(CUT)).toBe(true);
    expect(body.stdout).not.toContain('gho_');
    expect(body.stdout).not.toContain('ZZZZ');
  });

  test('a child ended by a signal has no exit code', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      spawn: () => ({ exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '' }),
    });
    const answer = await world.gh(['pr', 'list'], root);
    expect(answer.json()).toEqual({ exitCode: null, stdout: '', stderr: '' });
  });
});

describe('a refusal is always an answer, and a failure is always recorded', () => {
  test('the seam refusing a very long unknown flag is passed on cut to 1,000 characters, not a 500', async () => {
    const { root } = projectFolder();
    const world = await boot({ projects: [linked(root)] });
    const answer = await world.gh(['api', `--${'x'.repeat(3_000)}`, 'repos/acme/app'], root);
    expect(answer.status).toBe(200);
    const refused = (answer.json() as { refused: string }).refused;
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.length).toBeLessThanOrEqual(1_000);
    expect(refused.startsWith('gh is not run that way: --xxx')).toBe(true);
    expect(world.calls).toHaveLength(0);
    expect(ghAudits(world.gate.audits)).toHaveLength(1);
    expect((ghAudits(world.gate.audits)[0] as { outcome: string }).outcome).toBe('refused');
  });

  test('a spawn that throws is a 500 with one failed record: no argument, no folder, no body', async () => {
    const { root } = projectFolder();
    const world = await boot({
      projects: [linked(root)],
      spawn: () => {
        throw new Error(`could not start ${FAKE_TOKEN}`);
      },
    });
    const answer = await world.gh(['pr', 'list', '--search', 'private query'], root);
    expect(answer.status).toBe(500);
    expect(ghAudits(world.gate.audits)).toHaveLength(1);
    const record = ghAudits(world.gate.audits)[0] as {
      outcome: string;
      subject?: string;
      detail?: Record<string, unknown>;
    };
    expect(record.outcome).toBe('failed');
    expect(record.subject).toBe(ACCOUNT);
    expect(record.detail).toEqual({ command: 'pr list', repo: 'acme/app' });
    expect(JSON.stringify(ghAudits(world.gate.audits))).not.toContain('private query');
    expect(JSON.stringify(ghAudits(world.gate.audits))).not.toContain(root);
    expect(answer.body).not.toContain(FAKE_TOKEN);
    // The call is no longer counted as running.
    const again = await world.gh(['pr', 'list'], root);
    expect(again.status).toBe(500);
  });
});

describe('wire shapes', () => {
  test('no field of the request or the answer could hold a token, and both are strict', () => {
    for (const schema of [GhRunRequestSchema, GhRunAnswerSchema]) {
      const text = JSON.stringify(schema.toJSONSchema());
      for (const key of text.match(/"[A-Za-z]+":/gu) ?? []) {
        const name = key.replaceAll(/["':]/gu, '');
        if (
          [
            'type',
            'properties',
            'required',
            'items',
            'anyOf',
            'maxLength',
            'minLength',
            'maxItems',
            'minItems',
            'additionalProperties',
            'format',
            'pattern',
            'description',
          ].includes(name)
        )
          continue;
        expect(NO_SECRET_FIELDS.test(name)).toBe(false);
      }
    }
    expect(GhRunRequestSchema.safeParse({ argv: ['pr'], cwd: '/x', stdin: 'x' }).success).toBe(false);
    expect(GhRunAnswerSchema.safeParse({ exitCode: 0, stdout: '', stderr: '', extra: 1 }).success).toBe(false);
  });
});

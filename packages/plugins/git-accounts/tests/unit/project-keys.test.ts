/**
 * A project's own SSH key (P7): made when a project gets an account, replaced (old one first) when its account changes,
 * removed with the project, kept in a waiting list when GitHub will not delete it, and handed to a launch by the PROJECT
 * (including a work tree outside the project folder). The private half is never in an environment, an argument or a file.
 */
import { shippedHarnessFacts } from '../support/harness-facts.ts';
import { agentKey } from '../../daemon/features/ssh-keys/agent-key.ts';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { FerretChangedPayload, LaunchPart } from '@ferretry/core-ferrets/contract';
import type { SealedDocumentDef, SealedDocumentHandle } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import type { ChildHandle, SpawnOptions, SpawnResult, StatePort } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import {
  GIT_ACCOUNT_KEYS,
  GitProjectKeysAnswerSchema,
  type GitProjectKeysAnswer,
  GitAccountsPort,
  NO_SECRET_FIELDS,
  GitProjectKeySchema,
  projectKeyName,
} from '../../contract/index.ts';
import { ProjectAccountsChanged, ProjectChanged, ProjectRemoved } from '@ferretry/plugin-projects/contract';
import { GIT_IS_BACK, NO_ACCOUNT_NOW } from '../../daemon/features/launch/renewal.ts';
import { gitAccountsDaemon } from '../../daemon/index.ts';
import type { AgentProcessTable } from '../../daemon/features/ssh-keys/sweep.ts';
import { titleFor } from '../../daemon/features/project-keys/service.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';
import { lentAgents, tmpRunFolder } from './run-folder.ts';
import { fakeCheckouts } from './fake-checkouts.ts';

const folders: Array<ReturnType<typeof tmpRunFolder>> = [];
/**
 * One token per test: a wait for a condition holds the token of the test that began it and stops when THAT test is over
 * (never with a count of turns). A shared flag would be reset by the next test's `beforeEach`, and a wait left running by a
 * test that timed out would run on, its message lost.
 */
let token = { over: false };
beforeEach(() => {
  token = { over: false };
});
afterEach(() => {
  token.over = true;
});
afterAll(() => {
  for (const folder of folders) folder.destroy();
});

const baseName = (program: string) => program.slice(program.lastIndexOf('/') + 1);
const CLIENT = 'Ov23FAKECLIENTID';
/** What a folder without an account is given: the one line to its settings file, both ways Git reads. */
const ONE_LINE = ['GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
const A = 'github-4242';
const B = 'github-77';
const P1 = '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc';
const P2 = '9d4e7a20-bbbb-4ccc-8ddd-0123456789ab';

class SpySealed extends FakeSealedDocuments {
  keys: SealedDocumentHandle | undefined;
  override open(own: StatePort, document: SealedDocumentDef): SealedDocumentHandle {
    const opened = super.open(own, document);
    if (document === GIT_ACCOUNT_KEYS) this.keys = opened;
    return opened;
  }
}

/** The sealed documents a restarted daemon still has: the fake keys them by the state port, which a restart replaces. */
class StickySealed extends SpySealed {
  readonly #anchor = {} as StatePort;
  override open(_own: StatePort, document: SealedDocumentDef): SealedDocumentHandle {
    return super.open(this.#anchor, document);
  }
}

interface Registered {
  id: number;
  title: string;
  key: string;
}

/** GitHub's key endpoints over the scripted device-flow fake. */
class KeyGithub extends FakeGithub {
  readonly keys: Registered[] = [];
  readonly signing: Registered[] = [];
  /** Every key call in order, as `METHOD path`. */
  readonly order: string[] = [];
  /** A status answered instead of the usual one, by `METHOD path`. */
  refuse = new Map<string, number>();
  #next = 100;

  readonly keyFetch = async (url: URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    const list = path.startsWith('/user/keys')
      ? this.keys
      : path.startsWith('/user/ssh_signing_keys')
        ? this.signing
        : undefined;
    if (url.host !== 'api.github.com' || list === undefined) return await this.fetch(url, init);
    this.order.push(`${method} ${path}`);
    const status = this.refuse.get(`${method} ${path}`);
    if (method === 'POST') {
      if (status !== undefined) return Response.json({ message: 'Validation Failed' }, { status });
      const body = JSON.parse(String(init?.body)) as { title: string; key: string };
      this.#next += 1;
      list.push({ id: this.#next, ...body });
      return Response.json({ id: this.#next, ...body }, { status: 201 });
    }
    if (method === 'DELETE') {
      if (status !== undefined) return new Response(null, { status });
      const id = Number(path.split('/').at(-1));
      const at = list.findIndex(entry => entry.id === id);
      if (at < 0) return new Response(null, { status: 404 });
      list.splice(at, 1);
      return new Response(null, { status: 204 });
    }
    return Response.json(list);
  };
}

/** Records every spawn; answers `ssh-add` as a running agent would. */
function recorder() {
  const runs: Array<{ program: string; args: readonly string[]; options?: SpawnOptions }> = [];
  const starts: Array<{ program: string; args: readonly string[] }> = [];
  const killed: string[] = [];
  const fakeStart = (program: string, args: readonly string[]): ChildHandle => {
    starts.push({ program, args });
    let end: (code: number | null) => void = () => undefined;
    const exited = new Promise<number | null>(resolve => {
      end = resolve;
    });
    const empty = () => new ReadableStream<Uint8Array>({ start: c => c.close() });
    return {
      pid: 4321,
      stdout: empty(),
      stderr: empty(),
      write: () => undefined,
      kill: signal => {
        killed.push(`${args.at(-1) ?? ''}:${signal ?? 'SIGTERM'}`);
        end(null);
      },
      exited,
      pipes: [],
      closePipes: () => undefined,
    };
  };
  const fakeRun = (program: string, args: readonly string[], options?: SpawnOptions): SpawnResult => {
    runs.push({ program, args, ...(options === undefined ? {} : { options }) });
    return { exitCode: program === 'ssh-add' && args[0] === '-l' ? 1 : 0, signal: null, stdout: '', stderr: '' };
  };
  return { runs, starts, killed, fakeStart, fakeRun };
}

type Source = { parts(spec: object): Promise<readonly LaunchPart[]> };
interface Project {
  id: string;
  name: string;
  path: string;
  accounts?: string[];
  [key: string]: unknown;
}

const lent = lentAgents;

interface BootOptions {
  /** Install the test's hook on the boot (default). Off: the daemon runs exactly as in production, where nobody watches the boot. */
  readonly watch?: boolean;
  /** A test's own process table for the boot sweep. */
  readonly table?: AgentProcessTable;
  /** The ferrets that run, each with its folder. */
  readonly running?: Readonly<Record<string, string>>;
  /** Those of them that work now; the others are at rest. */
  readonly working?: readonly string[];
  /** Those of them that are stopped: Ferrets does not list them as live. */
  readonly stopped?: readonly string[];
  /** What Conversation is asked to tell a ferret, and how it answers. */
  readonly tell?: (ferret: string, caller: unknown, request: unknown) => Promise<{ readonly ok: boolean }>;
}

async function boot(
  github: KeyGithub,
  initial: Project[],
  sealed: SpySealed = new SpySealed(),
  options: BootOptions = {},
) {
  const rec = recorder();
  const gate = new FakeGate();
  const runFolder = tmpRunFolder();
  folders.push(runFolder);
  const projects = { list: [...initial] as Project[], down: false };
  /** What the daemon gives a launch, and what it does when Ferrets says that a ferret changed. */
  const held: { source?: Source; changed?: (payload: FerretChangedPayload) => void } = {};
  /** The boot the host started for the latest build (it does not wait for it): a test that needs a quiet daemon waits for this. */
  let latestBoot: Promise<void> = Promise.resolve();
  const impl = gitAccountsDaemon({
    ...(options.watch === false
      ? {}
      : {
          booted: (done: Promise<void>) => {
            latestBoot = done;
          },
        }),
    ...(options.table === undefined ? {} : { agentProcesses: options.table }),
    runFolder,
    // The signing-only socket is a file the boot can be seen to have put there: no real socket is bound in a unit test.
    listenSigning: async path => {
      writeFileSync(path, '');
      return { stop: async () => rmSync(path, { force: true }) };
    },
    commonDirectory: folder =>
      fakeCheckouts(projects.list as never, {
        '/work-worktrees/app-3f2b8c1e/feature-x': '/work/app',
        '/home/u-worktrees/renamed-3f2b8c1e/x': '/work/app',
      })(folder),
  });
  const wrapped = {
    ...impl,
    build: (ctx: never) => {
      const half = (impl.build as (ctx: never) => unknown)(ctx) as {
        hooks: {
          'launch.parts': () => readonly { item: Source }[];
          'ferret.changed': (payload: FerretChangedPayload) => void;
        };
      };
      held.source = half.hooks['launch.parts']()[0]?.item;
      held.changed = half.hooks['ferret.changed'];
      return half;
    },
  } as unknown as ReturnType<typeof gitAccountsDaemon>;
  const host = await testHost({
    plugins: [wrapped],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { sealed, gate },
    uses: {
      sshAgents: lent,
      ...(options.tell === undefined ? {} : { conversation: { send: options.tell } }),
      ...(options.running === undefined
        ? {}
        : {
            ferrets: {
              list: async (query?: { readonly live?: boolean }) =>
                Object.keys(options.running ?? {})
                  .filter(id => query?.live !== true || options.stopped?.includes(id) !== true)
                  .map(id => ({
                    id,
                    state:
                      options.stopped?.includes(id) === true
                        ? 'stopped'
                        : options.working?.includes(id) === true
                          ? 'working'
                          : 'idle',
                  })),
              workFolder: async (id: string) => ({ folder: options.running?.[id] }),
              harnessFacts: shippedHarnessFacts,
            },
          }),
      projects: {
        list: async () => {
          if (projects.down) throw new Error('projects is not answering');
          return projects.list;
        },
      },
    },
    fetch: github.keyFetch,
    ...ghHost('/usr/bin', ['/usr/bin/ssh-agent', '/usr/bin/ssh-add', '/usr/bin/fy', '/usr/bin/git']),
    spawn: (program, args, options) => rec.fakeRun(baseName(program), args, options),
    start: (program, args) => rec.fakeStart(baseName(program), args),
    config: { 'git-accounts.yaml': { providers: { github: { clientId: CLIENT } } } },
  });
  const responses: string[] = [];
  const request = async (method: string, path: string, body?: unknown) => {
    const response = await host.request(method, path, body === undefined ? {} : { body });
    responses.push(response.body);
    return response;
  };
  const connect = async (user: { id: number; login: string }) => {
    github.user = { ...user, name: user.login, avatar_url: `https://avatars.example/u/${String(user.id)}` };
    github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user user:email write:public_key repo read:org' }];
    const flow = (await request('POST', '/v1/git-accounts/github/device', {})).json<{ flowId: string }>();
    await host.clock.advance(5000);
    await request('GET', `/v1/git-accounts/github/device/${flow.flowId}`);
  };
  const read = async (): Promise<GitProjectKeysAnswer> =>
    GitProjectKeysAnswerSchema.parse((await request('GET', '/v1/git-accounts/project-keys')).json());
  /** The reconcile after an event runs on its own; wait until `done` says it has landed (no count of turns: a busy server only makes it later). */
  const until = async (done: (answer: GitProjectKeysAnswer) => boolean): Promise<GitProjectKeysAnswer> => {
    const mine = token;
    while (!mine.over) {
      await host.settle();
      const answer = await read();
      if (done(answer) && answer.keys.every(key => key.complete)) return answer;
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    throw new Error(`the keys never reached the expected state: ${JSON.stringify(await read())}`);
  };
  /** The sealed halves once they are exactly `expected`. The list drops a key a moment before its sealed half is gone, so this waits for the end of the retire; a half that stays holds the wait until the test ends (its own time limit), and then fails the caller. */
  const sealedNames = async (expected: readonly string[]): Promise<readonly string[]> => {
    const mine = token;
    let names = (await sealed.keys?.names()) ?? [];
    while (!mine.over && !Bun.deepEquals(names, expected)) {
      await host.settle();
      await new Promise(resolve => setTimeout(resolve, 1));
      names = (await sealed.keys?.names()) ?? [];
    }
    return names;
  };
  responses.length = 0;
  const booted = async () => await latestBoot;
  return {
    host,
    rec,
    sealed,
    gate,
    github,
    projects,
    request,
    connect,
    read,
    until,
    sealedNames,
    runFolder,
    held,
    responses,
    booted,
  };
}

const app = (extra: Partial<Project> = {}): Project => ({
  id: P1,
  name: 'App',
  path: '/work/app',
  source: 'existing-folder',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

describe('a key is made when a project gets an account', () => {
  test('one ed25519 key for the project on its account, registered by its PUBLIC half for pushing and for signing, titled with the project', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    const answer = await world.until(each => each.keys.length === 1);
    const key = GitProjectKeySchema.parse(answer.keys[0]);
    expect(key).toMatchObject({ projectId: P1, accountId: A, projectName: 'App', complete: true });
    expect(key.title).toBe('Ferretry test-daemon · App');
    expect(github.keys).toHaveLength(1);
    expect(github.signing).toHaveLength(1);
    expect(github.keys[0]?.title).toBe(key.title);
    // What GitHub got is `type body`: the public half, no comment.
    expect(github.keys[0]?.key).toBe(key.publicKey.split(' ').slice(0, 2).join(' '));
    expect(github.signing[0]?.key).toBe(github.keys[0]?.key as string);
    expect(key.authKeyId).toBe(String(github.keys[0]?.id));
    expect(key.signingKeyId).toBe(String(github.signing[0]?.id));
    // The private half is sealed under <project>:<account>.
    expect(await world.sealedNames([projectKeyName(P1, A)])).toEqual([projectKeyName(P1, A)]);
    expect(await world.sealed.keys?.get(projectKeyName(P1, A) as never)).toContain('BEGIN OPENSSH PRIVATE KEY');
  });

  test('a project with no account, or an account that is not connected, gets no key and nothing is sent to GitHub', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app(), app({ id: P2, name: 'Other', path: '/work/other', accounts: [B] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(() => true);
    await world.host.settle();
    expect((await world.read()).keys).toEqual([]);
    expect(github.order).toEqual([]);
  });

  test('GitHub refusing the key leaves nothing behind: no record, no sealed key, and the screen is told why', async () => {
    const github = new KeyGithub();
    github.refuse.set('POST /user/keys', 422);
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    const answer = await world.until(each => each.problems.length === 1);
    expect(answer.keys).toEqual([]);
    expect(answer.problems[0]).toMatchObject({ projectId: P1, accountId: A });
    expect(await world.sealedNames([])).toEqual([]);
    expect(github.keys).toEqual([]);
  });

  test('the answer, the audit trail and the logs hold no private key; ssh-add gets it on stdin only', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    // Make the agent start, so ssh-add runs.
    const port = world.host.provided(GitAccountsPort);
    const socket = await port.agentSocket(A as never, P1);
    expect(socket).toBeDefined();
    const sealedText = (await world.sealed.keys?.get(projectKeyName(P1, A) as never)) ?? '';
    const secretLines = (JSON.parse(sealedText) as { privateKey: string }).privateKey
      .split('\n')
      .filter(line => line.length > 20 && !line.startsWith('-----'));
    const everything = [
      ...world.responses,
      ...world.host.logs.map(log => `${log.message} ${JSON.stringify(log.fields ?? {})}`),
      JSON.stringify(world.gate.audits ?? []),
      JSON.stringify(world.rec.starts),
      JSON.stringify(world.rec.runs.map(run => ({ args: run.args, env: run.options?.env }))),
    ].join('\n');
    expect(everything).not.toContain('PRIVATE KEY');
    expect(everything).not.toContain(FAKE_TOKEN);
    for (const line of secretLines) expect(everything).not.toContain(line);
    const add = world.rec.runs.find(run => run.program === 'ssh-add' && run.args[0] === '-');
    expect(add?.options?.stdin).toContain('BEGIN OPENSSH PRIVATE KEY');
    expect(add?.options?.sealed).toBe(true);
    for (const entry of readdirSync(world.runFolder.path, { withFileTypes: true }).filter(
      each => each.isFile() && !each.name.endsWith('.sock'),
    ))
      expect(readFileSync(`${world.runFolder.path}/${entry.name}`, 'utf8')).not.toContain('PRIVATE KEY');
  });

  test('no wire shape of a project key names a secret field', () => {
    expect(Object.keys(GitProjectKeySchema.shape).filter(name => NO_SECRET_FIELDS.test(name))).toEqual([]);
  });
});

describe('a project that changes account', () => {
  test('the old key is deleted from the old account BEFORE the new one is made', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    await world.connect({ id: 77, login: 'hubot' });
    github.order.length = 0;
    world.projects.list = [app({ accounts: [B] })];
    world.host.emit(ProjectAccountsChanged, { id: P1 as never });
    const answer = await world.until(each => each.keys.length === 1 && each.keys[0]?.accountId === B);
    expect(answer.keys[0]?.accountId).toBe(B);
    const firstPost = github.order.findIndex(entry => entry.startsWith('POST'));
    const lastDelete = github.order.map(entry => entry.startsWith('DELETE')).lastIndexOf(true);
    expect(lastDelete).toBeGreaterThanOrEqual(0);
    expect(lastDelete).toBeLessThan(firstPost);
    expect(await world.sealedNames([projectKeyName(P1, B)])).toEqual([projectKeyName(P1, B)]);
    expect(github.keys).toHaveLength(1);
  });
});

describe('an account linked before any repository exists (New project, no GitHub repo yet)', () => {
  test('the key is made at once, and a repository that comes later (naming no account) keeps that same key: no second one', async () => {
    const github = new KeyGithub();
    // No `repos` at all: a folder with no GitHub repository, linked to an account.
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    const first = await world.until(each => each.keys.length === 1);
    expect(first.keys[0]).toMatchObject({ projectId: P1, accountId: A, complete: true });
    expect(github.keys).toHaveLength(1);
    // A scan later finds a GitHub repository that names no account: the project's own account is the one it uses.
    world.projects.list = [app({ accounts: [A], repos: [{ path: 'zinc', provider: 'github' as const }] })];
    world.host.emit(ProjectChanged, { id: P1 as never });
    await world.host.settle();
    const later = await world.read();
    expect(later.keys.map(key => key.accountId)).toEqual([A]);
    expect(github.keys).toHaveLength(1);
  });
});

describe('a scan that drops a repository’s own account', () => {
  test('ProjectChanged retires the key of the account only that repository named, and keeps the project’s own', async () => {
    const github = new KeyGithub();
    const pinned = { path: 'zinc', provider: 'github' as const, account: B };
    const world = await boot(github, [app({ accounts: [A], repos: [pinned] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.connect({ id: 77, login: 'hubot' });
    await world.until(each => each.keys.length === 2);
    world.projects.list = [app({ accounts: [A], repos: [{ path: 'zinc', provider: 'github' as const }] })];
    world.host.emit(ProjectChanged, { id: P1 as never });
    const answer = await world.until(each => each.keys.length === 1);
    expect(answer.keys[0]?.accountId).toBe(A);
    expect(await world.sealedNames([projectKeyName(P1, A)])).toEqual([projectKeyName(P1, A)]);
  });
});

describe('a project that goes', () => {
  test('ProjectRemoved deletes the key at GitHub, then the sealed key, the record and the agent', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    await world.host.provided(GitAccountsPort).agentSocket(A as never, P1);
    expect(world.rec.starts).toHaveLength(1);
    world.projects.list = [];
    world.host.emit(ProjectRemoved, { id: P1 as never });
    const answer = await world.until(each => each.keys.length === 0);
    expect(answer.pending).toEqual([]);
    expect(github.keys).toEqual([]);
    expect(github.signing).toEqual([]);
    expect(await world.sealedNames([])).toEqual([]);
    expect(world.rec.killed).toHaveLength(1);
    expect(world.gate.audits?.some(each => JSON.stringify(each).includes('project-key-removed'))).toBe(true);
  });

  test('a delete GitHub does not take is kept to retry, said on the screen, and retried on the next change', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    const made = await world.until(each => each.keys.length === 1);
    const authId = made.keys[0]?.authKeyId as string;
    github.refuse.set(`DELETE /user/keys/${authId}`, 502);
    world.projects.list = [];
    world.host.emit(ProjectRemoved, { id: P1 as never });
    const waiting = await world.until(each => each.keys.length === 0 && each.pending.length === 1);
    expect(waiting.pending[0]).toMatchObject({ accountId: A, kind: 'auth', hostKeyId: authId, projectName: 'App' });
    // The signing registration went; the private half is gone either way.
    expect(github.signing).toEqual([]);
    expect(await world.sealedNames([])).toEqual([]);
    expect(github.keys).toHaveLength(1);
    // GitHub is back: any later change retries it.
    github.refuse.clear();
    world.host.emit(ProjectRemoved, { id: P2 as never });
    await world.until(each => each.pending.length === 0);
    expect(github.keys).toEqual([]);
  });

  test('a project list that cannot be read is NOT "no projects": nothing is removed', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    world.projects.down = true;
    world.host.emit(ProjectRemoved, { id: P2 as never });
    await world.host.settle();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await world.read()).keys).toHaveLength(1);
    expect(github.keys).toHaveLength(1);
  });

  test('removing the account deletes every key made on it, with its token, and names any GitHub will not delete', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [
      app({ accounts: [A] }),
      app({ id: P2, name: 'Other', path: '/work/other', accounts: [A] }),
    ]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    const made = await world.until(each => each.keys.length === 2);
    expect(github.keys).toHaveLength(2);
    const stuck = made.keys.find(each => each.projectId === P2)?.signingKeyId as string;
    github.refuse.set(`DELETE /user/ssh_signing_keys/${stuck}`, 403);
    const removed = (await world.request('DELETE', `/v1/git-accounts/${A}`)).json<{ keysLeftOnProvider: string[] }>();
    expect(removed.keysLeftOnProvider).toEqual([titleFor('test-daemon', 'Other')]);
    expect(github.keys).toEqual([]);
    expect(await world.sealedNames([])).toEqual([]);
    expect((await world.read()).keys).toEqual([]);
    expect(world.rec.killed.length).toBeGreaterThanOrEqual(0);
  });
});

describe('a launch gets the project’s key', () => {
  // Each folder has a ferret of its own: what one was given stays with it.
  const spec = (folder: string) => ({ ferret: folder.replaceAll('/', '-'), folder, harness: 'claude-code' }) as object;
  const envOf = (parts: readonly LaunchPart[]) =>
    (parts.find(part => part.kind === 'pane-env') as { env: Record<string, string> } | undefined)?.env;

  test('the folder, a repository inside it and a work tree OUTSIDE it all resolve to the project key; nothing else does', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    // The ferret is handed the SIGNING-ONLY socket, never the project agent's own (which can authenticate).
    const socket = `${world.runFolder.path}/${agentKey(P1, A)}.sig`;
    const real = `${world.runFolder.path}/${agentKey(P1, A)}.sock`;
    for (const folder of [
      '/work/app',
      '/work/app/src',
      '/work-worktrees/app-3f2b8c1e/feature-x',
      '/home/u-worktrees/renamed-3f2b8c1e/x/y',
    ]) {
      const given = (await world.held.source?.parts(spec(folder))) ?? [];
      const env = envOf(given);
      expect(given).toContainEqual(expect.objectContaining({ kind: 'pane-env', personSshKeys: 'hidden-in-sandbox' }));
      expect(env?.['SSH_AUTH_SOCK']).toBe(socket);
      // Nothing in the environment the ferret gets names the real agent socket.
      expect(JSON.stringify(env)).not.toContain(real);
      // git's ssh is Ferretry's checked helper; the daemon answers it with this project's agent (push-check.test.ts).
      expect(env?.['GIT_SSH_COMMAND']).toBe(`${world.runFolder.path}/shims/git-ssh`);
    }
    for (const folder of ['/elsewhere', '/work-worktrees/other-99999999/x']) {
      const env = envOf((await world.held.source?.parts(spec(folder))) ?? []);
      // The line to a file that is not there, and nothing else: Git stays the person's own.
      expect(Object.keys(env ?? {})).toEqual(ONE_LINE);
      expect(env?.['GIT_CONFIG_PARAMETERS']).toMatch(/^'include\.path=[^']+\.gitconfig'$/u);
    }
  });

  test('a ferret that runs: its file comes with the account, says no identity when the link goes, and stays when Projects cannot be asked', async () => {
    const github = new KeyGithub();
    const told: unknown[] = [];
    const world = await boot(github, [app()], new SpySealed(), {
      running: { f1: '/work/app', f2: '/elsewhere' },
      tell: async (...asked) => {
        told.push(asked);
        return { ok: false };
      },
    });
    await world.connect({ id: 4242, login: 'octo-fake' });
    const file = (ferret: string) => world.host.rootText('agent-homes', `gh/ferret-${ferret}.gitconfig`);
    const says = async (word: string) => {
      const mine = token;
      while (!mine.over && file('f1')?.includes(word) !== true) {
        await world.host.settle();
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      return file('f1') ?? '';
    };
    const start = async () =>
      (await world.held.source?.parts({ ferret: 'f1', folder: '/work/app', harness: 'claude-code' })) ?? [];
    expect(Object.keys(envOf(await start()) ?? {})).toEqual(ONE_LINE);
    for (const harness of ['dsh', 'codex']) {
      const other = await world.held.source?.parts({ ferret: `of-${harness}`, folder: '/work/app', harness });
      expect(Object.keys(envOf(other ?? []) ?? {})).toEqual(['GIT_CONFIG_PARAMETERS']);
    }
    expect(file('f1')).toBeUndefined();

    (world.projects.list[0] as Project).accounts = [A];
    world.host.emit(ProjectAccountsChanged, { id: P1 as never });
    const linked = await says('name = "octo-fake"');
    expect(told).toEqual([]);
    expect(linked).toContain(`sshCommand = "${world.runFolder.path}/shims/git-ssh"`);
    expect(linked).toContain(`program = "${world.runFolder.path}/${agentKey(P1, A)}.ssh-sign"`);
    expect(linked).not.toMatch(/PRIVATE|\.sock/u);
    expect(file('f2')).toBeUndefined();

    world.projects.down = true;
    world.host.emit(ProjectAccountsChanged, { id: P1 as never });
    // Until the daemon says that it left the files alone: a look before that would be green whatever it does.
    const left = () =>
      world.host.logs.some(
        log => log.message === 'git-accounts: the Git settings of the running ferrets stay as they are',
      );
    const mine = token;
    while (!mine.over && !left() && file('f1') === linked) {
      await world.host.settle();
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    expect(file('f1')).toBe(linked);
    expect(left()).toBe(true);
    world.projects.down = false;

    (world.projects.list[0] as Project).accounts = [];
    world.host.emit(ProjectAccountsChanged, { id: P1 as never });
    const gone = await says('git-refuse-to-sign');
    expect(gone).toContain('name = "octo-fake"');
    expect(gone).not.toContain('.ssh-sign');
    await world.host.settle();
    expect(told).toEqual([
      ['f1', { kind: 'git-accounts', delivery: 'with-next' }, { message: NO_ACCOUNT_NOW, label: 'fyi' }],
    ]);
    // It could not be told here: that stands in the log, and nothing else is different.
    expect(world.host.logs.map(log => log.message)).toContain(
      'git-accounts: a ferret could not be told about its Git account',
    );
    const again = await start();
    expect(again.some(part => part.kind === 'instruction' && part.id === 'git-accounts-account-gone')).toBe(true);
    expect(envOf(again)?.['GIT_CONFIG_PARAMETERS']).toStartWith("'protocol.ssh.allow=never' ");
    expect(file('f1')).toBe(gone);

    // Three more moments the file is looked at, each after a change nobody announced: a GPG key made, one removed, and a start that is through.
    const silently = (accounts: string[]) => {
      (world.projects.list[0] as Project).accounts = accounts;
    };
    silently([A]);
    await world.request('POST', `/v1/git-accounts/${A}/keys`, { purpose: 'signing', format: 'gpg' });
    expect(await says('.ssh-sign')).toContain('name = "octo-fake"');
    silently([]);
    await world.request('DELETE', `/v1/git-accounts/${A}/keys/signing`);
    expect(await says('git-refuse-to-sign')).not.toContain('.ssh-sign');
    silently([A]);
    world.held.changed?.({ ferret: 'f1' as never, state: 'idle', previous: 'starting', change: 'state' });
    expect(await says('.ssh-sign')).not.toContain('git-refuse-to-sign');
  });

  test('the link goes while ten ferrets are at rest, one works and one is stopped: the eleven that run get it with their next message and no turn, the working one too; the stopped one gets nothing', async () => {
    const told: [string, unknown, { message: string }][] = [];
    const rest = Array.from({ length: 10 }, (_, n) => `rest-${String(n)}`);
    const world = await boot(new KeyGithub(), [app({ accounts: [A] })], new SpySealed(), {
      running: Object.fromEntries([...rest, 'busy', 'down'].map(id => [id, '/work/app'])),
      working: ['busy'],
      stopped: ['down'],
      tell: async (ferret, caller, request) => {
        told.push([ferret, caller, request as { message: string }]);
        return { ok: true };
      },
    });
    await world.connect({ id: 4242, login: 'octo-fake' });
    for (const ferret of [...rest, 'busy', 'down']) await world.held.source?.parts({ ferret, folder: '/work/app' });
    const change = async (accounts: string[], count: number) => {
      (world.projects.list[0] as Project).accounts = accounts;
      world.host.emit(ProjectAccountsChanged, { id: P1 as never });
      const mine = token;
      while (!mine.over && told.length < count) {
        await world.host.settle();
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      await world.host.settle();
      return told.splice(0);
    };
    const waits = { kind: 'git-accounts', delivery: 'with-next' };
    const heard = (sends: [string, unknown, { message: string }][]) =>
      sends.map(([ferret, caller]) => [ferret, caller]).sort(([a], [b]) => String(a).localeCompare(String(b)));
    const everyone = [...rest, 'busy'].sort().map(ferret => [ferret, waits]);
    const gone = await change([], 11);
    // Every one of them stands under the next message, the working one too: no send of its own, no turn.
    expect(heard(gone)).toEqual(everyone);
    expect(new Set(gone.map(([, , request]) => request.message))).toEqual(new Set([NO_ACCOUNT_NOW]));
    // The stopped one is looked at by nobody here; and when a start that is through makes Git look at it anyway, it is still left nothing.
    world.held.changed?.({ ferret: 'down' as never, state: 'idle', previous: 'starting', change: 'state' });
    await world.host.settle();
    await new Promise(resolve => setTimeout(resolve, 5));
    await world.host.settle();
    expect(told.map(([ferret]) => ferret)).not.toContain('down');
    // That it is back is worth nobody a turn either.
    const back = await change([A], 11);
    expect(heard(back)).toEqual(everyone);
    expect(new Set(back.map(([, , request]) => request.message))).toEqual(new Set([GIT_IS_BACK]));
  });

  test('a daemon boot brings the signing-only .sig path back with no launch: a ferret that outlived the restart finds it answering', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })], new StickySealed());
    // The first boot runs on its own after the daemon listens: let it finish (it has no key to warm), or it could warm the key this
    // test makes next and put the signing socket there itself.
    await world.booted();
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    const socket = `${world.runFolder.path}/${agentKey(P1, A)}.sig`;
    // Making the key started no signing socket: nothing but the boot below can have put one there.
    expect(existsSync(socket)).toBe(false);
    const restarted = await world.host.restart();
    // The SECOND instance's own boot, not the leftover of the first, binds it.
    await world.booted();
    await restarted.settle();
    expect(existsSync(socket)).toBe(true);
    // That it answers a protocol frame over the real socket is proved in tests/integration/daemon/signing-agent.test.ts.
  });

  test('a daemon with NO boot hook installed (as in production) still sweeps leftover agents and brings the signing socket back at boot', async () => {
    let listed = 0;
    const table: AgentProcessTable = {
      list: () => {
        listed += 1;
        return Promise.resolve([]);
      },
      read: () => Promise.resolve(undefined),
      terminate: () => false,
    };
    const github = new KeyGithub();
    // NO hook: the daemon runs exactly as in production, where nobody watches the boot. Only its own boot can sweep or warm.
    const world = await boot(github, [app({ accounts: [A] })], new StickySealed(), { watch: false, table });
    const until = async (done: () => boolean): Promise<boolean> => {
      const mine = token;
      while (!mine.over) {
        await world.host.settle();
        if (done()) return true;
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      return false;
    };
    // The first boot swept: it has no key to warm, so let it end before the key is made (or it could put the socket there).
    expect(await until(() => listed === 1)).toBe(true);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    const socket = `${world.runFolder.path}/${agentKey(P1, A)}.sig`;
    expect(existsSync(socket)).toBe(false);
    const restarted = await world.host.restart();
    // The second boot swept again and brought the signing socket back, with nothing watching it.
    expect(await until(() => listed === 2 && existsSync(socket))).toBe(true);
    await restarted.settle();
  });

  test('the environment is paths and words: no private key, no token, nothing in an argument', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    const parts = (await world.held.source?.parts(spec('/work/app'))) ?? [];
    const text = JSON.stringify(parts);
    expect(text).not.toMatch(/PRIVATE KEY|gho_|GH_TOKEN/u);
    for (const run of world.rec.runs) expect(run.args.join(' ')).not.toContain('PRIVATE KEY');
    for (const start of world.rec.starts) expect(start.args.join(' ')).not.toContain('PRIVATE KEY');
  });

  test('a project with an account whose key cannot be made is handed no identity at all, never the machine’s own', async () => {
    const github = new KeyGithub();
    github.refuse.set('POST /user/keys', 502);
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.problems.length === 1);
    const parts = (await world.held.source?.parts(spec('/work/app'))) ?? [];
    expect(parts.some(part => part.kind === 'instruction' && part.id === 'git-accounts-key-unavailable')).toBe(true);
    // The managed helper, which asks at each push: it refuses now, and lets the push through once the key is there.
    expect(envOf(parts)?.['GIT_SSH_COMMAND']).toBe(`${world.runFolder.path}/shims/git-ssh`);
    expect(envOf(parts)?.['SSH_AUTH_SOCK']).toBeUndefined();
    const file = world.host.rootText('agent-homes', 'gh/ferret--work-app.gitconfig');
    expect(file).toContain('name = "octo-fake"');
    expect(file).toContain('git-refuse-to-sign');
  });

  test('the same project key is what the port hands any other caller (the push check asks the same function)', async () => {
    const github = new KeyGithub();
    const world = await boot(github, [app({ accounts: [A] })]);
    await world.connect({ id: 4242, login: 'octo-fake' });
    await world.until(each => each.keys.length === 1);
    const port = world.host.provided(GitAccountsPort);
    const socket = await port.agentSocket(A as never, P1);
    expect(socket).toBe(`${world.runFolder.path}/${agentKey(P1, A)}.sock`);
    expect(await port.agentSocket(A as never, P2)).toBeUndefined();
  });
});

describe('the agent socket path', () => {
  test('a key name is 19 bytes whatever the ids, and the longest plausible macOS folder still fits a unix socket (104 bytes)', () => {
    const name = agentKey(P1, 'github-12345678901234567890');
    expect(name).toMatch(/^pk-[0-9a-f]{16}$/u);
    expect(name.length).toBe(19);
    expect(agentKey(P1, A)).not.toBe(agentKey(P2, A));
    expect(agentKey(P1, A)).not.toBe(agentKey(P1, B));
    expect(agentKey(P1, A)).toBe(agentKey(P1, A));
    const folder = `/Users/${'u'.repeat(32)}/.ferretry/state/git-accounts/downloads`;
    expect(`${folder}/${name}.sock`.length).toBeLessThan(104);
    // The project id alone (36 bytes) would not have: that is why the name is a digest.
    expect(`${folder}/${P1}.sock`.length).toBeGreaterThan(`${folder}/${name}.sock`.length);
  });
});

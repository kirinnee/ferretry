import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { FerretConfigFile, LaunchParts, Logins, Runners, type RunSpec } from '../../../../ferrets/contract/index.ts';
import { FakeLoginKind, FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import type { SecretName } from '../../../../vault/contract/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '../../../../../plugins/logins/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { diskFolders, type TestHost, testHost } from '../../../testing/index.ts';

/**
 * The launch path through the daemon, as production takes it: the REAL Ferrets, Runtimes and Claude Code halves, as the
 * generated registry builds them. Every start, restart/revive and adoption goes `FerretsService.launchAttempt` ->
 * `ClaudeHarness.launch` -> the runner; the table drives that and nothing else.
 *
 * A project's own `.claude` settings win over a login's environment (v4 before 4.291.9; owner, ^A500), so:
 *
 *  (i)   a folder whose `.claude/settings*.json` sets a key the login leaves to the secret store is NOT refused, and no
 *        repository layout is read at all (a symlinked `.git`, an unprovable worktree back-link);
 *  (ii)  the login's credential never appears in the runner's argv, and no login environment is pinned into the harness's
 *        private settings file (a stale `fixed.json` env from an earlier apply is never read);
 *  (iii) `fast: true` writes `fastMode` and a published account `compactAt` writes `autoCompactWindow`, on a start, a
 *        stop/resume and an adoption alike, into the same private settings file.
 *
 * A MOVE is the fifth path. Its route (`POST /v1/ferrets/:id/move`) is bound: a move naming the ferret's OWN runtime is a
 * Restart (`restartInPlace`), which asks the in-flight gate before the pane is released. The harness here runs a pane
 * Ferretry cannot read, so the gate refuses `409 move_refused` ("can't see what it is running") and launches nothing,
 * whatever the folder holds. A fresh record carries no v4 lifecycle half (`command`, `tmuxSession`) and needs none: it
 * is a usable ferret, so it reaches the gate too. (A record whose documents are missing is refused `409 session_unusable`
 * by `subject()`, which runs before the registry record and the gate are read.)
 *
 * Fixture values only; folders are real temporary directories.
 */

/**
 * Fault injection at the launch itself: a test plugin that contributes a `launch.parts` source, which Ferrets asks once
 * per launch AFTER `start.decide` has judged it. `atLaunch` is called with the 1-based launch count the moment it is
 * asked, so a test can break a file exactly `after the decision` (a source that touched the files first would meet the
 * damage; one that reads nothing again cannot). Fixture-only; unset outside the tests that use it.
 */
let atLaunch: ((launch: number) => void) | undefined;
let launchesAsked = 0;

const faultPlugin = () =>
  implementDaemon(
    definePlugin({
      id: 'fault-injection',
      title: 'Fault injection (fixture)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: LaunchParts }] },
    }),
    {
      build: () => ({
        hooks: {
          'launch.parts': () => [
            {
              id: 'fault',
              item: {
                parts: async () => {
                  launchesAsked += 1;
                  atLaunch?.(launchesAsked);
                  return [];
                },
              },
            },
          ],
        },
      }),
    },
  );

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

/** A runner that keeps what it was asked to run. */
class RecordingRunner extends FakeRunner {
  readonly specs: RunSpec[] = [];
  override async start(spec: RunSpec) {
    this.specs.push(spec);
    return await super.start(spec);
  }
}

/** The login `work` is held by a fake login kind, as a runtime's login is in production (its kind answers the launch environment). */
const loginKindPlugin = () =>
  implementDaemon(
    definePlugin({
      id: 'logins',
      title: 'Logins (fake kind)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Logins, key: 'api-key' }] },
    }),
    { build: () => ({ hooks: { 'logins:api-key': new FakeLoginKind('api-key', [RUNTIME]) } }) },
  );

const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

const ID = '00000000-0000-4000-8000-0000000000a1';
const HOME = `/fleet/homes/${ID}`;
const RUNTIME = 'work';
/** A runtime this machine has configured (v5) that the published fleet manifest does not list. */
const UNPUBLISHED = 'not-published-runtime';
/** A literal credential an earlier apply left in fixed.json (an internal gateway's token): never read, never in an argv. */
const TOKEN = 'fixture-gateway-token-0001';
const BASE_URL = 'https://gateway.fixture.invalid';

/** The fleet one apply publishes: a Claude runtime whose login leaves one key to the secret store. */
const manifest = {
  version: 1,
  generatedAt: '2027-01-15T08:00:00.000Z',
  accounts: [
    {
      id: ID,
      kind: 'claude',
      mode: 'auto',
      wrapper: '/fleet/bin/claude-work',
      home: HOME,
      displayName: 'Work',
      defaultModel: 'm',
      models: [{ id: 'm', displayName: 'M', available: true }],
      available: true,
      unavailableReason: null,
      secretEnv: { ANTHROPIC_API_KEY: '${secret:WORK_KEY}' },
    },
  ],
  runtimes: [
    {
      id: ID,
      name: RUNTIME,
      harness: 'claude',
      credential: 'c',
      profile: 'p',
      wrapper: '/fleet/bin/claude-work',
      models: [],
      defaultModel: null,
    },
  ],
};
/** What an earlier (pinning) apply left in the runtime's fixed.json: nothing reads it any more. */
const STALE_FIXED = JSON.stringify({ env: { ANTHROPIC_BASE_URL: BASE_URL, ANTHROPIC_AUTH_TOKEN: TOKEN } });

let fixture: string;
beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'launch-wiring-'));
  atLaunch = undefined;
  startExtras = {};
  launchesAsked = 0;
});
afterEach(async () => {
  atLaunch = undefined;
  await rm(fixture, { recursive: true, force: true });
});

async function boot(
  runner: RecordingRunner,
  fixed: string | null = STALE_FIXED,
  rootsIn: string = fixture,
): Promise<TestHost> {
  // The login's key is held by the secret store (a fixture value, not a credential); the launch environment names it.
  const vault = new FakeVault();
  await vault.put('LOGIN_WORK' as SecretName, 'fixture-not-a-credential');
  const h = await testHost({
    everyDirectory: true,
    harnessHomeFolders: await diskFolders(await mkdtemp(join(rootsIn, 'roots-'))),
    plugins: [
      real('ferrets'),
      real('runtimes'),
      real('claude-code'),
      loginKindPlugin(),
      runnerPlugin(runner),
      faultPlugin(),
    ],
    // The v5 runtime world a start by runtime reads: the runtime `work` (its login, a profile, launched as an agent).
    config: {
      runtimes: {
        [RUNTIME]: { login: RUNTIME, profile: 'plain' },
        // Configured on this machine but absent from the published fleet manifest: the case 'a runtime that is not published'.
        [UNPUBLISHED]: { login: RUNTIME, profile: 'plain' },
      },
      profiles: { plain: { contents: [] } },
    },
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gate: new FakeGate(),
      vault,
      asks: new StubAsksV2(),
      // The runtime `work` below runs on this signed-in login: a start by runtime resolves it (v5), and the launch spends it.
      logins: fakeLogins([sampleLogin(RUNTIME)]),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
    },
    // `claude` exists and answers its version, so the harness is discovered.
    executables: ['/opt/bin/claude'],
    searchPath: '/opt/bin',
    spawn: (program: string) =>
      ({
        exitCode: 0,
        signal: null,
        stdout: program === 'which' ? '/opt/bin/claude\n' : '2.1.220 (Claude Code)\n',
        stderr: '',
      }) as never,
  });
  h.putRoot('fleet', 'manifest.json', JSON.stringify(manifest));
  if (fixed !== null) h.putRoot('fleet', `homes/${ID}/.fy/fixed.json`, fixed);
  return h;
}

/**
 * ONE host for the cases of a describe that each drive a ferret of their own name (and publish their own manifest, when it
 * matters): none of them needs a host of its own, and booting one costs more than the case. Cases that break the host
 * (a folder mode, a swapped directory, an absolute launch count) keep their own.
 */
function sharedHost(): { h: TestHost; runner: RecordingRunner } {
  const world = {} as { h: TestHost; runner: RecordingRunner };
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'launch-wiring-shared-'));
    world.runner = new RecordingRunner();
    world.h = await boot(world.runner, STALE_FIXED, dir);
  });
  afterAll(async () => {
    await world.h?.stop();
    await rm(dir, { recursive: true, force: true });
  });
  return world;
}

/** Start options every start of the current test adds (a ferret's own compaction choice rides the start, like v4's). */
let startExtras: Record<string, unknown> = {};

const start = async (h: TestHost, body: Record<string, unknown>) =>
  await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { mode: 'interactive', runtime: RUNTIME, harness: 'claude-code', ...startExtras, ...body },
  });
const idOf = (answer: { json<T>(): T }) => answer.json<{ id: string }>().id;

/** The settings file the harness wrote into the ferret's own home, which `--settings` names. */
const overlayOf = (h: TestHost, id: string): { env?: Record<string, string> } | undefined => {
  const text = h.rootText('agent-homes', `${id}/launch-settings.json`);
  return text === undefined ? undefined : (JSON.parse(text) as { env?: Record<string, string> });
};

/** What a case does to the launch folder; a clean folder is the folder as `folder()` makes it. */
type Plant = (directory: string) => Promise<void>;

/** A fresh, clean folder (its own `.claude`). */
const folder = async (name: string): Promise<string> => {
  const path = join(fixture, name);
  await mkdir(join(path, '.claude'), { recursive: true });
  return path;
};

const settings =
  (file: string, env: Record<string, string>): Plant =>
  async directory => {
    await writeFile(join(directory, '.claude', file), JSON.stringify({ env }));
  };

interface Outcome {
  readonly status: number;
  readonly body: string;
  /** Launches this drive made. */
  readonly launches: number;
  /** The ferret the drive launched, when it did. */
  readonly ferret?: string;
}

/** One way a launch happens, driven through the real service. `plant` is applied to the folder the launch is judged in. */
interface Row {
  readonly name: string;
  readonly drive: (h: TestHost, runner: RecordingRunner, name: string, plant: Plant) => Promise<Outcome>;
}

/** A move onto the ferret's own runtime (a Restart), WITH its request id. */
const ownRuntimeMove = async (h: TestHost, id: string) =>
  await h.request('POST', `/v1/ferrets/${id}/move`, {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { agent: RUNTIME },
  });

const outcome = (r: { status: number; body: string }, launches: number): Outcome => ({
  status: r.status,
  body: r.body,
  launches,
  ...(r.status < 300 ? { ferret: (JSON.parse(r.body) as { id: string }).id } : {}),
});

const ROWS: readonly Row[] = [
  {
    name: 'start',
    drive: async (h, runner, name, plant) => {
      const where = await folder(name);
      await plant(where);
      const before = runner.starts;
      const started = await start(h, { folder: where });
      return outcome(started, runner.starts - before);
    },
  },
  {
    // A revive relaunches in the folder as it is NOW: what is planted after the first start is judged.
    name: 'revive',
    drive: async (h, runner, name, plant) => {
      const where = await folder(name);
      const first = await start(h, { folder: where });
      expect(first.status).toBe(201);
      await h.settle();
      const id = idOf(first);
      expect(
        (await h.request('POST', `/v1/ferrets/${id}/stop`, { query: { how: 'now' }, body: {} })).status,
      ).toBeLessThan(300);
      await h.settle();
      await plant(where);
      const before = runner.starts;
      const resumed = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });
      return { status: resumed.status, body: resumed.body, launches: runner.starts - before, ferret: id };
    },
  },
  {
    // An adoption starts a ferret INTO a conversation that already exists: the harness resumes it. It EXISTS in the shared
    // pool (where Claude writes through each home's projects link, at Claude's spelling of the folder), so nothing needs
    // staging and no conversation plugin is composed (E17): an explicit continue of a transcript the harness proves absent
    // is refused, never started fresh, so a row that adopted a conversation nobody wrote could not launch at all.
    name: 'adopt',
    drive: async (h, runner, name, plant) => {
      const where = await folder(name);
      // Its own conversation each time: one host serves many adoptions, and a conversation belongs to one ferret.
      const adopted = randomUUID();
      h.state('claude-code').files.set(
        `history-pool/projects/${where.replaceAll(/[^a-zA-Z0-9]/gu, '-')}/${adopted}.jsonl`,
        '{"type":"user"}\n',
      );
      await plant(where);
      const before = runner.starts;
      const started = await start(h, { folder: where, harnessConversation: adopted });
      return outcome(started, runner.starts - before);
    },
  },
  {
    // A move onto the ferret's own runtime is a Restart: the in-flight gate refuses it (the pane here is unreadable)
    // before anything launches, and the folder is never the reason.
    name: 'move',
    drive: async (h, runner, name, plant) => {
      const where = await folder(name);
      const first = await start(h, { folder: where });
      expect(first.status).toBe(201);
      await h.settle();
      await plant(where);
      const before = runner.starts;
      const moved = await ownRuntimeMove(h, idOf(first));
      return { status: moved.status, body: moved.body, launches: runner.starts - before };
    },
  },
];

/** Folders that used to refuse a start (#1587): a project's own env and a repository layout nobody now reads. */
const NOT_REFUSED: readonly { readonly name: string; readonly plant: Plant }[] = [
  {
    name: 'settings.json sets the key the login leaves to the secret store',
    plant: settings('settings.json', { ANTHROPIC_API_KEY: '' }),
  },
  { name: 'settings.local.json sets it', plant: settings('settings.local.json', { ANTHROPIC_API_KEY: 'x' }) },
  {
    name: 'settings.local.json sets a key the login never named',
    plant: settings('settings.local.json', { SOME_OTHER_KEY: 'project-value' }),
  },
  {
    name: '.git is a symlink',
    plant: async directory => await symlink(join(fixture, 'elsewhere'), join(directory, '.git')),
  },
  {
    name: 'a worktree whose back-link cannot be proved',
    plant: async directory =>
      await writeFile(join(directory, '.git'), `gitdir: ${join(fixture, 'no-such-repo', '.git', 'worktrees', 'w')}\n`),
  },
];

describe.each(ROWS.map(row => [row.name, row] as const))('launch wiring: %s', (name, row) => {
  const isMove = name === 'move';
  const shared = sharedHost();

  test.each(NOT_REFUSED.map(c => [c.name, c] as const))(
    'a folder where %s is not refused: it launches, and the project’s env is the project’s',
    async (_case, planted) => {
      const { h, runner } = shared;

      const result = await row.drive(h, runner, `planted-${randomUUID()}`, planted.plant);

      if (isMove) {
        // The in-flight gate refuses first, whatever the folder; the folder is never the reason.
        expect(result.status).toBe(409);
        expect(JSON.parse(result.body)).toMatchObject({ code: 'move_refused' });
        expect((JSON.parse(result.body) as { error: string }).error).toContain('in-flight inventory');
        expect(result.launches).toBe(0);
        return;
      }
      expect(result.status).toBeLessThan(300);
      expect(result.launches).toBe(1);
      // Nothing of the login's environment is pinned over the project: the settings file carries no `env`.
      expect(overlayOf(h, result.ferret as string)?.env).toBeUndefined();
    },
  );

  test('a clean folder launches; the credential is in no argv and no login environment is in the private settings file', async () => {
    const { h, runner } = shared;

    const result = await row.drive(h, runner, `clean-${randomUUID()}`, async () => undefined);

    if (isMove) {
      expect(result.status).toBe(409);
      expect(JSON.parse(result.body)).toMatchObject({ code: 'move_refused' });
      expect((JSON.parse(result.body) as { error: string }).error).toContain('in-flight inventory');
      expect(result.launches).toBe(0);
      return;
    }
    expect(result.status).toBeLessThan(300);
    expect(result.launches).toBe(1);
    const spec = runner.specs.at(-1) as RunSpec;
    expect(JSON.stringify(spec.command)).not.toContain(TOKEN);
    expect(JSON.stringify(spec.command)).not.toContain('gateway.fixture');
    const home = (spec.command.find(part => part.startsWith('CLAUDE_CONFIG_DIR=')) as string).slice(
      'CLAUDE_CONFIG_DIR='.length,
    );
    // The argv names the settings file's path, never its content.
    expect(spec.command).toContain(`${home}/launch-settings.json`);
    // A stale fixed.json env (an earlier apply's pins) is never read into the launch.
    expect(overlayOf(h, result.ferret as string)?.env).toBeUndefined();
    expect(h.rootText('agent-homes', `${result.ferret as string}/launch-settings.json`)).not.toContain(TOKEN);
  });
});

describe('a start on no runtime', () => {
  test('launches without the fleet being consulted and with no env in the settings file', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);
    const where = await folder('norun');
    await settings('settings.local.json', { ANTHROPIC_API_KEY: '' })(where);

    const started = await h.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { mode: 'interactive', harness: 'claude-code', folder: where },
    });

    expect(started.status).toBe(201);
    expect(overlayOf(h, idOf(started))?.env).toBeUndefined();
    await h.stop();
  });
});

/** The rows that really launch (a move is refused by the in-flight gate here). */
const LAUNCHING = ROWS.filter(row => row.name !== 'move');

describe.each(LAUNCHING.map(row => [row.name, row] as const))('fast mode and compaction: %s', (_name, row) => {
  const shared = sharedHost();
  const overlay = (h: TestHost, id: string) =>
    JSON.parse(h.rootText('agent-homes', `${id}/launch-settings.json`) as string) as {
      fastMode?: boolean;
      autoCompactWindow?: number;
      env?: Record<string, string>;
    };
  const publish = (h: TestHost, compactAt: unknown, context: number | null = 1_000_000) =>
    h.putRoot(
      'fleet',
      'manifest.json',
      JSON.stringify({
        ...manifest,
        accounts: [
          {
            ...manifest.accounts[0],
            compactAt,
            models: [{ id: 'm', displayName: 'M', available: true, ...(context === null ? {} : { context }) }],
          },
        ],
      }),
    );

  test('a published account compactAt reaches the private settings file as autoCompactWindow, and no env beside it', async () => {
    const { h, runner } = shared;
    publish(h, 200_000);

    const result = await row.drive(h, runner, `compact-${randomUUID()}`, async () => undefined);

    expect(result.status).toBeLessThan(300);
    expect(result.launches).toBe(1);
    expect(overlay(h, result.ferret as string).autoCompactWindow).toBe(200_000);
    expect(overlay(h, result.ferret as string).env).toBeUndefined();
    // The value rides the private file only, never the argv.
    expect(JSON.stringify(runner.specs.at(-1)?.command)).not.toContain('200000');
  });

  test('compactAt auto on a model KNOWN to hold 1M writes the 1M window, so Claude’s 400k autocompact screen never appears', async () => {
    const { h, runner } = shared;
    publish(h, 'auto');

    const result = await row.drive(h, runner, `auto-${randomUUID()}`, async () => undefined);

    expect(result.status).toBeLessThan(300);
    expect(overlay(h, result.ferret as string).autoCompactWindow).toBe(1_000_000);
  });

  test.each([200_000, null])(
    'compactAt auto on a model whose window is %p (below 1M or unstated) adds no compaction setting: no window larger than the model can hold',
    async context => {
      const { h, runner } = shared;
      publish(h, 'auto', context);

      const result = await row.drive(h, runner, `auto-small-${randomUUID()}`, async () => undefined);

      expect(result.status).toBeLessThan(300);
      expect(overlay(h, result.ferret as string).autoCompactWindow).toBeUndefined();
    },
  );
});

describe.each(LAUNCHING.map(row => [row.name, row] as const))(
  '#1587 compaction keeps v4 resolveCompactAt: own value over the login default, capped by the model window: %s',
  (_name, row) => {
    const shared = sharedHost();
    const windowAt = (h: TestHost, id: string): number | undefined =>
      (JSON.parse(h.rootText('agent-homes', `${id}/launch-settings.json`) as string) as { autoCompactWindow?: number })
        .autoCompactWindow;
    /** Publishes a login whose default model `m` has this context window (absent: the catalog states none). */
    const publish = (h: TestHost, accountAt: number | 'auto', context: number | undefined) =>
      h.putRoot(
        'fleet',
        'manifest.json',
        JSON.stringify({
          ...manifest,
          accounts: [
            {
              ...manifest.accounts[0],
              compactAt: accountAt,
              defaultModel: 'm',
              models: [{ id: 'm', displayName: 'M', available: true, ...(context === undefined ? {} : { context }) }],
            },
          ],
        }),
      );
    const run = async (
      accountAt: number | 'auto',
      context: number | undefined,
      extras: Record<string, unknown> = {},
    ) => {
      startExtras = extras;
      const { h, runner } = shared;
      publish(h, accountAt, context);
      const result = await row.drive(h, runner, `compact-${randomUUID()}`, async () => undefined);
      expect(result.status).toBeLessThan(300);
      expect(result.launches).toBe(1);
      return windowAt(h, result.ferret as string);
    };

    test.each([200_000, 1_000_000])(
      'an account compactAt of %i larger than the model’s 128000 window falls back to Auto (nothing written)',
      async accountAt => {
        expect(await run(accountAt, 128_000)).toBeUndefined();
      },
    );

    test('the same cap holds for a model the start NAMED', async () => {
      expect(await run(200_000, 128_000, { model: 'm' })).toBeUndefined();
    });

    test('a value that fits the window is written as is, and equal to the window fits', async () => {
      expect(await run(400_000, 1_000_000)).toBe(400_000);
      expect(await run(128_000, 128_000)).toBe(128_000);
    });

    test('a model whose catalog states no window has an UNKNOWN one: no compact-at override is written, never a guessed 200k', async () => {
      expect(await run(1_000_000, undefined)).toBeUndefined();
      expect(await run(200_000, undefined)).toBeUndefined();
      expect(await run(100_000, undefined)).toBeUndefined();
    });

    test('a [1m] model selector states a 1M window even when the catalog says less', async () => {
      expect(await run(400_000, 128_000, { model: 'm[1m]' })).toBe(400_000);
    });

    test('a ferret’s own value overrides the account default', async () => {
      expect(await run(200_000, 1_000_000, { compactAt: 300_000 })).toBe(300_000);
    });

    test('a ferret’s own Auto suppresses a numeric account default: a model known to hold 1M gets the 1M window, any other nothing', async () => {
      expect(await run(200_000, 1_000_000, { compactAt: 'auto' })).toBe(1_000_000);
      expect(await run(200_000, 200_000, { compactAt: 'auto' })).toBeUndefined();
    });

    test('an account default of auto on a model known to hold 1M writes the 1M window (the 400k screen); on a smaller or unstated window nothing', async () => {
      expect(await run('auto', 1_000_000)).toBe(1_000_000);
      expect(await run('auto', 128_000)).toBeUndefined();
      expect(await run('auto', undefined)).toBeUndefined();
    });

    if (row.name === 'revive') {
      test('a ferret’s own number the model can no longer honour gives Auto on a LATER relaunch; the account default is not used in its place', async () => {
        startExtras = { compactAt: 250_000 };
        const { h, runner } = shared;
        publish(h, 100_000, 1_000_000);
        // Planted after the stop and before the resume: the model's window shrinks under the ferret's own 250k.
        const result = await row.drive(h, runner, `shrunk-${randomUUID()}`, async () => {
          publish(h, 100_000, 128_000);
        });
        expect(result.status).toBeLessThan(300);
        expect(result.launches).toBe(1);
        expect(windowAt(h, result.ferret as string)).toBeUndefined();
      });
    } else {
      // v4's `checkCompactAt` on the plan's window, before the callsign was kept or anything written: an EXPLICIT start
      // value the model cannot honour is a refusal, not a quiet Auto. (The default and a relaunch still fall back.)
      test.each([500_000, 128_001])(
        'a start’s OWN number of %i larger than the 128k window is REFUSED with v4’s sentence, and nothing launches',
        async own => {
          startExtras = { compactAt: own };
          const { h, runner } = shared;
          publish(h, 100_000, 128_000);
          const result = await row.drive(h, runner, `oversized-${randomUUID()}`, async () => undefined);
          expect(result.status).toBe(409);
          expect(result.launches).toBe(0);
          expect(result.body).toContain(
            `${own === 500_000 ? '500k' : '128,001'} is larger than this model's 128k window, so it could never trigger. Pick 128k or less.`,
          );
        },
      );

      test('an explicit start value that EQUALS the window, or auto, is not refused', async () => {
        expect(await run(100_000, 128_000, { compactAt: 128_000 })).toBe(128_000);
        expect(await run(100_000, 128_000, { compactAt: 'auto' })).toBeUndefined();
      });

      test('an explicit start value on a model with NO stated window is not refused and writes nothing: its window is unknown', async () => {
        expect(await run(100_000, undefined, { compactAt: 200_000 })).toBeUndefined();
        expect(await run(100_000, undefined, { compactAt: 900_000 })).toBeUndefined();
      });
    }

    test('a ferret’s own number applies where the account default is Auto', async () => {
      expect(await run('auto', 1_000_000, { compactAt: 250_000 })).toBe(250_000);
    });
  },
);

describe('#1587 a ferret’s own compaction choice in its session config reaches a resume', () => {
  test('config.json compactAt (what the compact-at action edits) overrides the account default on the next launch', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);
    h.putRoot(
      'fleet',
      'manifest.json',
      JSON.stringify({
        ...manifest,
        accounts: [
          {
            ...manifest.accounts[0],
            compactAt: 200_000,
            models: [{ id: 'm', displayName: 'M', available: true, context: 1_000_000 }],
          },
        ],
      }),
    );
    const first = await start(h, { folder: await folder('config-own') });
    expect(first.status).toBe(201);
    await h.settle();
    const id = idOf(first);
    expect(
      (await h.request('POST', `/v1/ferrets/${id}/stop`, { query: { how: 'now' }, body: {} })).status,
    ).toBeLessThan(300);
    await h.settle();
    const state = h.state('ferrets');
    const raw = JSON.parse(state.raw(FerretConfigFile, id) as string) as Record<string, unknown>;
    state.plant(FerretConfigFile, JSON.stringify({ ...raw, compactAt: 350_000 }), id);

    const resumed = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });

    expect(resumed.status).toBe(200);
    expect(
      (JSON.parse(h.rootText('agent-homes', `${id}/launch-settings.json`) as string) as { autoCompactWindow?: number })
        .autoCompactWindow,
    ).toBe(350_000);
    await h.stop();
  });
});

describe('#1587 fast mode through the production start', () => {
  const overlay = (h: TestHost, id: string) =>
    JSON.parse(h.rootText('agent-homes', `${id}/launch-settings.json`) as string) as {
      fastMode?: boolean;
      env?: Record<string, string>;
    };

  test('fast: true writes fastMode, and a stop/resume keeps it', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);

    const first = await start(h, { folder: await folder('fast'), fast: true });
    expect(first.status).toBe(201);
    await h.settle();
    const id = idOf(first);
    expect(overlay(h, id).fastMode).toBe(true);
    expect(overlay(h, id).env).toBeUndefined();
    expect(
      (await h.request('POST', `/v1/ferrets/${id}/stop`, { query: { how: 'now' }, body: {} })).status,
    ).toBeLessThan(300);
    await h.settle();
    // The overlay is rewritten at every launch: remove it so the resume has to put fastMode back.
    h.putRoot('agent-homes', `${id}/launch-settings.json`, '{}');
    const resumed = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });

    expect(resumed.status).toBe(200);
    expect(overlay(h, id).fastMode).toBe(true);
    expect(overlay(h, id).env).toBeUndefined();
    await h.stop();
  });

  test('a start that does not name fast mode leaves it to Claude', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);

    const started = await start(h, { folder: await folder('nofast') });

    expect(started.status).toBe(201);
    expect(overlay(h, idOf(started)).fastMode).toBeUndefined();
    await h.stop();
  });
});

describe('#1587 a move on a record a v4 session left', () => {
  test('a freshly started 5.0 record is usable, so a move onto its own runtime reaches the gate: 409 move_refused, nothing launches', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);
    const first = await start(h, { folder: await folder('fresh-move') });
    expect(first.status).toBe(201);
    await h.settle();
    const before = runner.starts;

    const moved = await ownRuntimeMove(h, idOf(first));

    expect(moved.status).toBe(409);
    expect(JSON.parse(moved.body)).toMatchObject({ code: 'move_refused' });
    expect(runner.starts - before).toBe(0);
    await h.stop();
  });

  test('a move without its request id never reaches the move subsystem (400 missing_request_id)', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);
    const first = await start(h, { folder: await folder('no-header-move') });
    await h.settle();

    const moved = await h.request('POST', `/v1/ferrets/${idOf(first)}/move`, { body: { agent: RUNTIME } });

    expect(moved.status).toBe(400);
    expect(JSON.parse(moved.body)).toMatchObject({ code: 'missing_request_id' });
    await h.stop();
  });
});

describe('#1586 model provenance across a lifecycle sequence, on the real path', () => {
  const modelArguments = (spec: RunSpec | undefined): readonly string[] => {
    const at = spec?.command.indexOf('--model') ?? -1;
    return at < 0 || spec === undefined ? [] : [spec.command[at + 1] as string];
  };

  test('a model the start asked for survives a stop/resume, and one it did not ask for stays unpinned', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);

    const picked = await start(h, { folder: await folder('picked'), model: 'kimi-k3' });
    const defaulted = await start(h, { folder: await folder('defaulted') });
    expect(picked.status).toBe(201);
    expect(defaulted.status).toBe(201);
    await h.settle();
    // The launch whose home (CLAUDE_CONFIG_DIR) is this ferret's.
    const launchOf = (id: string): RunSpec | undefined =>
      runner.specs.findLast(spec =>
        spec.command.some(part => part.startsWith('CLAUDE_CONFIG_DIR=') && part.endsWith(`/${id}`)),
      );
    const pickedId = idOf(picked);
    const defaultedId = idOf(defaulted);
    expect(modelArguments(launchOf(pickedId))).toEqual(['kimi-k3']);
    expect(modelArguments(launchOf(defaultedId))).toEqual([]);

    for (const id of [pickedId, defaultedId]) {
      expect(
        (await h.request('POST', `/v1/ferrets/${id}/stop`, { query: { how: 'now' }, body: {} })).status,
      ).toBeLessThan(300);
      await h.settle();
      expect((await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).status).toBe(200);
      await h.settle();
    }

    expect(modelArguments(launchOf(pickedId))).toEqual(['kimi-k3']);
    expect(modelArguments(launchOf(defaultedId))).toEqual([]);
    await h.stop();
  });
});

/** The folders between FY_HOME and a ferret's home, as the testing host names them (home-relative; `''` is FY_HOME). */
const CHAIN: readonly (readonly [string, string])[] = [
  ['FY_HOME', ''],
  ['state', 'state'],
  ['the plugin’s state folder', 'state/claude-code'],
  ['agent-homes', 'state/claude-code/agent-homes'],
];

describe.each(LAUNCHING.map(row => [row.name, row] as const))(
  '#1587 the directory chain and the bound folder, on the one launch path: %s',
  (name, row) => {
    test.each(CHAIN)(
      'a %s writable by everyone (0777) refuses the launch with its reason, and the runner is not called',
      async (_label, component) => {
        const runner = new RecordingRunner();
        const h = await boot(runner);

        // A revive judges the chain at its resume; a start and an adoption at the start.
        const result = await row.drive(h, runner, `chain-${randomUUID()}`, async () => {
          h.setHomeFolder(component, { mode: 0o777 });
        });

        expect(result.status).toBeGreaterThanOrEqual(400);
        expect(result.body).toContain('writable by its group or by everyone');
        expect(result.launches).toBe(0);
        await h.stop();
      },
    );

    test('a folder owned by another user, or replaced by a link, in the chain refuses too', async () => {
      for (const facts of [{ owner: 4242 }, { link: true as const }]) {
        const runner = new RecordingRunner();
        const h = await boot(runner);

        const result = await row.drive(h, runner, `chain-${randomUUID()}`, async () => {
          h.setHomeFolder('state/claude-code', facts);
        });

        expect(result.status).toBeGreaterThanOrEqual(400);
        expect(result.launches).toBe(0);
        await h.stop();
      }
    });

    // The launch folder's identity is bound where it is first checked and re-verified as the last step before the harness.
    // Fault injection runs when \`launch.parts\` is asked: after \`start.decide\` has judged the folder, before the harness.
    const SWAPS: readonly (readonly [string, (h: TestHost, folder: string) => void])[] = [
      [
        'a link into the state home put where the project was',
        (h, folder) => h.setDirectory(folder, '/test-home/state'),
      ],
      ['a different directory put at the same path', (h, folder) => h.replaceDirectory(folder)],
      ['a link to another directory put where the project was', (h, folder) => h.setDirectory(folder, '/elsewhere')],
    ];
    test.each(SWAPS)('%s after the folder was checked starts nothing', async (_label, swap) => {
      let h: TestHost | undefined;
      let where = '';
      const underTest = name === 'revive' ? 2 : 1;
      atLaunch = launch => {
        if (launch === underTest && h !== undefined) swap(h, where);
      };
      const runner = new RecordingRunner();
      h = await boot(runner);

      const result = await row.drive(h, runner, `swap-${randomUUID()}`, async directory => {
        where = directory;
      });

      expect(launchesAsked).toBe(underTest);
      expect(result.status).toBeGreaterThanOrEqual(400);
      expect(result.body).toContain('no longer what was checked');
      expect(result.launches).toBe(0);
      await h.stop();
    });

    test('an unchanged folder launches (the verify is not a refusal in disguise)', async () => {
      const runner = new RecordingRunner();
      const h = await boot(runner);

      const result = await row.drive(h, runner, `same-${randomUUID()}`, async () => undefined);

      expect(result.status).toBeLessThan(300);
      expect(result.launches).toBe(1);
      await h.stop();
    });
  },
);

// An EXPLICIT start compactAt is judged even when no runtime facts name the model's window (no runtime asked for, or one
// that is not published): such a model's window is UNKNOWN, so only the floor is judged. Mounted start requests.
describe.each([
  { label: 'no runtime named', runtime: undefined },
  { label: 'a runtime that is not published', runtime: UNPUBLISHED },
])('an explicit start compactAt with $label', ({ runtime }) => {
  test('below the floor is refused before anything is written or started, and no window ceiling is guessed', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);
    try {
      const answer = await start(h, { folder: await folder('unknown-runtime'), runtime, compactAt: 1_000 });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.body).toContain('100k tokens or more');
      expect(runner.starts).toBe(0);
      const large = await start(h, { folder: await folder('unknown-large'), runtime, compactAt: 500_000 });
      expect(large.status).toBeLessThan(300);
    } finally {
      await h.stop();
    }
  });

  test('within the ceiling still starts, and Auto is never judged', async () => {
    const runner = new RecordingRunner();
    const h = await boot(runner);
    try {
      const within = await start(h, { folder: await folder('unknown-within'), runtime, compactAt: 150_000 });
      expect(within.status).toBeLessThan(300);
      const auto = await start(h, { folder: await folder('unknown-auto'), runtime, compactAt: 'auto' });
      expect(auto.status).toBeLessThan(300);
      expect(runner.starts).toBe(2);
    } finally {
      await h.stop();
    }
  });
});

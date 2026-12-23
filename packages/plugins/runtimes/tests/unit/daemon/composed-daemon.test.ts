/**
 * The Runtimes daemon as it is COMPOSED (`hostAssembly`, the daemon's default) through the kernel's test host: its
 * config and Logins are the host's fakes, and the `fleet` / `harness-home` roots are the kernel's REAL fenced roots over a
 * temp folder (never a real home), so the fleet folder a change writes is a folder this test can read.
 *
 * What is under test is the composition: a catalogue read answers real data, a real apply writes `manifest.json` and the
 * runtime's home through the provisioner and its config files through `writeAll`, the S43 / S144 fences and the S67 gate
 * hold through the routes, and a seam that is unavailable still answers in a sentence.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { RuntimesHarnessKit } from '../../../contract/index.ts';
import { claudeRuntimesKit } from '../../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../../codex/daemon/lib/runtimes-kit/index.ts';
import { mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AutoResumeDecide, FerretsChanged } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { type DaemonImplementation, definePlugin, type HookInvoker, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { type ModelCatalogSourcesView, ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import { LoginPaused, LoginResumed } from '@ferretry/plugin-usage/contract';
import type { Instant } from '@ferretry/std';
import type { ChildHandle, KernelPorts } from '@ferretry/kernel/contract';
import {
  type MachineBrowserPorts,
  PROFILE_COMPONENTS_KEY,
  ProfileClaudeSettingsSource,
  ProfileCodexSettingsSource,
  PROFILE_ITEMS,
  RuntimeHomeUnreadable,
  RuntimesPort,
} from '../../../contract/index.ts';
import { buildFleetManifest } from '../../../daemon/lib/manifest.ts';
import { endedSeams, fileAssembly, secretNamesOver } from '../../../daemon/host-assembly.ts';
import { hostAssembly, type RuntimesAssembler, runtimesDaemon, unavailableAssembly } from '../../../daemon/index.ts';
import { AUTO_RESUME_SWITCH_UNREAD } from '../../../daemon/lib/service/auto-resume-answer.ts';
import { FleetPublication } from '../../../daemon/lib/service/publication.ts';
import { UNAVAILABLE } from '../../../daemon/lib/service/assembly.ts';
import { cleanupWorlds, fleetWorld, type FleetWorld } from '../support/fleet-world.ts';

afterEach(cleanupWorlds);

/** A sign-in's bytes: a test only ever asks whether they travelled. */
const INERT = 'INERT_SIGN_IN_FIXTURE';

const CONFIG = {
  runtimes: { 'claude-default': { login: 'claude-you', profile: 'default' } },
  profiles: { default: { contents: ['modelSets/heavy'] } },
  'model-sets': { heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
};

interface Composed {
  readonly host: TestHost;
  readonly world: FleetWorld;
  readonly stubbed: string[];
}

/** A harness plugin's kit per harness; a key present with `undefined` is a plugin that offers none. */
type HarnessKits = { claude?: RuntimesHarnessKit | undefined; codex?: RuntimesHarnessKit | undefined };

/** Synthetic settings collections carrying the real kits offered by the harness settings sources. */
function settingsOwners(kits: HarnessKits = {}): DaemonImplementation<any>[] {
  return (
    [
      [
        'claude-code',
        ProfileClaudeSettingsSource,
        'runtimes.components.settings.claude:components',
        'claude' in kits ? kits.claude : claudeRuntimesKit,
      ],
      [
        'codex',
        ProfileCodexSettingsSource,
        'runtimes.components.settings.codex:components',
        'codex' in kits ? kits.codex : codexRuntimesKit,
      ],
    ] as const
  ).map(
    ([id, hook, name, kit]) =>
      implementDaemon(
        definePlugin({
          id,
          title: id,
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook, key: PROFILE_COMPONENTS_KEY }] },
        }),
        { build: () => ({ hooks: { [name]: { kit, list: async () => [], read: async () => undefined } } }) } as never,
      ) as DaemonImplementation<any>,
  );
}

/** The composed daemon over the real roots of a fleet world; `assemble` swaps the composition (the unavailable one). */
async function compose(
  options: {
    readonly assemble?: RuntimesAssembler;
    readonly config?: Record<string, unknown>;
    readonly logins?: ReturnType<typeof sampleLogin>[];
    readonly executables?: readonly string[];
    /** A harness plugin's kit, when a test wants it partial. */
    readonly kits?: HarnessKits;
    readonly ferrets?: FakeFerrets;
    readonly vault?: FakeVault;
    readonly sources?: ModelCatalogSourcesView;
    /** Answers `kernel.spawn.run` (the default starts nothing and answers empty). */
    readonly run?: (program: string, args: readonly string[]) => { exitCode: number; stdout: string; stderr: string };
    /** Answers `kernel.spawn.start`: what a package manager run would be. Absent: a start fails, as it always did. */
    readonly start?: (program: string, args: readonly string[]) => ChildHandle;
  } = {},
): Promise<Composed> {
  const world = await fleetWorld();
  const composedLogins = fakeLogins(options.logins ?? [sampleLogin('claude-you', { store: 'ferretry' })]);
  if (options.sources !== undefined) composedLogins.setModelSources(options.sources);
  // Logins keeps the Ferretry-kept login under state/logins/credentials: the store a wrapper is signed in through.
  composedLogins.setLaunchStores([
    {
      id: 'claude-you',
      variables: {
        CLAUDE_SECURESTORAGE_CONFIG_DIR: join(dirname(world.fleet), 'state', 'logins', 'credentials', 'claude-you'),
      },
    },
  ]);
  const stubbed: string[] = [];
  const real: RuntimesAssembler = ctx =>
    (options.assemble ?? hostAssembly)({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never);
  const host = await testHost({
    plugins: [...settingsOwners(options.kits), runtimesDaemon(real) as DaemonImplementation<any>],
    fakes: {
      ferrets: options.ferrets ?? new FakeFerrets(),
      logins: composedLogins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: options.vault ?? new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    config: options.config ?? CONFIG,
    ownerHome: world.person,
    executables: options.executables ?? ['/fixture/bin/claude', '/fixture/bin/codex'],
    searchPath: '/fixture/bin',
    // A stub for every spawn: nothing is ever started, and a test sees what was asked.
    spawn: (program, args) => {
      stubbed.push([program, ...args].join(' '));
      return (options.run?.(program, args) ?? { code: 0, stdout: '', stderr: '' }) as never;
    },
    ...(options.start === undefined
      ? {}
      : {
          start: (program: string, args: readonly string[]) => {
            stubbed.push(`start ${[program, ...args].join(' ')}`);
            return options.start!(program, args);
          },
        }),
  });
  return { host, world, stubbed };
}

const put = (name: string, extra: Record<string, unknown> = {}) => ({
  change: {
    kind: 'runtime.put',
    name,
    credential: 'claude-you',
    profile: 'default',
    create: true,
    addAnother: true,
    ...extra,
  },
});

/** A `machine.settings` change as a client sends it: every machine setting together, with the ones named here moved. */
const MACHINE_SETTINGS = (moved: Record<string, unknown>) => ({
  kind: 'machine.settings',
  defaultRuntime: null,
  browserPorts: 'random',
  browserFirewallFailure: 'warn',
  autoResume: true,
  ...moved,
});

/** Stages a change and applies it as the owner; answers the apply's response. */
async function stageAndApply(host: TestHost, body: unknown) {
  const staged = await host.request('POST', '/v1/runtimes/proposals', { body });
  expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
  const { id } = staged.json<{ id: string }>();
  return await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
}

describe('a catalogue read through the composed daemon', () => {
  it('answers real data from the files, not the plain sentence of an unavailable assembly', async () => {
    const { host } = await compose();

    const machine = await host.request('GET', '/v1/runtimes/machine');
    const runtimes = await host.request('GET', '/v1/runtimes');
    const profiles = await host.request('GET', '/v1/runtimes/profiles');

    expect(machine.status).toBe(200);
    expect(machine.json<{ setUp: boolean; format: string }>()).toMatchObject({ setUp: true, format: 'present' });
    expect(runtimes.status).toBe(200);
    expect(JSON.stringify(runtimes.json())).toContain('claude-default');
    expect(profiles.status).toBe(200);
    expect(JSON.stringify(profiles.json())).toContain('modelSets/heavy');
  });

  it('names the machine by the daemon’s own name and carries what the last auto-resume pass did', async () => {
    const ferrets = new FakeFerrets();
    const none = await compose({ ferrets });
    const before = (await none.host.request('GET', '/v1/runtimes/machine')).json<{
      name: string;
      lastAutoResume: unknown;
    }>();
    ferrets.setLastAutoResume({
      at: '2027-01-15T08:00:00.000Z' as Instant,
      resumed: 2,
      skipped: [{ sessionId: 'ses-9', reason: 'its login needs sign-in' }],
    });
    const after = (await none.host.request('GET', '/v1/runtimes/machine')).json<{
      name: string;
      lastAutoResume: unknown;
    }>();

    // `fy machine` printed "this machine" and no restart line, whatever the host was called or had done.
    expect(before.name).not.toBe('this machine');
    expect(before.lastAutoResume).toBeNull();
    expect(after.name).toBe(before.name);
    expect(after.lastAutoResume).toEqual({
      at: '2027-01-15T08:00:00.000Z',
      resumed: 2,
      skipped: [{ sessionId: 'ses-9', reason: 'its login needs sign-in' }],
    });
  });

  it('answers in a sentence, not a stack, when the composition falls back to the unavailable assembly (fail closed)', async () => {
    const { host } = await compose({ assemble: unavailableAssembly });

    const machine = await host.request('GET', '/v1/runtimes/machine');

    expect(machine.status).toBe(409);
    expect(machine.json<{ error: string }>().error).toContain(UNAVAILABLE);
  });

  it('does not take the machine down for a runtime whose login is not there: that runtime is unavailable and not listed', async () => {
    const { host } = await compose({ logins: [] });

    const machine = await host.request('GET', '/v1/runtimes/machine');

    expect(machine.status).toBe(200);
    expect(JSON.stringify(machine.json())).not.toContain('uses unknown credential');
    expect(JSON.stringify(machine.json())).not.toContain('claude-default');
  });
});

describe('a machine export through the composed daemon', () => {
  it('copies this machine once the kernel knows who it is: the bundle is answered, not "still starting"', async () => {
    const { host } = await compose();

    const exported = await host.request('GET', '/v1/runtimes/export');

    expect([exported.status, exported.status === 200 ? '' : JSON.stringify(exported.json())]).toEqual([200, '']);
    expect(exported.body).not.toContain('still starting');
  });
});

describe('a real apply through the composed daemon', () => {
  it('R-0295 writes fleet/manifest.json and the runtime’s home through the provisioner, and its file through writeAll', async () => {
    const { host, world } = await compose();

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    expect(applied.json<{ outcome: string }>().outcome).toBe('applied');
    const manifest = JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as {
      runtimes: { name: string; wrapper: string }[];
      accounts: { home: string }[];
    };
    expect(manifest.runtimes.map(runtime => runtime.name).toSorted()).toEqual(['claude-default', 'claude-work']);
    // One harness home per runtime under fleet/homes/<id>, each a real folder the manifest names.
    expect(manifest.accounts).toHaveLength(2);
    for (const account of manifest.accounts) expect((await stat(account.home)).isDirectory()).toBe(true);
    expect((await readdir(join(world.fleet, 'homes'))).length).toBe(2);
    // The wrappers are published in bin/, and the config file landed all-or-none in the host's config.
    expect((await readdir(join(world.fleet, 'bin'))).toSorted()).toEqual(['claude-default', 'claude-work']);
    const list = await host.request('GET', '/v1/runtimes');
    expect(JSON.stringify(list.json())).toContain('claude-work');
    // A Claude home runs `fy statusline` (Runtimes' own copy of the one spelling), and the wrapper execs the located claude.
    const homeFiles = await readdir(manifest.accounts[0]?.home ?? '');
    const settings = await Promise.all(
      homeFiles
        .filter(name => name.endsWith('.json'))
        .map(async name => await readFile(join(manifest.accounts[0]?.home ?? '', name), 'utf8')),
    );
    expect(settings.join('\n')).toContain("'fy' statusline");
    expect(await readFile(join(world.fleet, 'bin', 'claude-work'), 'utf8')).toContain('/fixture/bin/claude');
  });

  it('S144 a real apply links a login’s sign-in folder and never copies or reads it: its bytes are in no home, no wrapper and no manifest', async () => {
    const { host, world } = await compose();
    const store = join(dirname(world.fleet), 'state', 'logins', 'credentials', 'claude-you');
    await mkdir(store, { recursive: true });
    await writeFile(join(store, '.credentials.json'), INERT);

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    const everything = async (folder: string): Promise<string[]> => {
      const found: string[] = [];
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) found.push(...(await everything(path)));
        else found.push(await readFile(path, 'utf8'));
      }
      return found;
    };
    for (const folder of ['homes', 'bin'])
      expect((await everything(join(world.fleet, folder))).join('\n')).not.toContain(INERT);
    expect(await readFile(join(world.fleet, 'manifest.json'), 'utf8')).not.toContain(INERT);
    expect(JSON.stringify(applied.json())).not.toContain(INERT);
  });

  it('answers the daemon’s DEFAULT composition with real data too (the unavailable assembly is no longer the default)', async () => {
    const host = await testHost({
      plugins: [runtimesDaemon() as DaemonImplementation<any>],
      fakes: {
        ferrets: new FakeFerrets(),
        logins: fakeLogins([sampleLogin('claude-you', { store: 'ferretry' })]),
        loginChanges: fakeLoginChanges(),
        loginEnvImport: fakeLoginEnvImport(),
        vault: new FakeVault(),
      },
      gate: new StandInAdmission(() => ownerStanding()),
      config: CONFIG,
    });

    const machine = await host.request('GET', '/v1/runtimes/machine');

    expect(machine.status).toBe(200);
    expect(machine.json<{ setUp: boolean }>().setUp).toBe(true);
  });

  it('names each tool the host’s lookup found, and the command to run for one it did not', async () => {
    const found = await compose();
    const missing = await compose({ executables: [] });

    const withTools = (await found.host.request('GET', '/v1/runtimes/setup/scan')).json<{
      tools: { harness: string; installed: boolean }[];
    }>();
    const withoutTools = (await missing.host.request('GET', '/v1/runtimes/setup/scan')).json<{
      tools: { harness: string; installed: boolean }[];
    }>();

    expect(withTools.tools.map(tool => [tool.harness, tool.installed])).toEqual([
      ['claude-code', true],
      ['codex', true],
    ]);
    expect(withoutTools.tools.map(tool => [tool.harness, tool.installed])).toEqual([
      ['claude-code', false],
      ['codex', false],
    ]);
  });

  describe.each([
    ['claude', 'claude-code'],
    ['codex', 'codex'],
  ] as const)('%s, whose plugin offers no kit at all', (word, key) => {
    const absent = { kits: { [word]: undefined } };

    it('answers the scan with a typed 409 refusal, not the unreadable one', async () => {
      const { host } = await compose(absent);
      const scan = await host.request('GET', '/v1/runtimes/setup/scan');
      expect(scan.status).toBe(409);
      expect(scan.json<{ error: string; code: string }>()).toMatchObject({
        error: `${word} is not supported here`,
        code: 'fleet_setup_refused',
      });
    });

    it('answers a staged import with a typed 409 refusal, not an internal error', async () => {
      const { host } = await compose(absent);
      const staged = await host.request('POST', '/v1/runtimes/proposals', {
        body: { change: { kind: 'setup.import', include: [key] } },
      });
      expect(staged.status).toBe(409);
      expect(staged.json<{ error: string; code: string }>()).toMatchObject({
        error: `${word} is not supported here`,
        code: 'fleet_change_refused',
      });
    });
  });

  describe.each([
    ['claude', 'claude-code', claudeRuntimesKit],
    ['codex', 'codex', codexRuntimesKit],
  ] as const)('%s, whose plugin gives no import harvest', (word, key, kit) => {
    const partial = { kits: { [word]: { ...kit, harvest: undefined } } };

    it('answers the scan with a typed 409 refusal, never an internal error', async () => {
      const { host } = await compose(partial);
      const scan = await host.request('GET', '/v1/runtimes/setup/scan');
      expect(scan.status).toBe(409);
      expect(scan.json<{ error: string; code: string }>()).toMatchObject({
        error: `${word} is not supported here`,
        code: 'fleet_setup_refused',
      });
    });

    it('answers a staged import with a typed 409 refusal and stages nothing', async () => {
      const { host } = await compose(partial);
      const staged = await host.request('POST', '/v1/runtimes/proposals', {
        body: { change: { kind: 'setup.import', include: [key] } },
      });
      expect(staged.status).toBe(409);
      expect(staged.json<{ error: string; code: string }>()).toMatchObject({
        error: `${word} is not supported here`,
        code: 'fleet_change_refused',
      });
    });
  });

  describe('two harnesses requested, the second one losing its harvest after the scan', () => {
    /** Claude's real kit with a counter on its harvest; Codex scans fine but cannot harvest. */
    const counted = () => {
      const calls = { harvest: 0 };
      const claude = {
        ...claudeRuntimesKit,
        harvest: (...args: Parameters<NonNullable<RuntimesHarnessKit['harvest']>>) => {
          calls.harvest += 1;
          return claudeRuntimesKit.harvest!(...args);
        },
      };
      return { calls, kits: { claude, codex: { ...codexRuntimesKit, harvest: undefined } } };
    };

    it('refuses the scan with the typed 409 and runs no harvest at all', async () => {
      const { calls, kits } = counted();
      const { host } = await compose({ kits });
      const scan = await host.request('GET', '/v1/runtimes/setup/scan');
      expect(scan.status).toBe(409);
      expect(scan.json<{ code: string }>().code).toBe('fleet_setup_refused');
      expect(calls.harvest).toBe(0);
    });

    it('refuses the staged import with the typed 409 and runs no harvest at all', async () => {
      const { calls, kits } = counted();
      const { host } = await compose({ kits });
      const staged = await host.request('POST', '/v1/runtimes/proposals', {
        body: { change: { kind: 'setup.import', include: ['claude-code', 'codex'] } },
      });
      expect(staged.status).toBe(409);
      expect(staged.json<{ code: string }>().code).toBe('fleet_change_refused');
      expect(calls.harvest).toBe(0);
    });
  });

  describe('an install through the registered wiring (route -> host assembly -> installer)', () => {
    const closed = (text = '') =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (text !== '') controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      });
    const manager = (): ChildHandle => ({
      pid: 1,
      stdout: closed('==> Installed claude-code\n'),
      stderr: closed(),
      write: () => undefined,
      kill: () => undefined,
      exited: Promise.resolve(0),
      pipes: [],
      closePipes: () => undefined,
    });
    /** A macOS with Homebrew and no tool: the plan for Claude is the `brew` cask command. */
    const mac = () =>
      compose({
        executables: ['/fixture/bin/brew'],
        run: program => ({ exitCode: 0, stdout: program === 'uname' ? 'Darwin\n' : '', stderr: '' }),
        start: manager,
      });
    const shownCommand = async (host: TestHost): Promise<string> => {
      const scan = await host.request('GET', '/v1/runtimes/setup/scan');
      const claude = scan
        .json<{ tools: { harness: string; install?: { kind: string; command?: string } }[] }>()
        .tools.find(tool => tool.harness === 'claude-code');
      expect(claude?.install?.kind).toBe('runnable');
      return claude?.install?.command ?? '';
    };

    it('refuses a plan that changed since it was shown, and starts nothing', async () => {
      const { host, stubbed } = await mac();
      const command = await shownCommand(host);
      stubbed.length = 0;

      const refused = await host.request('POST', '/v1/runtimes/machine/tools/install', {
        body: { harnesses: ['claude-code'], shown: [{ harness: 'claude-code', command: `${command} --stale` }] },
      });

      expect(refused.status).toBe(409);
      expect(refused.json<{ error: string }>().error).toContain('is not the one that was shown');
      expect(stubbed.filter(call => call.startsWith('start '))).toEqual([]);
    });

    it('runs the checked plan when the shown command matches the fresh one', async () => {
      const { host, stubbed } = await mac();
      const command = await shownCommand(host);
      stubbed.length = 0;

      const ran = await host.request('POST', '/v1/runtimes/machine/tools/install', {
        body: { harnesses: ['claude-code'], shown: [{ harness: 'claude-code', command }] },
      });

      expect(ran.status).toBe(200);
      expect(stubbed.filter(call => call.startsWith('start '))).toEqual([
        'start /fixture/bin/brew install --cask claude-code',
      ]);
    });
  });

  it('K4-1 refuses a native runtime name with a space or a capital in one sentence naming the rule, never a 500, and nothing is written', async () => {
    const { host, world } = await compose();

    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: put('Ferretry strict', { harness: 'ferretry-strict' }),
    });

    expect(staged.status).toBe(409);
    expect(staged.json()).toMatchObject({
      code: 'runtime_refused',
      error: 'Use only letters, digits and dashes. Use Ferretry-strict?',
    });
    expect(JSON.stringify((await host.request('GET', '/v1/runtimes')).json())).not.toContain('Ferretry strict');
    expect(await readdir(world.fleet)).not.toContain('manifest.json');
  });

  it('C2 refuses a change in a sentence while a part of the model stands in, BEFORE any file is written: the runtime file is absent and the next apply does not publish it', async () => {
    const { host, world } = await compose({
      config: { ...CONFIG, profiles: { default: { contents: ['modelSets/heavy', 'mcp/github'] } } },
    });

    // Refused when it is proposed: no proposal exists to be applied, and the sentence is true.
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });

    expect(staged.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(staged.json())).toContain('could not be read from the Runtimes plugin');
    expect(JSON.stringify(staged.json())).toContain('mcp component');
    expect(JSON.stringify(staged.json())).toContain('github');
    expect(JSON.stringify(staged.json())).toContain('nothing was changed');
    // The file the sentence says was not written is absent: the runtime is nowhere in the configuration or the fleet.
    expect(JSON.stringify((await host.request('GET', '/v1/runtimes')).json())).not.toContain('claude-work');
    expect(await readdir(world.fleet)).not.toContain('manifest.json');

    // The stand-in goes away; an unrelated change applies, and publishes only what was applied.
    host.setConfig('profiles', { default: { contents: ['modelSets/heavy'] } });
    const applied = await stageAndApply(host, put('claude-two'));
    expect(applied.status).toBe(200);
    const manifest = JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as {
      runtimes: { name: string }[];
    };
    expect(manifest.runtimes.map(runtime => runtime.name).toSorted()).toEqual(['claude-default', 'claude-two']);
  });

  it('C2 the check before a write also stops an apply whose proposal was staged before a part began to stand in', async () => {
    const { host, world } = await compose();
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });
    expect(staged.status).toBe(200);
    const { id } = staged.json<{ id: string }>();
    // The owner layers an MCP server by hand after the preview.
    host.setConfig('profiles', { default: { contents: ['modelSets/heavy', 'mcp/github'] } });

    const applied = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });

    expect(applied.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify((await host.request('GET', '/v1/runtimes')).json())).not.toContain('claude-work');
    expect(await readdir(world.fleet)).not.toContain('manifest.json');
  });

  it('R1 refuses a change while a hooks component stands in too (each foreign kind is refused, not only mcp)', async () => {
    const { host } = await compose({
      config: { ...CONFIG, profiles: { default: { contents: ['modelSets/heavy', 'hooks/guard'] } } },
    });

    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });

    expect(staged.status).toBeGreaterThanOrEqual(400);
    // The stand-in's own sentence (a layer that names no component at all would be refused in other words).
    expect(JSON.stringify(staged.json())).toContain('could not be read');
    expect(JSON.stringify(staged.json())).toContain('hooks component');
    expect(JSON.stringify(staged.json())).toContain('guard');
  });

  it('C1 refuses a machine.settings change that names a setting another plugin owns, saves nothing and writes no home', async () => {
    const { host, world } = await compose();

    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: { change: MACHINE_SETTINGS({ browserMode: 'window', publicUsageFeed: true, agendaMode: false }) },
    });

    // The wire holds none of them: browsers.yaml, usage.yaml and agenda.yaml own them, so the change is refused as a shape.
    expect(staged.status).toBeGreaterThanOrEqual(400);
    // Nothing was reported applied, nothing saved, and no home or wrapper was published at all.
    expect(await readdir(world.fleet)).not.toContain('manifest.json');
    const machine = (await host.request('GET', '/v1/runtimes/machine')).json<Record<string, unknown>>();
    for (const key of ['browserMode', 'browserProxy', 'agendaMode', 'publicUsageFeed'])
      expect(machine).not.toHaveProperty(key);
  });

  it('C1 refuses a stale agentPermissions field for the owner as for anyone (the machine no longer has one), and a later apply publishes the Skip default, never Auto', async () => {
    const { host, world } = await compose();
    await host.request('POST', '/v1/runtimes/proposals', {
      body: { change: MACHINE_SETTINGS({ agentPermissions: 'auto' }) },
    });

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    const everything = async (folder: string): Promise<string[]> => {
      const found: string[] = [];
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) found.push(...(await everything(path)));
        else found.push(await readFile(path, 'utf8'));
      }
      return found;
    };
    for (const folder of ['homes', 'bin']) {
      const published = (await everything(join(world.fleet, folder))).join('\n');
      expect(published).not.toContain('"defaultMode": "auto"');
      expect(published).not.toContain("'--permission-mode' 'auto'");
    }
  });

  it('C1 saves the machine settings Runtimes does hold (default runtime, auto-resume) and reads them back', async () => {
    const { host } = await compose({
      config: {
        ...CONFIG,
        runtimes: {
          'claude-default': { login: 'claude-you', profile: 'default' },
          'claude-second': { login: 'claude-you', profile: 'default' },
        },
      },
    });

    const applied = await stageAndApply(host, {
      change: MACHINE_SETTINGS({ defaultRuntime: 'claude-second', autoResume: false }),
    });

    expect(applied.status).toBe(200);
    expect(applied.json<{ outcome: string }>().outcome).toBe('applied');
    const machine = (await host.request('GET', '/v1/runtimes/machine')).json<{
      defaultRuntime: string | null;
      autoResume: boolean;
    }>();
    expect(machine).toMatchObject({ defaultRuntime: 'claude-second', autoResume: false });
  });

  it('M3 publishes a login its budget holds as unavailable, from Usage’s pauses in force', async () => {
    const pause = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: 1_800_000_000_000,
      timeZone: 'UTC',
    };
    const { host, world } = await compose({
      assemble: ctx =>
        hostAssembly({
          ...ctx,
          uses: { usage: { current: () => ({ pauses: () => [{ login: 'claude-you', pause, phrase: '' }] }) } },
        } as never),
    });

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    const wrapper = await readFile(join(world.fleet, 'bin', 'claude-work'), 'utf8');
    expect(wrapper).toContain('over its daily budget');
  });

  it('M3 words a held login the way Usage worded it, in the zone the owner’s device reported', async () => {
    const pause = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: 1_800_000_000_000,
      timeZone: 'UTC',
    };
    const phrase = 'over its daily budget on this machine (its $40.00 trigger) until Sun 4:00 PM PST';
    const { host, world } = await compose({
      assemble: ctx =>
        hostAssembly({
          ...ctx,
          uses: { usage: { current: () => ({ pauses: () => [{ login: 'claude-you', pause, phrase }] }) } },
        } as never),
    });

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    const wrapper = await readFile(join(world.fleet, 'bin', 'claude-work'), 'utf8');
    expect(wrapper).toContain(phrase);
    // The budget's own zone (UTC) is what it would have said without Usage's words.
    expect(wrapper).not.toContain('UTC');
  });

  it('M3 refuses an apply when Usage’s pauses changed since the preview, and writes nothing', async () => {
    const pause = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: 1_800_000_000_000,
      timeZone: 'UTC',
    };
    let pauses: { login: string; pause: typeof pause; phrase: string }[] = [];
    const { host, world } = await compose({
      assemble: ctx =>
        hostAssembly({ ...ctx, uses: { usage: { current: () => ({ pauses: () => pauses }) } } } as never),
    });
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });
    expect(staged.status).toBe(200);

    // The login's budget stops it AFTER the change was previewed and BEFORE it is applied.
    pauses = [{ login: 'claude-you', pause, phrase: '' }];
    const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });

    expect(applied.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(applied.json())).toContain('spend budget changed');
    expect(JSON.stringify((await host.request('GET', '/v1/runtimes')).json())).not.toContain('claude-work');
    expect(await readdir(world.fleet)).not.toContain('manifest.json');
  });

  it('BG-027 a refusal for a changed budget does not spend the proposal: a retry is refused the same way, and applies once the pause lifts', async () => {
    const pause = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: 1_800_000_000_000,
      timeZone: 'UTC',
    };
    let pauses: { login: string; pause: typeof pause; phrase: string }[] = [];
    const { host } = await compose({
      assemble: ctx =>
        hostAssembly({ ...ctx, uses: { usage: { current: () => ({ pauses: () => pauses }) } } } as never),
    });
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });
    const id = staged.json<{ id: string }>().id;

    pauses = [{ login: 'claude-you', pause, phrase: '' }];
    const first = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
    const written = host.configChanges.length;
    expect(first.status).toBe(409);
    expect(JSON.stringify(first.json())).toContain('spend budget changed');
    expect(host.configChanges.length).toBe(written);

    const retry = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
    expect(retry.status).toBe(409);
    expect(JSON.stringify(retry.json())).toContain('spend budget changed');
    expect(JSON.stringify(retry.json())).not.toContain('already been applied');
    expect(host.configChanges.length).toBe(written);

    // The pause lifts: the same proposal is back to what it was previewed against, so it applies.
    pauses = [];
    const lifted = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
    expect(lifted.status).toBe(200);
    expect(host.configChanges.length).toBeGreaterThan(written);

    // A proposal is single use: the apply that landed spent it.
    const again = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
    expect(JSON.stringify(again.json())).toContain('already been applied');
  });

  it('S67 a first-run setup apply and a profile layer change take turns on the real writer: the layer added in the same instant stands', async () => {
    // Arrange — the setup import is staged for real; its executor is held inside the apply and then patches the
    // profile's `contents` key with no etag, as a first-run import does.
    let kernel: KernelPorts | undefined;
    let enter: () => void = () => undefined;
    const inside = new Promise<void>(resolve => {
      enter = resolve;
    });
    let release: () => void = () => undefined;
    const holding = new Promise<void>(resolve => {
      release = resolve;
    });
    const { host } = await compose({
      assemble: ctx => {
        kernel = ctx.kernel;
        const assembly = hostAssembly(ctx);
        Object.assign(assembly.setup.executors.setup, {
          describe: async () => 'import',
          execute: async () => {
            enter();
            await holding;
            await ctx.kernel.config.write(PROFILE_ITEMS as never, 'default', {
              patch: { contents: ['modelSets/heavy', 'skills/imported'] },
            });
            return 'imported';
          },
        });
        return assembly;
      },
    });
    const writer = (kernel as KernelPorts).config;
    let reachWriter: () => void = () => undefined;
    const layerAtWriter = new Promise<void>(resolve => {
      reachWriter = resolve;
    });
    const realWriteAll = writer.writeAll.bind(writer);
    (writer as { writeAll: typeof writer.writeAll }).writeAll = async documents => {
      reachWriter();
      return await realWriteAll(documents);
    };
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: { change: { kind: 'setup.import' } } });
    expect(staged.status).toBe(200);
    const applying = host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });
    await inside;

    // Act — the layer change arrives while the setup apply is mid-flight; give it every chance to reach the writer.
    const change = host
      .provided(RuntimesPort)
      .changeProfileLayers(
        { kind: 'add', profile: 'default', layer: 'mcp/notes' },
        { governed: false, decide: () => ({ allowed: true, refusal: 'granted' }) },
      );
    let reached = false;
    void layerAtWriter.then(() => {
      reached = true;
    });
    for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setImmediate(resolve));
    const reachedWhileHeld = reached;
    release();
    const applied = await applying;
    const outcome = await change;

    // Assert — the layer change did not touch the writer while the apply held the section; afterwards BOTH edits stand.
    expect(reachedWhileHeld).toBe(false);
    expect(applied.status).toBe(200);
    expect(outcome).toEqual({ kind: 'written', profiles: ['default'] });
    expect((writer.collection(PROFILE_ITEMS as never).get('default') as { contents: string[] }).contents).toEqual([
      'modelSets/heavy',
      'skills/imported',
      'mcp/notes',
    ]);
  });

  it('M3 reads the same pause with its fields in another order as the same hold, so the apply is not stale', async () => {
    const built = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: 1_800_000_000_000,
      timeZone: 'UTC',
    };
    // The same five facts, built in the opposite order (a later read of Usage's pauses need not build them alike).
    const reordered = {
      timeZone: 'UTC',
      resetsAtMs: 1_800_000_000_000,
      limitUsd: 40,
      level: 'over_trigger',
      period: 'daily',
    };
    let pauses = [{ login: 'claude-you', pause: built, phrase: '' }];
    const { host } = await compose({
      assemble: ctx =>
        hostAssembly({ ...ctx, uses: { usage: { current: () => ({ pauses: () => pauses }) } } } as never),
    });
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });
    const id = staged.json<{ id: string }>().id;

    pauses = [{ login: 'claude-you', pause: reordered, phrase: '' }];
    const applied = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });

    expect(applied.status).toBe(200);
    expect(JSON.stringify(applied.json())).not.toContain('spend budget changed');
  });

  it('M3 still refuses the apply when one field of the same login’s pause moved, whatever order it is built in', async () => {
    const built = {
      period: 'daily',
      level: 'over_trigger',
      limitUsd: 40,
      resetsAtMs: 1_800_000_000_000,
      timeZone: 'UTC',
    };
    const moved = {
      timeZone: 'UTC',
      resetsAtMs: 1_800_000_000_000,
      limitUsd: 55,
      level: 'over_trigger',
      period: 'daily',
    };
    let pauses = [{ login: 'claude-you', pause: built, phrase: '' }];
    const { host } = await compose({
      assemble: ctx =>
        hostAssembly({ ...ctx, uses: { usage: { current: () => ({ pauses: () => pauses }) } } } as never),
    });
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });

    pauses = [{ login: 'claude-you', pause: moved, phrase: '' }];
    const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });

    expect(applied.status).toBe(409);
    expect(JSON.stringify(applied.json())).toContain('spend budget changed');
  });

  it('M3 a budget hold that starts or stops publishes the fleet again, so its wrappers follow Usage’s pause', async () => {
    let republished = 0;
    const { host } = await compose({
      assemble: ctx => {
        const real = hostAssembly(ctx);
        // The catalogue's methods use private fields, so each is called on the catalogue itself.
        const catalog = new Proxy(real.catalog, {
          get: (target, key) =>
            key === 'republish'
              ? async () => {
                  republished += 1;
                  return 'unchanged';
                }
              : Reflect.get(target, key) instanceof Function
                ? (Reflect.get(target, key) as (...args: unknown[]) => unknown).bind(target)
                : Reflect.get(target, key),
        });
        return { ...real, catalog };
      },
    });

    host.emit(LoginPaused, { login: 'claude-you' as never, level: 'over_trigger', period: 'daily' });
    host.emit(LoginResumed, { login: 'claude-you' as never });
    await host.settle();

    expect(republished).toBe(2);
  });

  it('M3 publishes a runnable wrapper when Usage holds nothing (or is off)', async () => {
    const { host, world } = await compose();

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    expect(await readFile(join(world.fleet, 'bin', 'claude-work'), 'utf8')).not.toContain('over its daily budget');
  });

  it('refuses a change that edits a component another plugin owns, and writes nothing', async () => {
    const { host, world } = await compose();

    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: {
        change: {
          kind: 'component.put',
          name: 'house-server',
          component: { kind: 'mcp', command: 'house-mcp' },
          create: true,
        },
      },
    });

    expect(staged.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(staged.json())).toContain('house-server');
    expect(JSON.stringify(staged.json())).toContain('another part of Ferretry owns or that Runtimes does not write');
    expect(await readdir(world.fleet)).not.toContain('manifest.json');
  });

  it.each([
    ['mcp', { kind: 'mcp', command: 'house-mcp' }],
    ['skills', { kind: 'skills', items: ['review'] }],
    ['settings', { kind: 'settings', harness: 'claude-code', flags: ['--verbose'] }],
    ['hooks', { kind: 'hooks', harness: 'claude-code' }],
  ])(
    'O6 refuses a change that puts a %s component, because another part of Ferretry owns that kind',
    async (_kind, component) => {
      const { host, world } = await compose();

      const staged = await host.request('POST', '/v1/runtimes/proposals', {
        body: {
          change: {
            kind: 'component.put',
            name: 'house-item',
            component,
            create: true,
            // A hooks component is its document: without one the change is refused for that, not for who owns the kind.
            ...(component.kind === 'hooks' ? { content: '{"hooks":{}}' } : {}),
          },
        },
      });

      expect(staged.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(staged.json())).toContain('another part of Ferretry owns or that Runtimes does not write');
      expect(await readdir(world.fleet)).not.toContain('manifest.json');
    },
  );

  it('never lets an error be swallowed into success: a refused apply answers an error and leaves no manifest', async () => {
    const { host, world } = await compose();
    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-work') });
    const { id } = staged.json<{ id: string }>();
    // A plain file where the homes folder must be made: the provisioner cannot place a home, and says so.
    await writeFile(join(world.fleet, 'homes'), 'not a folder');

    const applied = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });

    // Said as an error, or as an apply that was rolled back: never as a committed one.
    const body = applied.json<{ outcome?: string; apply?: { outcome?: string } }>();
    expect(applied.status >= 400 || (body.outcome === 'applied' && body.apply?.outcome !== 'committed')).toBe(true);
    expect(await readdir(world.fleet)).not.toContain('manifest.json');
  });
});

/** A kernel whose fleet root cannot be opened: everything else is the fleet world's. */
const brokenFleet =
  (roots: FleetWorld['roots']): RuntimesAssembler =>
  ctx =>
    hostAssembly({
      ...ctx,
      kernel: {
        ...ctx.kernel,
        roots: {
          ...roots,
          root: (name: string, ...rest: unknown[]) => {
            if (name === 'fleet') throw new Error('the fleet root is not there');
            return (roots.root as (...args: unknown[]) => unknown)(name, ...rest);
          },
        },
      },
    } as never);

describe('the default composition stands in for the services and keeps a broken fleet root visible', () => {
  const codexEnded = (ferrets: FakeFerrets): void => {
    ferrets.add({ id: 'f1' as never, harness: 'codex', runtime: 'codex-default', state: 'stopped' });
  };

  it('a route reaches the real file assembly through the stand-in, and the doctor row says the fleet folder is open', async () => {
    const { host } = await compose();

    const machine = await host.request('GET', '/v1/runtimes/machine');
    const finding = await host.doctor('runtimes', 'runtimes-config');

    expect(machine.status).toBe(200);
    expect(finding).toMatchObject({ state: 'ok' });
  });

  it('a ferret that stopped reaches wrapperOf through the stand-in and the follow-up runs without a warning', async () => {
    const ferrets = new FakeFerrets();
    codexEnded(ferrets);
    const world = await fleetWorld();
    const host = await testHost({
      plugins: [
        ...settingsOwners(),
        runtimesDaemon(ctx =>
          hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never),
        ) as DaemonImplementation<any>,
      ],
      fakes: {
        ferrets,
        logins: fakeLogins([sampleLogin('claude-you', { store: 'ferretry' })]),
        loginChanges: fakeLoginChanges(),
        loginEnvImport: fakeLoginEnvImport(),
        vault: new FakeVault(),
      },
      gate: new StandInAdmission(() => ownerStanding()),
      config: CONFIG,
      ownerHome: world.person,
    });

    host.emit(FerretsChanged, { ferret: 'f1', generation: 1, state: 'stopped' });
    await host.settle();

    expect(host.logs.filter(line => line.message.includes('follow-up could not run'))).toEqual([]);
  });

  it('a broken fleet root no longer fails the build, and is seen: the routes answer, the doctor row fails, the log says so once and the ended follow-up says why it did not run', async () => {
    const ferrets = new FakeFerrets();
    codexEnded(ferrets);
    const world = await fleetWorld();
    const host = await testHost({
      plugins: [...settingsOwners(), runtimesDaemon(brokenFleet(world.roots)) as DaemonImplementation<any>],
      fakes: {
        ferrets,
        logins: fakeLogins([sampleLogin('claude-you', { store: 'ferretry' })]),
        loginChanges: fakeLoginChanges(),
        loginEnvImport: fakeLoginEnvImport(),
        vault: new FakeVault(),
      },
      gate: new StandInAdmission(() => ownerStanding()),
      config: CONFIG,
      ownerHome: world.person,
    });

    const finding = await host.doctor('runtimes', 'runtimes-config');
    host.emit(FerretsChanged, { ferret: 'f1', generation: 1, state: 'stopped' });
    await host.settle();

    expect(finding).toMatchObject({ state: 'fail' });
    expect(finding?.detail).toContain('the fleet root is not there');
    const lines = host.logs.map(line => line.message);
    expect(lines.filter(line => line.includes('could not open the fleet folder'))).toHaveLength(1);
    expect(lines.some(line => line.includes('follow-up could not run'))).toBe(true);
  });

  it('the unavailable assembly is reported by the doctor row as a warning, not as a healthy half', async () => {
    const { host } = await compose({ assemble: unavailableAssembly });

    expect(await host.doctor('runtimes', 'runtimes-config')).toMatchObject({ state: 'warn' });
  });
});

describe('the fences hold through the composed path', () => {
  it('S43 the first-run scan never follows a document that is a link out of the harness home, through the composed host', async () => {
    const { host, world } = await compose();
    await writeFile(join(world.person, '.codex', 'auth.json'), INERT);
    await writeFile(join(world.person, '.claude', 'CLAUDE.md'), '# rules');
    await rm(join(world.person, '.claude', 'CLAUDE.md'));
    await symlink(join(world.person, '.codex', 'auth.json'), join(world.person, '.claude', 'CLAUDE.md'));

    const scan = await host.request('GET', '/v1/runtimes/setup/scan');

    expect(scan.status).toBe(200);
    expect(JSON.stringify(scan.json())).not.toContain(INERT);
    expect(JSON.stringify(scan.json())).toContain('links');
  });

  it('S144 the first-run scan never returns or opens a sign-in file, even one named inside a skill folder, through the composed host', async () => {
    const { host, world } = await compose();
    await mkdir(join(world.person, '.claude', 'skills', 'tidy'), { recursive: true });
    await writeFile(join(world.person, '.claude', 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\n---\nTidy.');
    await writeFile(join(world.person, '.claude', 'skills', 'tidy', 'auth.json'), INERT);

    const scan = await host.request('GET', '/v1/runtimes/setup/scan');

    expect(scan.status).toBe(200);
    expect(JSON.stringify(scan.json())).not.toContain(INERT);
    // The skill's digest cannot have covered the sign-in file's bytes: changing them leaves the scan unchanged.
    expect(JSON.stringify(scan.json())).toContain('tidy');
    await writeFile(join(world.person, '.claude', 'skills', 'tidy', 'auth.json'), `${INERT}-changed`);
    const again = await host.request('GET', '/v1/runtimes/setup/scan');
    expect(JSON.stringify(again.json())).toBe(JSON.stringify(scan.json()));
  });

  it('S67 every apply runs its file mutation inside the one publication gate, and the published fleet is read between applies', async () => {
    const gate = new (class extends FleetPublication {
      readonly mutations: string[] = [];
      override async publishing<T>(apply: () => Promise<T>): Promise<T> {
        this.mutations.push('publishing');
        return await super.publishing(apply);
      }
      override async reading<T>(read: () => Promise<T>): Promise<T> {
        this.mutations.push('reading');
        return await super.reading(read);
      }
    })();
    const { host } = await compose({
      assemble: ctx => ({ ...fileAssembly(ctx as never, gate), ended: endedSeams(ctx.kernel, gate) }),
    });

    const applied = await stageAndApply(host, put('claude-work'));

    expect(applied.status).toBe(200);
    expect(gate.mutations.filter(step => step === 'publishing').length).toBeGreaterThanOrEqual(1);
    // The republish compares against the published manifest, which is read through the gate too.
    expect(gate.mutations).toContain('reading');
  });

  it('S67 two applies at once land one at a time: one commits, the other is refused, and the manifest holds only the committed one', async () => {
    const { host, world } = await compose();
    const first = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-one') });
    const second = await host.request('POST', '/v1/runtimes/proposals', { body: put('claude-two') });
    const firstId = first.json<{ id: string }>().id;
    const secondId = second.json<{ id: string }>().id;

    const results = await Promise.all([
      host.request('POST', `/v1/runtimes/proposals/${firstId}/apply`, { body: {} }),
      host.request('POST', `/v1/runtimes/proposals/${secondId}/apply`, { body: {} }),
    ]);

    const committed = results.filter(result => result.status === 200);
    expect(committed).toHaveLength(1);
    const manifest = JSON.parse(await readFile(join(world.fleet, 'manifest.json'), 'utf8')) as {
      runtimes: { name: string }[];
    };
    expect(manifest.runtimes.map(runtime => runtime.name).filter(name => name !== 'claude-default')).toHaveLength(1);
    // No apply claim is left behind: whatever refused released it.
    expect((await readdir(world.fleet)).filter(name => name.includes('.lock'))).toEqual([]);
  });
});

describe('the homes the composed daemon provides', () => {
  const HOME_ID = '00000000-0000-4000-8000-000000000001';

  it('M1 the provided port lists a seeded home, then answers home(id) for it, and keeps answering it', async () => {
    const { host, world } = await compose();
    const home = join(world.fleet, 'homes', HOME_ID);
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'settings.json'), '{"a":1}');
    await writeFile(
      join(world.fleet, 'manifest.json'),
      JSON.stringify(
        buildFleetManifest({
          generatedAt: '2027-01-15T08:00:00.000Z',
          accounts: [
            {
              id: HOME_ID,
              kind: 'claude',
              mode: 'interactive',
              wrapper: `${world.fleet}/bin/claude-work`,
              home,
              displayName: 'claude-work',
              defaultModel: 'm',
              models: [{ id: 'm', available: true }],
              available: true,
              unavailableReason: null,
            },
          ],
          runtimes: [],
        }),
      ),
    );

    const port = host.provided(RuntimesPort);

    expect(typeof port.homes).toBe('function');
    expect((await port.homes()).map(listed => listed.id)).toEqual([HOME_ID]);
    const reader = port.home(HOME_ID);
    expect(await reader?.document('settings.json', 100)).toBe('{"a":1}');
    // A second ask after the first still answers: the service is built once and keeps what it listed.
    expect(port.home(HOME_ID)).toBeDefined();
    expect(port.home('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
  });

  it('the provided port answers catalog() and tools() as the fleet runtimes and machine reads do (Packs recommends from them)', async () => {
    const { host } = await compose();
    const port = host.provided(RuntimesPort);

    const runtimes = await host.request('GET', '/v1/runtimes');
    const machine = await host.request('GET', '/v1/runtimes/machine');

    expect(runtimes.status).toBe(200);
    expect(machine.status).toBe(200);
    expect(await port.catalog()).toEqual(runtimes.json<{ runtimes: unknown[] }>().runtimes as never);
    expect(await port.tools()).toEqual(machine.json<{ tools: unknown[] }>().tools as never);
    expect((await port.tools()).length).toBeGreaterThan(0);
  });

  it('machineBrowserPorts() answers random and warn for a machine whose runtimes.yaml names neither', async () => {
    const { host } = await compose();

    expect(await host.provided(RuntimesPort).machineBrowserPorts()).toStrictEqual({
      browserPorts: 'random',
      browserFirewallFailure: 'warn',
    });
  });

  it('machineBrowserPorts() answers the two settings runtimes.yaml holds and nothing else of the machine', async () => {
    const { host } = await compose({
      config: {
        ...CONFIG,
        'runtimes.yaml': { browserPorts: { cdp: 9300, relay: 9301, vnc: 5901 }, browserFirewallFailure: 'refuse' },
      },
    });

    expect(await host.provided(RuntimesPort).machineBrowserPorts()).toStrictEqual({
      browserPorts: { cdp: 9300, relay: 9301, vnc: 5901 },
      browserFirewallFailure: 'refuse',
    });
  });

  it('machineBrowserPorts() answers what a machine.settings change saved, and a change back to the defaults removes the keys', async () => {
    const { host } = await compose();
    const port = host.provided(RuntimesPort);

    const applied = await stageAndApply(host, {
      change: MACHINE_SETTINGS({ browserPorts: 'per-user', browserFirewallFailure: 'refuse' }),
    });

    expect(applied.status).toBe(200);
    expect(applied.json<{ outcome: string }>().outcome).toBe('applied');
    expect(await port.machineBrowserPorts()).toStrictEqual({
      browserPorts: 'per-user',
      browserFirewallFailure: 'refuse',
    });
    const machine = (await host.request('GET', '/v1/runtimes/machine')).json<MachineBrowserPorts>();
    expect(machine).toMatchObject({ browserPorts: 'per-user', browserFirewallFailure: 'refuse' });

    const back = await stageAndApply(host, {
      change: MACHINE_SETTINGS({ browserPorts: 'random', browserFirewallFailure: 'warn' }),
    });
    expect(back.json<{ outcome: string }>().outcome).toBe('applied');
    expect(await port.machineBrowserPorts()).toStrictEqual({ browserPorts: 'random', browserFirewallFailure: 'warn' });
  });

  it('S1 the provided port lists and reads the fleet’s installed skills through assetSkills()', async () => {
    const { host, world } = await compose();
    await mkdir(join(world.fleet, 'assets', 'skills', 'review'), { recursive: true });
    await writeFile(join(world.fleet, 'assets', 'skills', 'review', 'SKILL.md'), '# review\n');

    const assets = host.provided(RuntimesPort).assetSkills?.();

    expect((await assets?.skills(5))?.map(entry => entry.name)).toEqual(['review']);
    expect(await assets?.skillManifest('review', 100)).toBe('# review\n');
    expect(await assets?.skillManifest('absent', 100)).toBeUndefined();
  });

  it('S1 an over-bound ask of the provided assetSkills() is refused empty and said in the daemon log, never thrown', async () => {
    const { host } = await compose();
    const assets = host.provided(RuntimesPort).assetSkills?.();

    expect(await assets?.skills(1001)).toEqual([]);
    expect(await assets?.skillManifest('review', 256 * 1024 + 1)).toBeUndefined();

    const said = host.logs.filter(line => line.level === 'warn').map(line => line.message);
    expect(said).toContain(
      "The fleet's installed skills were asked for with a limit that is not a whole number from 0 to 1000, so none were listed.",
    );
    expect(said).toContain(
      'An installed skill was asked for with a byte bound that is not a whole number from 1 to 262144, so it was not read.',
    );
  });

  it('BG-033 n2 a fleet root that cannot be opened: homes() rejects with the typed refusal and home(id) answers undefined', async () => {
    const world = await fleetWorld();
    const host = await testHost({
      plugins: [runtimesDaemon(brokenFleet(world.roots)) as DaemonImplementation<any>],
      fakes: {
        ferrets: new FakeFerrets(),
        logins: fakeLogins([sampleLogin('claude-you', { store: 'ferretry' })]),
        loginChanges: fakeLoginChanges(),
        loginEnvImport: fakeLoginEnvImport(),
        vault: new FakeVault(),
      },
      gate: new StandInAdmission(() => ownerStanding()),
      config: CONFIG,
      ownerHome: world.person,
    });
    const port = host.provided(RuntimesPort);

    const failure = await port.homes().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(RuntimeHomeUnreadable);
    expect((failure as Error).message).toBe('The fleet folder could not be opened.');
    // `home()` is `RuntimeHomeReader | undefined`: it never throws, not even on the first call.
    expect(() => port.home(HOME_ID)).not.toThrow();
    expect(port.home(HOME_ID)).toBeUndefined();
  });
});

describe('M2b the auto-resume switch through the composed daemon', () => {
  /** Asks Runtimes' `auto-resume.decide` the way Ferrets does, through the kernel's hook walk. */
  async function askSwitch(options: {
    readonly autoResume?: () => boolean | undefined;
    readonly file: Record<string, unknown>;
  }) {
    let hooks: HookInvoker | undefined;
    const asker = implementDaemon(
      definePlugin({
        id: 'resume-asker',
        title: 'Resume asker',
        version: '1.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: { offers: [{ hook: AutoResumeDecide }] },
      }),
      {
        build: ctx => {
          hooks = ctx.hooks;
          return {};
        },
      },
    );
    const world = await fleetWorld();
    const assemble: RuntimesAssembler = ctx => ({ ...hostAssembly(ctx), autoResume: options.autoResume });
    const host = await testHost({
      plugins: [
        runtimesDaemon(ctx =>
          assemble({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never),
        ) as DaemonImplementation<any>,
        asker as DaemonImplementation<any>,
      ],
      fakes: {
        ferrets: new FakeFerrets(),
        logins: fakeLogins([sampleLogin('claude-you', { store: 'ferretry' })]),
        loginChanges: fakeLoginChanges(),
        loginEnvImport: fakeLoginEnvImport(),
        vault: new FakeVault(),
      },
      gate: new StandInAdmission(() => ownerStanding()),
      config: { ...CONFIG, 'runtimes.yaml': options.file },
      ownerHome: world.person,
    });
    const answered = await hooks?.decideAnswered(AutoResumeDecide, { ask: 'switch' });
    await host.stop();
    return answered;
  }

  it('M2b the assembly gives no answer for the switch while runtimes.yaml has it on: the answer is no, not the file’s yes', async () => {
    const answered = await askSwitch({ autoResume: () => undefined, file: { autoResume: true } });
    expect(answered?.decision).toEqual({ allow: false, reason: AUTO_RESUME_SWITCH_UNREAD });
    expect(answered?.answers).toEqual([{ plugin: 'runtimes', outcome: 'refused' }]);
  });

  it('M2b with no assembly answer at all the file decides: runtimes.yaml on is a yes, and off is a no', async () => {
    expect((await askSwitch({ file: { autoResume: true } }))?.decision).toEqual({ allow: true });
    const off = await askSwitch({ file: { autoResume: false } });
    expect(off?.decision).toEqual({ allow: false, reason: 'Auto-resume after restart is off on this machine' });
  });

  it('the provided port answers the same switch to the Warden: on, off, and undefined when it cannot be read', async () => {
    const answer = async (autoResume: (() => boolean | undefined) | undefined) => {
      const { host } = await compose({ assemble: ctx => ({ ...hostAssembly(ctx), autoResume }) });
      return await host.provided(RuntimesPort).autoResume();
    };

    expect(await answer(() => true)).toBe(true);
    expect(await answer(() => false)).toBe(false);
    expect(await answer(() => undefined)).toBeUndefined();
    // No assembly answer: the file decides, and a machine that never wrote the setting is on, as it always was.
    expect(await answer(undefined)).toBe(true);
  });
});

const FIXTURE_SOURCES = ModelCatalogSourcesSchema.parse({
  catalogs: {
    anthropic: {
      id: 'anthropic',
      origin: 'built-in',
      label: 'Anthropic',
      docs: 'https://example.invalid/anthropic',
      verified: '2027-01-01',
      claude: {
        models: [
          { id: 'claude-opus-5-5', label: 'Opus 5.5', tier: 'best', default: true, efforts: ['high'] },
          { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', tier: 'balanced', efforts: [] },
          { id: 'claude-haiku-5-5', label: 'Haiku 5.5', tier: 'fast', efforts: [] },
        ],
      },
    },
  },
  presets: [],
});

describe('a runtime’s models through the composed daemon', () => {
  it('offers the models of the login’s catalog, read from Logins, not only the profile’s model set', async () => {
    const { host } = await compose({ sources: FIXTURE_SOURCES });

    const runtimes = await host.request('GET', '/v1/runtimes');

    const body = runtimes.json<{
      runtimes: { name: string; models?: { catalog: { id: string }; choices: { id: string }[] } }[];
    }>();
    const runtime = body.runtimes.find(entry => entry.name === 'claude-default');
    expect(runtime?.models?.catalog.id).toBe('anthropic');
    expect(runtime?.models?.choices.map(choice => choice.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);
  });

  it('shows the model set only when Logins has no catalog for the login', async () => {
    const { host } = await compose();

    const runtimes = await host.request('GET', '/v1/runtimes');

    const body = runtimes.json<{ runtimes: { name: string; models?: unknown }[] }>();
    expect(body.runtimes.find(entry => entry.name === 'claude-default')?.models).toBeUndefined();
  });
});

describe('the setup reads this machine’s secret names through the Vault (never a value)', () => {
  const LINK = { change: { kind: 'setup.import', include: ['claude-code'] } };

  it('links claude on a fresh machine: the import is composed over the Vault’s name listing, not the refusing stub', async () => {
    const { host } = await compose();

    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: LINK });

    expect([staged.status, JSON.stringify(staged.json())]).toEqual([200, expect.not.stringContaining('secret store')]);
    const { id } = staged.json<{ id: string }>();
    const applied = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
    expect([applied.status, applied.status === 200 ? '' : JSON.stringify(applied.json())]).toEqual([200, '']);
  });

  it('answers the copy’s key-name read from the Vault’s listing, as names and times only', async () => {
    const vault = new FakeVault();
    vault.plant('ANTHROPIC_API_KEY' as never, 'sk-never-shown-9f3a');
    const { host } = await compose({ vault });

    const scan = await host.request('GET', '/v1/runtimes/setup/scan');

    expect(scan.status).toBe(200);
    expect(JSON.stringify(scan.json())).not.toContain('sk-never-shown-9f3a');
  });

  it('refuses in words when the Vault truly cannot be read, instead of treating it as empty', async () => {
    const vault = new FakeVault();
    vault.names = async () => {
      throw new Error('the sealed store is unreadable');
    };
    const { host } = await compose({ vault });

    const staged = await host.request('POST', '/v1/runtimes/proposals', { body: LINK });

    expect(staged.status).not.toBe(200);
    expect(JSON.stringify(staged.json())).toContain('secret store could not be read');
  });
});

describe('secretNamesOver: the name listing is the only thing the setup is handed', () => {
  it('carries a name and two instants, and nothing else, whatever the listing holds', async () => {
    const read = secretNamesOver({
      names: async () =>
        [
          { name: 'A_KEY', createdAt: '2026-11-07T12:00:00.000Z', updatedAt: '2026-11-08T12:00:00.000Z', value: 'v' },
        ] as never,
    });

    expect(await read()).toEqual([
      { name: 'A_KEY', createdAt: '2026-11-07T12:00:00.000Z', updatedAt: '2026-11-08T12:00:00.000Z' },
    ]);
  });

  it('is typed over `names` alone: a value-bearing member of the Vault cannot be passed in', () => {
    // @ts-expect-error — `run` is not `names`; the port takes `Pick<VaultApi, 'names'>` and nothing wider is read.
    secretNamesOver({ run: async () => undefined });
    expect(true).toBe(true);
  });
});

describe('the first-run scan over a synthetic Claude and Codex setup (C59 O8-15)', () => {
  /** Every path under a directory with the BYTES of each file (base64; a directory is `null`): a rewrite in place shows. */
  const listing = async (directory: string): Promise<Record<string, string | null>> => {
    const found: Record<string, string | null> = {};
    for (const path of (await readdir(directory, { recursive: true })).sort())
      found[path] = (await stat(join(directory, path))).isFile()
        ? (await readFile(join(directory, path))).toString('base64')
        : null;
    return found;
  };

  it('finds Claude and Codex ready to import, and writes nothing until the person confirms', async () => {
    const { host, world } = await compose();
    const claude = join(world.person, '.claude');
    const codex = join(world.person, '.codex');
    await writeFile(join(claude, 'CLAUDE.md'), '# rules\nBe brief.');
    await writeFile(join(claude, 'settings.json'), JSON.stringify({ model: 'claude-opus-5-5', env: {} }));
    for (let index = 0; index < 20; index += 1) {
      const skill = join(claude, 'skills', `skill-${index}`);
      await mkdir(skill, { recursive: true });
      await writeFile(join(skill, 'SKILL.md'), `---\nname: skill-${index}\n---\nDo thing ${index}.`);
    }
    await writeFile(join(codex, 'config.toml'), 'model = "gpt-6.1-sol"\n');
    await writeFile(join(codex, 'AGENTS.md'), '# rules\nBe brief.');
    for (let index = 0; index < 10; index += 1) {
      const skill = join(codex, 'skills', `tool-${index}`);
      await mkdir(skill, { recursive: true });
      await writeFile(join(skill, 'SKILL.md'), `---\nname: tool-${index}\n---\nUse tool ${index}.`);
    }
    const before = { fleet: await listing(world.fleet), person: await listing(world.person) };

    const scan = await host.request('GET', '/v1/runtimes/setup/scan');
    expect(scan.status).toBe(200);
    const body = JSON.stringify(scan.json());

    // Both tools' setup is found, so the import is ready to apply; the scan is a read and left both folders as they were.
    expect(body).toContain('skill-19');
    expect(body).toContain('tool-9');
    expect(body).toContain('CLAUDE.md');
    expect({ fleet: await listing(world.fleet), person: await listing(world.person) }).toEqual(before);
  });
});

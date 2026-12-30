import { afterEach, describe, expect, test } from 'bun:test';
import { claudeRuntimesKit } from '../../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../../codex/daemon/lib/runtimes-kit/index.ts';
import { definePlugin, implementDaemon, type DaemonImplementation } from '@ferretry/kernel/manifest';
import type {
  FerretsApi,
  HarnessFacts,
  HarnessRuntimeDescriptor,
  HarnessRuntimeModels,
  RuntimeStartSource,
  StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { governedDeviceStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { HookDecision, KernelPorts } from '@ferretry/kernel/contract';
import { testHost, type TestHost } from '@ferretry/kernel/testing';
import {
  fakeLogins,
  fakeLoginChanges,
  fakeLoginEnvImport,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import {
  CloneBundleSchema,
  RuntimesPort,
  PROFILE_COMPONENTS_KEY,
  ProfileClaudeSettingsSource,
  ProfileCodexSettingsSource,
  RuntimeIdSchema,
  RUNTIMES_CONFIG,
  runtimeFileLoosens,
  RUNTIME_ITEMS,
  PROFILE_ITEMS,
  MODEL_SET_ITEMS,
} from '../../../contract/index.ts';
import { hostAssembly, runtimesDaemon, type RuntimesAssembly } from '../../../daemon/index.ts';
import { GenericRuntimes } from '../../../daemon/lib/generic-runtime.ts';
import { installFailureSentence } from '../../../app/features/import-kit/install-failure.ts';
import { cleanupWorlds, fleetWorld } from '../support/fleet-world.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
  await cleanupWorlds();
});

/** Synthetic settings collections carrying the real kits offered by the harness settings sources. */
function settingsOwners(): DaemonImplementation<any>[] {
  return (
    [
      ['claude-code', ProfileClaudeSettingsSource, 'runtimes.components.settings.claude:components', claudeRuntimesKit],
      ['codex', ProfileCodexSettingsSource, 'runtimes.components.settings.codex:components', codexRuntimesKit],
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

async function fixture(
  options: {
    key?: string;
    configured?: boolean;
    allowWrite?: boolean;
    profile?: readonly string[];
    noInstall?: boolean;
    installer?: boolean;
    /** The pinned installer answers a failure with this sentence (the plugins spell it `sentence`). */
    installerFails?: string;
    /** The installer says it installed, but nothing is found afterwards (a wrong CPU, a broken archive). */
    installerLies?: true;
    /** The package manager's run never answers until `release()` (an installer that hangs). */
    hangSpawn?: true;
    /** The pinned installer tells these (received, total) byte counts as it downloads, then waits for `release()`. */
    installerBytes?: readonly (readonly [number, number])[];
    /** Claude Code and Codex are not on this machine (so installing them runs a manager). */
    noMainTools?: true;
    optIn?: boolean;
    binary?: string;
    noManagers?: boolean;
    invalidState?: object;
    files?: Readonly<Record<string, unknown>>;
    signIn?: 'machine';
    /** The login `key` drives Codex too. */
    codexToo?: true;
    /** The login `key` drives this tool alone, so no Claude runtime comes with it. */
    keyOfThisToolOnly?: true;
    solo?: boolean;
    /** A paired phone that holds every grant; `fresh` is how many passkey proofs it can still give (each is taken once). */
    governed?: { fresh: number };
    /** Whose copy `detect` reports; the installer's own run replaces it with the pinned copy. */
    source?: 'configured' | 'pinned' | 'path';
  } = {},
) {
  const key = options.key ?? 'fourth';
  let copySource = options.source;
  let installed = true;
  let detectFailure = false;
  let detections = 0;
  let modelFailure = false;
  let enabled = true;
  let descriptor = true;
  let installExit = 0;
  let installThrows = false;
  let installerRuns = 0;
  let release: () => void = () => undefined;
  const hanging = new Promise<void>(resolve => {
    release = resolve;
  });
  let models: HarnessRuntimeModels = {
    choices: [{ id: 'provider/model', label: 'Real fixture model', context: 123_456, variants: ['native'] }],
    default: 'provider/model',
  };
  const spawns: string[] = [];
  const runtime: HarnessRuntimeDescriptor = {
    binary: options.binary ?? 'fourth',
    ...(options.signIn === undefined ? {} : { signIn: options.signIn }),
    homeEnv: { FOURTH_HOME: '' },
    ...(options.noInstall ? {} : { install: { npm: ['install', '-g', 'fixture-fourth'] } }),
    ...(options.installer === true
      ? {
          installer: {
            ...(options.optIn === true ? { optIn: true as const } : {}),
            command: 'download Fourth 1.0.0 from its official release',
            run: async onBytes => {
              installerRuns += 1;
              if (options.installerBytes !== undefined) {
                for (const [received, total] of options.installerBytes) onBytes?.(received, total);
                await hanging;
              }
              if (options.installerFails !== undefined)
                return { installed: false, sentence: options.installerFails } as { installed: boolean };
              if (options.installerLies === true) return { installed: true };
              installed = true;
              if (copySource !== undefined) copySource = 'pinned';
              return { installed: true };
            },
          },
        }
      : {}),
    detect: async () => {
      detections += 1;
      if (detectFailure) throw new Error('private failure that must not be quoted');
      return installed
        ? {
            found: true,
            binary: '/fixture/bin/fourth',
            version: '1.0.0',
            ...(copySource === undefined ? {} : { source: copySource }),
          }
        : { found: false, reason: 'Install Fourth' };
    },
    models: async () => {
      if (modelFailure) throw new Error('private failure that must not be quoted');
      return models;
    },
  };
  const facts: HarnessFacts = {
    displayName: 'Fourth',
    instructionFile: 'RULES.md',
    skillsDir: 'skills',
    mcp: { format: 'json', file: 'fourth.json' },
    transcriptFormat: 'fourth',
    catalogHalf: 'fourth',
  };
  class RegisteredFerrets extends FakeFerrets {
    override harnesses() {
      return enabled ? ['claude-code', 'codex', key] : ['claude-code', 'codex'];
    }
    override harnessFacts(given: string) {
      return given === key ? facts : super.harnessFacts(given);
    }
    harnessRuntime(given: string) {
      return descriptor && given === key ? runtime : undefined;
    }
  }
  const ferrets = new RegisteredFerrets();
  const reread: string[] = [];
  const seen: Pick<FerretsApi, 'rereadHarnessInstall'> = {
    rereadHarnessInstall: async name => {
      reread.push(name);
    },
  };
  Object.assign(ferrets, seen);
  const logins = fakeLogins([
    sampleLogin('key', {
      store: 'environment',
      harnesses:
        options.keyOfThisToolOnly === true
          ? [key]
          : ['claude-code', ...(options.codexToo === true ? ['codex'] : []), key],
    }),
    // A login only this tool can spend (the shape of a GitHub Copilot token): the login names the tool.
    ...(options.solo ? [sampleLogin('solo', { store: 'environment', harnesses: [key] })] : []),
  ]);
  logins.setTemplates([
    {
      id: 'key',
      kind: 'templates',
      harness: HarnessKeySchema.parse(key),
      env: { FOURTH_API_KEY: '${secret:FOURTH_API_KEY}' },
      ...(options.codexToo === true
        ? {
            claude: { env: { ANTHROPIC_API_KEY: '${secret:FOURTH_API_KEY}' } },
            codex: { env: { OPENAI_API_KEY: '${secret:FOURTH_API_KEY}' } },
          }
        : {}),
    },
  ]);
  const world = await fleetWorld();
  let kernel: KernelPorts | undefined;
  let base: RuntimesAssembly | undefined;
  let source: RuntimeStartSource | undefined;
  let decide: ((input: StartDecideInput) => Promise<HookDecision | undefined>) | undefined;
  const daemon = runtimesDaemon(ctx => {
    base = hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never);
    return base;
  });
  const host = await testHost({
    plugins: [
      ...settingsOwners(),
      {
        ...daemon,
        build(ctx) {
          kernel = {
            ...ctx.kernel,
            config: {
              ...ctx.kernel.config,
              fileState: (def, name) =>
                Object.is(def, options.invalidState)
                  ? { state: 'invalid', inEffect: true, sentences: ['Invalid edit; last good version retained'] }
                  : ctx.kernel.config.fileState(def, name),
            },
          };
          const half = daemon.build!({ ...ctx, kernel } as Parameters<NonNullable<typeof daemon.build>>[0]);
          source = half.hooks?.['runtime.start:runtimes'] as RuntimeStartSource;
          decide = half.hooks?.['start.decide'] as typeof decide;
          return half;
        },
      },
    ],
    fakes: {
      ferrets,
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: Object.assign(
      new StandInAdmission(() =>
        options.governed === undefined
          ? ownerStanding()
          : {
              ...governedDeviceStanding('phone'),
              claimFreshStepUp: (() => {
                if (options.governed === undefined || options.governed.fresh <= 0) return false;
                options.governed.fresh -= 1;
                return true;
              }) as ReturnType<typeof governedDeviceStanding>['claimFreshStepUp'],
            },
      ),
      {
        judgeConfigWrite: () => (options.allowWrite === false ? ('hold' as const) : ('apply' as const)),
      },
    ),
    config: {
      runtimes: {
        ...(options.configured === false ? {} : { custom: { harness: key, login: 'key', profile: 'plain' } }),
        ...options.files,
      },
      profiles: { plain: { contents: [...(options.profile ?? [])] } },
      'model-sets': {
        pinned: { models: ['provider/model'], default: 'provider/model' },
        gone: { models: ['missing/model'], default: 'missing/model' },
      },
    },
    ownerHome: world.person,
    executables: [
      ...(options.noManagers ? [] : ['/fixture/bin/npm']),
      ...(options.noMainTools === true ? [] : ['/fixture/bin/claude', '/fixture/bin/codex']),
    ],
    searchPath: '/fixture/bin',
    spawn: async program => {
      if (program === 'uname') return { exitCode: 0, signal: null, stdout: 'Linux\n', stderr: '' };
      spawns.push(program);
      if (options.hangSpawn === true) await hanging;
      if (installThrows) throw new Error('private package-manager error');
      if (installExit === 0) installed = true;
      return {
        exitCode: installExit,
        signal: null,
        stdout: 'do not return unreviewed package-manager output',
        stderr: '',
      };
    },
  });
  hosts.push(host);
  if (kernel === undefined || base === undefined) throw new Error('the real Runtimes daemon did not build');
  const generic = new GenericRuntimes({ kernel, ferrets, logins });
  const api = host.provided(RuntimesPort);
  const start = (patch: Partial<StartDecideInput> = {}) =>
    generic.decide({
      runtime: 'custom',
      harness: key,
      model: 'provider/model',
      ferret: 'test',
      ...patch,
    } as StartDecideInput);
  const proposal = (change: unknown) => host.request('POST', '/v1/runtimes/proposals', { body: { change } });
  const apply = (id: string) => host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
  return {
    host,
    kernel,
    generic,
    api,
    logins,
    runtime,
    facts,
    spawns,
    reread,
    start,
    proposal,
    apply,
    base,
    source,
    decide: (input: StartDecideInput) => (decide as NonNullable<typeof decide>)(input),
    models: (value: HarnessRuntimeModels) => {
      models = value;
    },
    installed: (value: boolean) => {
      installed = value;
    },
    enabled: (value: boolean) => {
      enabled = value;
    },
    descriptor: (value: boolean) => {
      descriptor = value;
    },
    detections: () => detections,
    detectFailure: (value: boolean) => {
      detectFailure = value;
    },
    modelFailure: (value: boolean) => {
      modelFailure = value;
    },
    installerRuns: () => installerRuns,
    release: () => release(),
    installExit: (value: number) => {
      installExit = value;
    },
    installThrows: (value: boolean) => {
      installThrows = value;
    },
  };
}

test('real get preserves an Antigravity runtime channel; cached channel reads need no discovery or login roster', async () => {
  const f = await fixture({
    key: 'antigravity',
    signIn: 'machine',
    files: {
      custom: { harness: 'antigravity', login: 'antigravity', profile: 'plain', channel: 'typed' },
    },
  });
  expect((await f.api.get(RuntimeIdSchema.parse('custom')))?.channel).toBe('typed');
  f.detectFailure(true);
  const before = f.detections();
  let rosterReads = 0;
  f.logins.list = async () => {
    rosterReads += 1;
    throw new Error('credential roster must not run');
  };
  expect(await f.api.channel(RuntimeIdSchema.parse('custom'))).toBe('typed');
  expect(await f.api.channel(RuntimeIdSchema.parse('unknown'))).toBeUndefined();
  expect(f.detections()).toBe(before);
  expect(rosterReads).toBe(0);
  const bare = await fixture({ key: 'antigravity', signIn: 'machine' });
  expect(await bare.api.get(RuntimeIdSchema.parse('custom'))).not.toHaveProperty('channel');
  expect(await bare.api.channel(RuntimeIdSchema.parse('custom'))).toBeUndefined();
});

test('native runtime names are refused before they can become file paths, with a usable suggestion', async () => {
  const f = await fixture();
  for (const name of ['custom/', '../outside', 'Bad Name']) {
    await expect(
      f.generic.assembly(f.base).catalog.propose({
        kind: 'runtime.put',
        name,
        credential: 'key',
        profile: 'plain',
        harness: 'fourth',
        create: true,
      }),
    ).rejects.toThrow('Use only letters, digits and dashes');
  }
});

test('an unreadable login refuses a native read and cannot infer a tool for a new runtime', async () => {
  const f = await fixture();
  f.logins.get = async () => {
    throw new Error('login unavailable');
  };
  expect(await f.api.resolve(RuntimeIdSchema.parse('custom'))).toMatchObject({
    ok: false,
    sentence: 'Login key does not exist',
  });
  await expect(
    f.generic.assembly(f.base).catalog.propose({
      kind: 'runtime.put',
      name: 'custom',
      credential: 'key',
      profile: 'plain',
      create: true,
    }),
  ).rejects.toMatchObject({ status: 409 });
});

test('a fourth registered harness lists its real discovery separately, and key claude is never the Claude family', async () => {
  for (const key of ['fourth', 'claude']) {
    const f = await fixture({ key });
    const listed = await f.host.request('GET', '/v1/runtimes');
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const row = listed
      .json<{
        runtimes: {
          name: string;
          harness: string;
          harnessDisplayName: string;
          discovery: unknown;
          fixedLayer?: unknown;
        }[];
      }>()
      .runtimes.find(row => row.name === 'custom');
    expect(row).toMatchObject({
      harness: key,
      harnessDisplayName: 'Fourth',
      discovery: {
        default: 'provider/model',
        choices: [{ id: 'provider/model', context: 123_456, efforts: ['native'] }],
      },
    });
    expect(row?.fixedLayer).toBeUndefined();
    const machine = await f.host.request('GET', '/v1/runtimes/machine');
    expect(machine.status).toBe(200);
    expect(machine.json<{ tools: unknown[] }>().tools).toContainEqual({
      harness: key,
      label: 'Fourth',
      installed: true,
      command: '/fixture/bin/fourth',
    });
    expect((await f.api.resolve(RuntimeIdSchema.parse('custom'))).ok).toBe(true);
    expect((await f.host.request('GET', '/v1/runtimes/profiles')).json()).toMatchObject({
      profiles: expect.arrayContaining([expect.objectContaining({ name: 'plain' })]),
    });
    expect(await f.start()).toEqual({ allow: true });
  }
});

test('add/remove use the existing reviewed change routes and kernel config writer, without legacy materialisation', async () => {
  const f = await fixture({ configured: false });
  const proposed = await f.proposal({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'key',
    profile: 'plain',
    harness: 'fourth',
    create: true,
  });
  expect(proposed.status).toBe(200);
  const id = proposed.json<{ id: string }>().id;
  expect((await f.host.request('GET', `/v1/runtimes/proposals/${id}`)).status).toBe(200);
  expect((await f.api.list()).some(row => row.id === 'custom')).toBe(false);
  const applied = await f.apply(id);
  expect(applied.status).toBe(200);
  expect(applied.json()).toMatchObject({ outcome: 'executed', executor: 'runtime' });
  expect((await f.api.list()).some(row => row.id === 'custom')).toBe(true);
  expect((await f.apply(id)).status).toBe(409);
  expect(
    (
      await f.proposal({
        kind: 'runtime.put',
        name: 'custom',
        credential: 'key',
        profile: 'plain',
        harness: 'fourth',
        create: true,
      })
    ).status,
  ).toBe(409);
  const removed = await f.proposal({ kind: 'runtime.remove', name: 'custom' });
  expect(removed.status).toBe(200);
  expect((await f.apply(removed.json<{ id: string }>().id)).status).toBe(200);
  expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeUndefined();
  expect(f.spawns).toEqual([]);
});

test('a held native config change remains pending and never creates a runtime or a pane', async () => {
  const f = await fixture({ allowWrite: false });
  const proposed = await f.proposal({ kind: 'runtime.remove', name: 'custom' });
  expect(proposed.status).toBe(200);
  const id = proposed.json<{ id: string }>().id;
  expect((await f.apply(id)).status).toBe(409);
  expect((await f.host.request('GET', `/v1/runtimes/proposals/${id}`)).json()).toMatchObject({ state: 'pending' });
  expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeDefined();
});

test('a native runtime can explicitly create a plain profile in the same reviewed atomic change', async () => {
  const f = await fixture({ configured: false });
  f.host.setConfig('profiles', {
    'claude-only': { contents: ['settings/claude-only'] },
    'codex-only': { contents: ['settings/codex-only'] },
  });
  const staged = await f.proposal({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'key',
    profile: 'fourth-plain',
    harness: 'fourth',
    create: true,
    createPlainProfile: true,
  });
  expect(staged.status, JSON.stringify(staged.body)).toBe(200);
  expect(
    staged.json<{ preview: { documents: { path: string }[] } }>().preview.documents.map(document => document.path),
  ).toEqual(['runtimes/custom.yaml', 'profiles/fourth-plain.yaml']);
  expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeUndefined();
  expect(f.kernel.config.collection(PROFILE_ITEMS as never).has('fourth-plain')).toBe(false);
  expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
  expect(f.kernel.config.collection(PROFILE_ITEMS as never).get('fourth-plain')).toEqual({ contents: [] });
  expect(await f.start()).toEqual({ allow: true });
  expect(f.spawns).toEqual([]);
});

test('plain-profile creation never overwrites a profile, including one created after review', async () => {
  const f = await fixture({ configured: false });
  const change = {
    kind: 'runtime.put',
    name: 'custom',
    credential: 'key',
    profile: 'plain',
    harness: 'fourth',
    create: true,
    createPlainProfile: true,
  };
  expect((await f.proposal(change)).status).toBe(409);
  expect((await f.proposal({ ...change, harness: 'claude-code' })).status).toBe(409);
  const raced = await fixture({ configured: false });
  const staged = await raced.proposal({ ...change, profile: 'fresh' });
  expect(staged.status).toBe(200);
  raced.host.setConfig('profiles', { fresh: { contents: ['modelSets/pinned'] } });
  expect((await raced.apply(staged.json<{ id: string }>().id)).status).toBe(409);
  expect(await raced.api.get(RuntimeIdSchema.parse('custom'))).toBeUndefined();
  expect(raced.kernel.config.collection(PROFILE_ITEMS as never).get('fresh')).toEqual({
    contents: ['modelSets/pinned'],
  });
});

test('unavailable registry, login, installation and malformed discovery are typed refusals', async () => {
  const f = await fixture();
  f.enabled(false);
  expect(await f.start()).toMatchObject({ allow: false, reason: expect.stringContaining('not registered') });
  f.enabled(true);
  f.descriptor(false);
  expect((await f.api.resolve(RuntimeIdSchema.parse('custom'))).ok).toBe(false);
  f.descriptor(true);
  f.installed(false);
  expect(await f.start()).toEqual({ allow: false, reason: 'Install Fourth' });
  f.installed(true);
  f.modelFailure(true);
  expect(await f.start()).toEqual({ allow: false, reason: 'Fourth could not report its installation and models' });
  f.modelFailure(false);
  f.models({
    choices: [
      { id: 'x', label: 'X' },
      { id: 'x', label: 'X again' },
    ],
  });
  expect(await f.start()).toMatchObject({ allow: false, reason: expect.stringContaining('invalid model list') });
  f.logins.setLogins([]);
  expect(await f.start()).toEqual({ allow: false, reason: 'Login key does not exist' });
  expect((await f.host.request('GET', '/v1/runtimes')).status).toBe(200);
});

test('a malformed persisted harness never becomes a catalogue row or breaks healthy runtimes', async () => {
  const f = await fixture({ files: { broken: { harness: 'bad key', login: 'key', profile: 'plain' } } });
  const listed = await f.host.request('GET', '/v1/runtimes');
  expect(listed.status).toBe(200);
  expect(listed.json<{ runtimes: { name: string }[] }>().runtimes.map(row => row.name)).toContain('custom');
  expect(listed.json<{ runtimes: { name: string }[] }>().runtimes.map(row => row.name)).not.toContain('broken');
  expect(JSON.stringify((await f.host.request('GET', '/v1/runtimes/machine')).body)).toContain('broken');
});

test('a removed registration leaves an unreadable file, never an unregistered catalogue row', async () => {
  const f = await fixture();
  f.enabled(false);
  const removed = await f.host.request('GET', '/v1/runtimes');
  expect(removed.status).toBe(200);
  expect(removed.json<{ runtimes: { name: string }[] }>().runtimes.map(row => row.name)).not.toContain('custom');
  const machine = await f.host.request('GET', '/v1/runtimes/machine');
  expect(machine.status).toBe(200);
  expect(JSON.stringify(machine.body)).toContain('custom');
});

test('a malformed login id in a native runtime change returns a typed refusal', async () => {
  const f = await fixture({ configured: false });
  const result = await f.proposal({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'BAD ID',
    profile: 'plain',
    harness: 'fourth',
    create: true,
  });
  expect(result.status).toBe(409);
  expect(JSON.stringify(result.body)).toContain('runtime_refused');
  expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeUndefined();
});

test('a tool that names no default and says so starts on its own: a start with no model is allowed, and the list says it', async () => {
  const f = await fixture();
  f.models({ choices: [{ id: 'provider/model', label: 'Model' }], ownDefault: true });
  expect(await f.start({ model: undefined })).toMatchObject({ allow: true });
  const row = (await f.host.request('GET', '/v1/runtimes'))
    .json<{ runtimes: { name: string; discovery: { default?: string; ownDefault?: true } }[] }>()
    .runtimes.find(row => row.name === 'custom');
  expect(row?.discovery.default).toBeUndefined();
  expect(row?.discovery.ownDefault).toBe(true);
  // a named default still wins over the flag, and a model that is not offered is still refused
  f.models({ choices: [{ id: 'provider/model', label: 'Model' }], default: 'provider/model', ownDefault: true });
  const named = (await f.host.request('GET', '/v1/runtimes'))
    .json<{ runtimes: { name: string; discovery: { default?: string; ownDefault?: true } }[] }>()
    .runtimes.find(row => row.name === 'custom');
  expect(named?.discovery).toMatchObject({ default: 'provider/model' });
  expect(named?.discovery.ownDefault).toBeUndefined();
});

test('a native default is used only on an exact discovery match; absent metadata is never invented', async () => {
  const f = await fixture();
  f.models({ choices: [{ id: 'provider/model', label: 'Model' }], default: 'removed/model' });
  expect(await f.start({ model: undefined })).toMatchObject({
    allow: false,
    reason: expect.stringContaining('Choose a model'),
  });
  const row = (await f.host.request('GET', '/v1/runtimes'))
    .json<{ runtimes: { name: string; discovery: { default?: string; choices: unknown[] } }[] }>()
    .runtimes.find(row => row.name === 'custom');
  expect(row?.discovery.default).toBeUndefined();
  expect(row?.discovery.choices).toEqual([{ id: 'provider/model', label: 'Model', available: true, efforts: [] }]);
  expect(await f.start({ model: 'provider/model' })).toEqual({ allow: true });
  expect(await f.start({ model: 'other/model' })).toMatchObject({ allow: false });
  expect(await f.start({ harness: 'claude-code' })).toMatchObject({
    allow: false,
    reason: expect.stringContaining('harness changed'),
  });
  expect(await f.start({ runtime: undefined })).toBeUndefined();
  expect(await f.start({ runtime: 'unknown' })).toBeUndefined();
});

test('settings, MCP, owned assets, history/clone and fixed-layer paths refuse before launching', async () => {
  for (const layer of [
    'settings/custom',
    'mcp/custom',
    'skills/custom',
    'instructions/custom',
    'hooks/custom',
    'profile/custom',
  ]) {
    const f = await fixture({ profile: [layer] });
    expect(await f.start()).toEqual({
      allow: false,
      reason: `Profile plain holds ${layer}, which Fourth cannot use (it takes only model sets); use a plain profile, or leave the profile out and one is made`,
    });
    const listed = await f.host.request('GET', '/v1/runtimes');
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(f.spawns).toEqual([]);
  }
  const f = await fixture();
  expect(await f.start({ compactAt: 100_000 })).toEqual({
    allow: false,
    reason: 'Fourth does not take compaction settings or fast mode',
  });
  const settings = await f.proposal({
    kind: 'component.put',
    name: 'custom',
    component: { kind: 'settings', harness: 'fourth', flags: [] },
    create: true,
  });
  expect(settings.status).toBe(409);
  const imported = await f.proposal({ kind: 'setup.import', include: ['fourth'] });
  expect(imported.status).toBe(409);
  expect((await f.proposal({ kind: 'runtime.rename', name: 'custom', to: 'renamed' })).status).toBe(409);
  // Nothing but another tool's runtime: there is nothing a copy could carry, and the refusal names the tool.
  const alone = await fixture({ keyOfThisToolOnly: true });
  const nothing = await alone.host.request('GET', '/v1/runtimes/export');
  expect([nothing.status, JSON.stringify(nothing.body)]).toEqual([
    409,
    expect.stringContaining('Fourth: not supported by Ferretry yet'),
  ]);
});

test('a copy of a machine with another tool’s runtime carries the rest and names that runtime as not copied', async () => {
  const f = await fixture({ files: { mine: { harness: 'claude-code', login: 'key', profile: 'plain' } } });
  const answered = await f.host.request('GET', '/v1/runtimes/export');
  expect(answered.status, JSON.stringify(answered.body)).toBe(200);
  const bundle = CloneBundleSchema.parse(answered.json());
  expect(Object.keys(bundle.runtimes)).toEqual(['mine']);
  expect(bundle.notCopied).toContainEqual({
    path: 'the runtime custom',
    reason: 'Fourth runtimes are not copied yet; add it there by hand',
  });
  expect(JSON.stringify(bundle.runtimes)).not.toContain('fourth');
});

/** What another computer hands over: two Claude Code runtimes, one of them under the file name this computer's tool uses. */
const copied = async (): Promise<Record<string, unknown>> => {
  const there = await fixture({
    configured: false,
    files: {
      mine: { harness: 'claude-code', login: 'key', profile: 'plain', label: 'Night work' },
      custom: { harness: 'claude-code', login: 'key', profile: 'plain' },
    },
  });
  const answered = await there.host.request('GET', '/v1/runtimes/export');
  expect(answered.status, JSON.stringify(answered.body)).toBe(200);
  return { ...answered.json<Record<string, unknown>>(), daemon: 'studio-daemon', machine: 'studio' };
};

test('a computer that has another tool’s runtime takes a copy, and that runtime keeps its file', async () => {
  const bundle = await copied();
  const here = await fixture();
  const before = here.kernel.config.collection(RUNTIME_ITEMS as never).get('custom');
  const review = await here.host.request('POST', '/v1/runtimes/clone/review', { body: { bundle } });
  expect(review.status, JSON.stringify(review.body)).toBe(200);
  expect(JSON.stringify(review.body)).toContain('runtime/mine');
  expect(JSON.stringify(review.body)).not.toContain('runtime/custom');
  const staged = await here.proposal({ kind: 'clone.import', mode: 'alongside', bundle });
  expect(staged.status, JSON.stringify(staged.body)).toBe(200);
  expect(JSON.stringify(staged.body)).toContain(
    'Not copied: the runtime custom (this computer has a runtime of another tool stored under that name).',
  );
  const done = await here.apply(staged.json<{ id: string }>().id);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  const files = here.kernel.config.collection(RUNTIME_ITEMS as never);
  expect(files.get('custom')).toEqual(before);
  expect(files.get('mine')).toMatchObject({ label: 'Night work' });
});

test('a copied runtime comes without its given name where another tool’s runtime shows that name', async () => {
  const bundle = await copied();
  const here = await fixture({
    files: { custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'night work' } },
  });
  const staged = await here.proposal({ kind: 'clone.import', mode: 'alongside', bundle });
  expect((await here.apply(staged.json<{ id: string }>().id)).status).toBe(200);
  expect(here.kernel.config.collection(RUNTIME_ITEMS as never).get('mine')).not.toHaveProperty('label');
});

test('a copy never takes away the profile another tool’s runtime starts with', async () => {
  const bundle = await copied();
  const here = await fixture();
  const replace = await here.proposal({ kind: 'clone.import', mode: 'replace', bundle });
  expect([replace.status, JSON.stringify(replace.body)]).toEqual([
    409,
    expect.stringContaining('Replacing everything would take away what custom starts with. Add the copy alongside'),
  ]);
  const remove = await here.proposal({
    kind: 'clone.import',
    mode: 'update',
    bundle,
    decisions: { 'profile/plain': 'remove' },
  });
  expect([remove.status, JSON.stringify(remove.body)]).toEqual([
    409,
    expect.stringContaining('custom still uses profile/plain, so it cannot be removed.'),
  ]);
});

test('profile model pins are exact, and missing model sets refuse rather than changing the choice', async () => {
  const f = await fixture({ profile: ['modelSets/pinned'] });
  expect(await f.start()).toEqual({ allow: true });
  const gone = await fixture({ profile: ['modelSets/gone'] });
  expect(await gone.start()).toMatchObject({ allow: false, reason: expect.stringContaining('chosen model') });
  const missing = await fixture({ profile: ['modelSets/missing'] });
  expect(await missing.start()).toMatchObject({ allow: false, reason: expect.stringContaining('does not exist') });
});

test('login capability, sign-in and empty discovery prevent native launch, and invalid config stays refused', async () => {
  const f = await fixture();
  f.logins.setLogins([sampleLogin('key', { store: 'environment', harnesses: ['codex'] })]);
  expect(await f.start()).toEqual({ allow: false, reason: 'Login key cannot be spent by Fourth' });
  const ready = sampleLogin('key', { store: 'environment', harnesses: ['fourth'] });
  f.logins.setLogins([{ ...ready, status: { ...ready.status, word: 'needs_sign_in' } }]);
  expect(await f.start()).toEqual({ allow: false, reason: 'Login key needs a key' });
  f.logins.setLogins([sampleLogin('key', { store: 'environment', harnesses: ['fourth'] })]);
  f.models({ choices: [] });
  expect(await f.start()).toEqual({ allow: false, reason: 'Fourth has no models available' });
  const invalidProfile = await fixture({ invalidState: PROFILE_ITEMS });
  expect(await invalidProfile.start()).toEqual({ allow: false, reason: 'Profile plain could not be read' });
  const invalidRuntime = await fixture({ invalidState: RUNTIME_ITEMS });
  expect(await invalidRuntime.start()).toEqual({ allow: false, reason: 'Runtime custom could not be read' });
  const invalidSet = await fixture({ profile: ['modelSets/pinned'], invalidState: MODEL_SET_ITEMS });
  expect(await invalidSet.start()).toMatchObject({
    allow: false,
    reason: expect.stringContaining('could not be read'),
  });
});

test('native runtime compatibility is checked before any login status or credential-store read', async () => {
  const f = await fixture();
  // The daemon's own first reading of the runtimes (to tell the views what moves) is over before the reads are watched.
  await f.host.settle();
  await new Promise(resolve => setTimeout(resolve, 0));
  let reads = 0;
  const destinations: string[] = [];
  f.logins.get = async () => {
    reads += 1;
    throw new Error('status/store must not be read');
  };
  f.logins.list = async () => {
    reads += 1;
    throw new Error('status/store must not be read');
  };
  f.logins.launchRefusal = async (_login, destination) => {
    destinations.push(destination);
    return 'Subscription sign-ins cannot be spent by this native harness';
  };
  expect(await f.api.resolve(RuntimeIdSchema.parse('custom'))).toMatchObject({
    ok: false,
    sentence: expect.stringContaining('Subscription'),
  });
  expect(await f.start()).toEqual({
    allow: false,
    reason: 'Subscription sign-ins cannot be spent by this native harness',
  });
  expect(await f.api.resolve(RuntimeIdSchema.parse('custom'), 'opencode')).toMatchObject({
    ok: false,
    refusal: 'not_signed_in',
  });
  expect(destinations).toEqual(['fourth', 'fourth', 'opencode']);
  expect(reads).toBe(0);
});

test('a machine with no native runtime files still delegates profile proposals, export and self-copy refusal', async () => {
  const f = await fixture({ configured: false });
  expect(
    (await f.proposal({ kind: 'profile.put', name: 'other', layers: ['modelSets/pinned'], create: true })).status,
  ).toBe(200);
  const exported = await f.host.request('GET', '/v1/runtimes/export');
  expect(exported.status).toBe(200);
  const reviewed = await f.host.request('POST', '/v1/runtimes/clone/review', { body: { bundle: exported.json() } });
  expect(reviewed.status).toBe(409);
  expect(JSON.stringify(reviewed.body)).toContain('itself');
});

test('reviewing a native model-set edit preserves runtime fields and rejects stale model-set snapshots', async () => {
  const f = await fixture({ profile: ['modelSets/pinned'] });
  expect(await f.api.layers(RuntimeIdSchema.parse('custom'))).toBeDefined();
  const change = { kind: 'runtime.put', name: 'custom', credential: 'key', profile: 'plain', create: false };
  const staged = await f.proposal(change);
  expect(staged.status).toBe(200);
  f.host.setConfig('model-sets', { pinned: { models: ['provider/model', 'changed/model'], default: 'changed/model' } });
  expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(409);
  f.host.setConfig('model-sets', { pinned: { models: ['provider/model'], default: 'provider/model' } });
  const next = await f.proposal(change);
  expect((await f.apply(next.json<{ id: string }>().id)).status).toBe(200);
  expect(await f.api.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/missing' })).toBeDefined();
});

test('installation comes only from the registered descriptor and verifies the resulting binary', async () => {
  const f = await fixture();
  f.installed(false);
  const scan = await f.host.request('GET', '/v1/runtimes/setup/scan');
  expect(scan.status, JSON.stringify(scan.body)).toBe(200);
  expect(scan.json<{ tools: unknown[] }>().tools).toContainEqual({
    harness: 'fourth',
    label: 'Fourth',
    installed: false,
    install: { kind: 'runnable', command: 'npm install -g fixture-fourth' },
  });
  const changed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'], shown: [{ harness: 'fourth', command: 'npm install different' }] },
  });
  expect(changed.status).toBe(409);
  expect(f.spawns).toEqual([]);
  const installed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  expect(installed.status).toBe(200);
  expect(installed.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'installed', output: [] }] });
  const again = await f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } });
  expect(again.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'already-installed' }] });
  expect(f.spawns).toEqual(['/fixture/bin/npm']);
  // Ferrets was asked to look again each time the tool turned out to be here: the next page is not told "missing".
  expect(f.reread).toEqual(['fourth', 'fourth']);
});

test('ONE install lock for every tool: while any install runs a second one is refused (409), whichever tool, and only one installer ran', async () => {
  const f = await fixture({ hangSpawn: true });
  f.installed(false);
  const post = (harnesses: string[]) =>
    f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses } });
  const first = post(['fourth']);
  await new Promise(resolve => setTimeout(resolve, 20));
  const second = await post(['fourth']);
  const codex = await post(['codex']);
  expect(second.status).toBe(409);
  expect(codex.status).toBe(409);
  expect(f.spawns.filter(program => program !== 'uname')).toEqual(['/fixture/bin/npm']);
  expect((await f.host.request('GET', '/v1/runtimes/machine/tools/install/progress')).json()).toMatchObject({
    running: true,
    items: [{ harness: 'fourth', stage: 'installing' }],
  });
  f.release();
  expect((await first).status).toBe(200);
  expect((await post(['fourth'])).status).toBe(200);
});

test('a MIXED request (another tool together with Codex): the progress says running over BOTH halves and between them, never "not running" while Codex installs', async () => {
  const f = await fixture({ hangSpawn: true });
  f.installed(false);
  const seen: { when: string; running: boolean }[] = [];
  let finish: () => void = () => undefined;
  const second = new Promise<void>(resolve => {
    finish = resolve;
  });
  const assembled = f.generic.assembly({
    ...f.base,
    setup: {
      ...f.base.setup,
      exclusively: async work => await work(),
      installTools: async (request, _governance, onProgress) => {
        // The first half is over and the lock is free for this instant: the progress must still say an install is running.
        seen.push({ when: 'between', running: assembled.installProgress?.().running ?? false });
        onProgress?.({ harness: 'codex', stage: 'waiting', command: 'npm install -g @openai/codex', pinned: false });
        onProgress?.({ harness: 'codex', stage: 'running', command: 'npm install -g @openai/codex' });
        await second;
        seen.push({ when: 'second half', running: assembled.installProgress?.().running ?? false });
        onProgress?.({
          harness: 'codex',
          stage: 'finished',
          outcome: { harness: 'codex', outcome: 'installed', command: 'x', path: '/bin/codex', output: [] },
        });
        return { outcomes: request.harnesses.map(harness => ({ harness, outcome: 'already-installed' as const })) };
      },
    },
  });
  const running = assembled.setup.installTools({ harnesses: ['fourth', 'codex'] }, undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  seen.push({ when: 'first half', running: assembled.installProgress?.().running ?? false });
  f.release();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(assembled.installProgress?.().items.find(item => item.harness === 'codex')?.stage).toBe('installing');
  finish();
  await running;
  expect(seen).toEqual([
    { when: 'first half', running: true },
    { when: 'between', running: true },
    { when: 'second half', running: true },
  ]);
  expect(assembled.installProgress?.().running).toBe(false);
});

test('a MIXED request with the commands the person was shown: Codex’s installer is told of Codex’s command alone, never another tool’s', async () => {
  const f = await fixture();
  f.installed(false);
  const asked: unknown[] = [];
  const assembled = f.generic.assembly({
    ...f.base,
    setup: {
      ...f.base.setup,
      exclusively: async work => await work(),
      installTools: async request => {
        asked.push(request);
        return { outcomes: request.harnesses.map(harness => ({ harness, outcome: 'already-installed' as const })) };
      },
    },
  });
  const codex = { harness: 'codex', command: 'npm install -g @openai/codex' } as const;
  await assembled.setup.installTools(
    { harnesses: ['fourth', 'codex'], shown: [{ harness: 'fourth', command: 'npm install -g fixture-fourth' }, codex] },
    undefined,
  );
  // The page sends every row it drew, also those not asked for.
  await assembled.setup.installTools(
    { harnesses: ['codex'], shown: [{ harness: 'fourth', command: 'npm install -g fixture-fourth' }, codex] },
    undefined,
  );
  expect(asked).toEqual([
    { harnesses: ['codex'], shown: [codex] },
    { harnesses: ['codex'], shown: [codex] },
  ]);
});

test('Codex too: the installer’s own steps reach the progress route (waiting with its command, installing, then how it ended), and nothing is touched when the install is refused before it starts', async () => {
  const f = await fixture({ noMainTools: true });
  let finish: () => void = () => undefined;
  const steps = new Promise<void>(resolve => {
    finish = resolve;
  });
  const assembled = f.generic.assembly({
    ...f.base,
    setup: {
      ...f.base.setup,
      installTools: async (request, _governance, onProgress) => {
        onProgress?.({ harness: 'codex', stage: 'waiting', command: 'npm install -g @openai/codex', pinned: false });
        onProgress?.({ harness: 'codex', stage: 'running', command: 'npm install -g @openai/codex' });
        await steps;
        onProgress?.({
          harness: 'codex',
          stage: 'finished',
          outcome: {
            harness: 'codex',
            outcome: 'installed',
            command: 'npm install -g @openai/codex',
            path: '/bin/codex',
            output: [],
          },
        });
        return { outcomes: request.harnesses.map(harness => ({ harness, outcome: 'already-installed' as const })) };
      },
    },
  });
  const running = assembled.setup.installTools({ harnesses: ['codex'] }, undefined);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(assembled.installProgress?.()).toEqual({
    running: true,
    items: [{ harness: 'codex', how: 'Runs npm install -g @openai/codex.', stage: 'installing' }],
  });
  finish();
  await running;
  expect(f.reread).toEqual(['codex']);
  expect(assembled.installProgress?.()).toEqual({
    running: false,
    items: [{ harness: 'codex', how: 'Runs npm install -g @openai/codex.', stage: 'done' }],
  });
  // Refused before it starts (the lock, a changed plan): no step is written, so what the progress route says stays as it was.
  const refused = f.generic.assembly({
    ...f.base,
    setup: {
      ...f.base.setup,
      installTools: async () => {
        throw new Error('refused');
      },
    },
  });
  await expect(refused.setup.installTools({ harnesses: ['claude-code'] }, undefined)).rejects.toThrow('refused');
  expect(refused.installProgress?.()).toEqual({
    running: false,
    items: [{ harness: 'codex', how: 'Runs npm install -g @openai/codex.', stage: 'done' }],
  });
});

test('a harness with no package manager is installed by its own pinned installer, which setup shows and runs (and marks pinned; a package-manager plan never is)', async () => {
  const f = await fixture({ noInstall: true, installer: true });
  f.installed(false);
  const scan = await f.host.request('GET', '/v1/runtimes/setup/scan');
  expect(scan.json<{ tools: unknown[] }>().tools).toContainEqual({
    harness: 'fourth',
    label: 'Fourth',
    installed: false,
    install: { kind: 'runnable', command: 'download Fourth 1.0.0 from its official release', pinned: true },
  });
  const installed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: {
      harnesses: ['fourth'],
      shown: [{ harness: 'fourth', command: 'download Fourth 1.0.0 from its official release' }],
    },
  });
  expect(installed.status).toBe(200);
  expect(installed.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'installed' }] });
  expect(f.installerRuns()).toBe(1);
  expect(f.spawns).toEqual([]);
});

test('Codex’s own installer tells how far its download is: the progress carries those bytes while it installs, and none once it is finished', async () => {
  const f = await fixture();
  f.installed(false);
  let whileInstalling: unknown;
  const assembled = f.generic.assembly({
    ...f.base,
    setup: {
      ...f.base.setup,
      exclusively: async work => await work(),
      installTools: async (request, _governance, onProgress) => {
        onProgress?.({ harness: 'codex', stage: 'waiting', command: 'download Codex', pinned: true });
        onProgress?.({ harness: 'codex', stage: 'running', command: 'download Codex' });
        onProgress?.({ harness: 'codex', stage: 'bytes', received: 10, total: 100 });
        whileInstalling = assembled.installProgress?.().items.find(item => item.harness === 'codex');
        onProgress?.({
          harness: 'codex',
          stage: 'finished',
          outcome: { harness: 'codex', outcome: 'installed', command: 'x', path: '/bin/codex', output: [] },
        });
        return { outcomes: request.harnesses.map(harness => ({ harness, outcome: 'already-installed' as const })) };
      },
    },
  });
  await assembled.setup.installTools({ harnesses: ['codex'] }, undefined);
  expect(whileInstalling).toMatchObject({ harness: 'codex', stage: 'installing', bytes: { received: 10, total: 100 } });
  const after = assembled.installProgress?.().items.find(item => item.harness === 'codex');
  expect(after?.stage).toBe('done');
  expect(after?.bytes).toBeUndefined();
});

test('a pinned download tells how far it is: the progress route carries the bytes while it installs (at most twice a second), and none once it is checked', async () => {
  const f = await fixture({
    noInstall: true,
    installer: true,
    installerBytes: [
      [10, 100],
      [20, 100],
    ],
  });
  f.installed(false);
  const progress = async () =>
    (await f.host.request('GET', '/v1/runtimes/machine/tools/install/progress')).json<{
      items: { harness: string; stage: string; bytes?: { received: number; total: number } }[];
    }>();
  const running = f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } });
  await new Promise(resolve => setTimeout(resolve, 30));
  // Two counts arrived at once: the second is inside the same half second and is not kept.
  expect((await progress()).items).toEqual([
    expect.objectContaining({ harness: 'fourth', stage: 'installing', bytes: { received: 10, total: 100 } }),
  ]);
  f.release();
  expect((await running).status).toBe(200);
  const after = (await progress()).items[0];
  expect(after?.stage).toBe('done');
  expect(after?.bytes).toBeUndefined();
});

test('an installer that says it installed, with nothing found afterwards, says so in one sentence and fails', async () => {
  const f = await fixture({ noInstall: true, installer: true, installerLies: true });
  f.installed(false);
  const answered = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  // The footer's sentence agrees with the card: installed but not found, said once, never "could not be installed".
  const outcome = answered.json<{ outcomes: { cause: string; reason: string }[] }>().outcomes[0];
  expect(outcome?.cause).toBe('not-found-after-install');
  expect(outcome?.reason).toContain('Fourth was installed, but this machine still cannot find it.');
  expect(outcome?.reason).not.toContain('could not be installed');
  expect(outcome?.reason.split('Fourth').length).toBe(2);
  // The page is told the truer thing: the installer said it worked, and nothing was found afterwards.
  expect((await f.host.request('GET', '/v1/runtimes/machine/tools/install/progress')).json()).toMatchObject({
    running: false,
    items: [
      { harness: 'fourth', stage: 'failed', sentence: 'Fourth was installed, but this machine still cannot find it.' },
    ],
  });
});

test('a failed pinned install says the installer’s own sentence and the progress route keeps how it went', async () => {
  const f = await fixture({
    noInstall: true,
    installer: true,
    installerFails: 'The Fourth download is not the release this version expects, so it was thrown away.',
  });
  f.installed(false);
  const path = '/v1/runtimes/machine/tools/install/progress';
  expect((await f.host.request('GET', path)).json()).toEqual({ running: false, items: [] });
  const answered = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  expect(answered.json()).toMatchObject({
    outcomes: [
      {
        harness: 'fourth',
        outcome: 'failed',
        reason:
          'Fourth could not be installed: The Fourth download is not the release this version expects, so it was thrown away.',
      },
    ],
  });
  expect((await f.host.request('GET', path)).json()).toEqual({
    running: false,
    items: [
      {
        harness: 'fourth',
        how: 'Download Fourth 1.0.0 from its official release.',
        stage: 'failed',
        sentence:
          'Fourth could not be installed: The Fourth download is not the release this version expects, so it was thrown away.',
      },
    ],
  });
});

test('a failed pinned install never shows a path on this machine or a credential-shaped word', async () => {
  const f = await fixture({
    noInstall: true,
    installer: true,
    installerFails:
      'Could not unpack /home/me/.ferretry/state/fourth/downloads/fourth/1.0.0/candidate with token=sk-ant-abcdefghijklmnopqrstuvwxyz123456.',
  });
  f.installed(false);
  const answered = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  const reason = answered.json<{ outcomes: { reason: string }[] }>().outcomes[0]?.reason ?? '';
  expect(reason).toContain('Fourth could not be installed: Could not unpack (a folder on this machine)');
  expect(reason.split('could not be installed').length).toBe(2);
  expect(reason).not.toContain('/home/me');
  expect(reason).not.toContain('sk-ant-');
});

test('an installer whose own sentence already says it could not install is not wrapped a second time', async () => {
  const f = await fixture({
    noInstall: true,
    installer: true,
    installerFails: 'Codex could not be installed because the download did not match.',
  });
  f.installed(false);
  const answered = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  const outcome = answered.json<{ outcomes: { cause: string; reason: string }[] }>().outcomes[0];
  // The installer's sentence is the whole reason: no "Fourth could not be installed: " in front of it.
  expect(outcome?.cause).toBe('failed');
  expect(outcome?.reason).toBe('Codex could not be installed because the download did not match.');
  expect(outcome?.reason).not.toContain('Fourth');
  const progress = (await f.host.request('GET', '/v1/runtimes/machine/tools/install/progress')).json<{
    items: { sentence: string }[];
  }>();
  expect(progress.items[0]?.sentence).toBe('Codex could not be installed because the download did not match.');
});

test('a download that was ended for silence says so in its card, and the install lock is free for the Retry', async () => {
  const f = await fixture({
    noInstall: true,
    installer: true,
    installerFails:
      'Fourth could not be installed because the download stopped: nothing arrived for 120 seconds, so it was ended.',
  });
  f.installed(false);
  const post = () => f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } });
  const first = await post();
  expect(first.status).toBe(200);
  expect(first.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'failed' }] });
  const progress = (await f.host.request('GET', '/v1/runtimes/machine/tools/install/progress')).json<{
    running: boolean;
    items: { stage: string; sentence: string }[];
  }>();
  expect(progress.running).toBe(false);
  expect(progress.items[0]).toMatchObject({
    stage: 'failed',
    sentence:
      'Fourth could not be installed because the download stopped: nothing arrived for 120 seconds, so it was ended.',
  });
  // The lock is free after exactly that end: the Retry is an install, never a refusal.
  expect((await post()).status).toBe(200);
  expect(f.installerRuns()).toBe(2);
});

test('a pinned install that works ends done, with how it gets here, and a retry starts the tool over', async () => {
  const f = await fixture({ noInstall: true, installer: true });
  f.installed(false);
  await f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } });
  const progress = await f.host.request('GET', '/v1/runtimes/machine/tools/install/progress');
  expect(progress.json()).toEqual({
    running: false,
    items: [{ harness: 'fourth', how: 'Download Fourth 1.0.0 from its official release.', stage: 'done' }],
  });
});

test('the scan labels a configured or PATH copy as the person’s own, and says nothing of the pinned one', async () => {
  const notes: Record<string, string | undefined> = {};
  for (const source of ['configured', 'path', 'pinned'] as const) {
    const f = await fixture({ noInstall: true, installer: true, source });
    const scan = await f.host.request('GET', '/v1/runtimes/setup/scan');
    notes[source] = scan
      .json<{ tools: { harness: string; installed: boolean; note?: string }[] }>()
      .tools.find(tool => tool.harness === 'fourth')?.note;
  }
  expect(notes.configured).toContain("not Ferretry's pinned copy");
  expect(notes.path).toContain("not Ferretry's pinned copy");
  expect(notes.pinned).toBeUndefined();
});

test('a copy only on PATH does not answer already-installed: the pinned installer is offered and runs', async () => {
  const f = await fixture({ noInstall: true, installer: true, source: 'path' });
  const installed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  expect(installed.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'installed' }] });
  expect(f.installerRuns()).toBe(1);
  const again = await f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } });
  expect(again.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'already-installed' }] });
  expect(f.installerRuns()).toBe(1);
});

test('a configured binary is the person’s explicit choice: the installer is not offered over it', async () => {
  const f = await fixture({ noInstall: true, installer: true, source: 'configured' });
  const installed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  expect(installed.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'already-installed' }] });
  expect(f.installerRuns()).toBe(0);
});

test('a harness whose installer is opt-in is marked so in the scan, and is still installable on request', async () => {
  const f = await fixture({ noInstall: true, installer: true, optIn: true });
  f.installed(false);
  const scan = await f.host.request('GET', '/v1/runtimes/setup/scan');
  expect(scan.json<{ tools: unknown[] }>().tools).toContainEqual({
    harness: 'fourth',
    label: 'Fourth',
    installed: false,
    optIn: true,
    install: { kind: 'runnable', command: 'download Fourth 1.0.0 from its official release', pinned: true },
  });
  const installed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  expect(installed.json()).toMatchObject({ outcomes: [{ harness: 'fourth', outcome: 'installed' }] });
});

test('a start that names nothing takes claude-default whatever tool it runs in, never a runtime made from another login', async () => {
  const f = await fixture();
  // Only its own file says so: no default is saved, and the runtime made from the key must not step in for it.
  f.host.setConfig('runtimes', { 'claude-default': { harness: 'fourth', login: 'key', profile: 'plain' } });
  expect(await f.api.default()).toBe(RuntimeIdSchema.parse('claude-default'));
  const started = await f.api.resolve();
  expect(started.ok ? started.runtime.id : started.sentence).toBe('claude-default');
});

test('the generic port resolves the configured default and its catalog without legacy model translation', async () => {
  const f = await fixture();
  f.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom' });
  expect(await f.api.default()).toBe(RuntimeIdSchema.parse('custom'));
  expect((await f.api.resolve()).ok).toBe(true);
  const api = f.generic.api({
    ...f.api,
    listFor: async () => await f.api.list(),
    derived: () => ({ runtimes: new Map(), profiles: new Map() }),
  });
  const logins = (await f.logins.list()).logins;
  expect(await api.listFor(logins)).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: RuntimeIdSchema.parse('custom'), harness: 'fourth' })]),
  );
  // No login, no tool runtime: what is left is what the account side (stood in for by the whole list here) gives.
  expect((await api.listFor([])).map(row => row.id as string)).toEqual(['key']);
  const source = f.generic.start({
    resolve: async () => ({ ok: true, harness: 'fourth', login: 'key' }),
    login: async () => ({ ok: true }),
  });
  expect(await source.resolve('custom')).toEqual({
    ok: true,
    harness: 'fourth',
    login: 'key',
    model: 'provider/model',
  });
  expect(await source.catalog?.('custom')).toMatchObject({
    harness: 'fourth',
    choices: [{ value: 'provider/model', context: 123_456, reasoningEfforts: [{ value: 'native' }], isDefault: true }],
  });
  expect(await source.catalog?.('missing')).toBeUndefined();
  f.models({ choices: [{ id: 'provider/model', label: 'Model' }] });
  expect(await source.resolve('custom')).toEqual({ ok: true, harness: 'fourth', login: 'key' });
  expect(await source.catalog?.('custom')).toEqual({
    harness: 'fourth',
    source: 'wrapper-inventory',
    choices: [{ value: 'provider/model', label: 'Model', reasoningEfforts: [] }],
  });
  f.modelFailure(true);
  expect(await source.resolve('custom')).toEqual({
    ok: false,
    sentence: 'Fourth could not report its installation and models',
  });
  f.modelFailure(false);
  f.installed(false);
  expect((await f.api.resolve(RuntimeIdSchema.parse('custom'))).ok).toBe(false);
});

test('an aborted or stale apply writes nothing, stays reviewable, and shares the legacy apply serialisation', async () => {
  const f = await fixture({ configured: false });
  const native = f.generic.assembly(f.base);
  const staged = await native.catalog.propose({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'key',
    profile: 'plain',
    harness: 'fourth',
    create: true,
  });
  const controller = new AbortController();
  controller.abort();
  await expect(
    native.catalog.apply(staged.id, undefined, undefined, { signal: controller.signal }),
  ).rejects.toMatchObject({ status: 499 });
  expect((await native.catalog.read(staged.id)).state).toBe('pending');
  f.host.setConfig('runtimes', {
    custom: { harness: 'fourth', login: 'key', profile: 'plain', disabled: { reason: 'changed after review' } },
  });
  await expect(native.catalog.apply(staged.id, undefined)).rejects.toMatchObject({ status: 409 });
  expect((await native.catalog.read(staged.id)).state).toBe('pending');
  expect((await f.api.get(RuntimeIdSchema.parse('custom')))?.launch).toMatchObject({ available: false });
});

test('a profile edit after review conflicts atomically, and removing a native default preserves other settings', async () => {
  const f = await fixture({ configured: false });
  const staged = await f.proposal({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'key',
    profile: 'plain',
    harness: 'fourth',
    create: true,
  });
  f.host.setConfig('profiles', { plain: { contents: ['modelSets/pinned'] } });
  expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(409);
  expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeUndefined();
  const ready = await fixture();
  ready.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom', browserPorts: 'random' });
  expect(await ready.api.changeProfileLayers({ kind: 'add', profile: 'plain', layer: 'mcp/custom' })).toMatchObject({
    kind: 'refused',
    sentence: 'Fourth runs on profile plain and takes only model sets, so a layer cannot be added to it',
  });
  expect(
    (await ready.proposal({ kind: 'profile.put', name: 'plain', layers: ['modelSets/pinned'], create: false })).status,
  ).toBe(409);
  const remove = await ready.proposal({ kind: 'runtime.remove', name: 'custom' });
  expect((await ready.apply(remove.json<{ id: string }>().id)).status).toBe(200);
  expect(ready.kernel.config.file(RUNTIMES_CONFIG as never)).toEqual({
    browserPorts: 'random',
    withoutRuntime: ['key'],
  });
});

test('install failure and missing install capability are typed, with no package output returned', async () => {
  const f = await fixture();
  f.installed(false);
  f.installExit(1);
  const failed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth'] },
  });
  expect(failed.status).toBe(200);
  expect(failed.json()).toMatchObject({ outcomes: [{ outcome: 'failed', output: [] }] });
  f.installThrows(true);
  expect(
    (await f.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } })).status,
  ).toBe(200);
  f.detectFailure(true);
  expect((await f.host.request('GET', '/v1/runtimes/machine')).status).toBe(409);
  const unsupported = await fixture({ noInstall: true });
  unsupported.installed(false);
  const scan = await unsupported.host.request('GET', '/v1/runtimes/setup/scan');
  expect(scan.json<{ tools: unknown[] }>().tools).toContainEqual({
    harness: 'fourth',
    label: 'Fourth',
    installed: false,
    install: {
      kind: 'no-package-manager',
      reason: 'Ferretry has no install step for Fourth: install its CLI so `fourth` is on PATH.',
    },
  });
  expect(
    (await unsupported.host.request('POST', '/v1/runtimes/machine/tools/install', { body: { harnesses: ['fourth'] } }))
      .status,
  ).toBe(409);
  expect(unsupported.spawns).toEqual([]);
  const unavailableManager = await fixture({ noManagers: true });
  unavailableManager.installed(false);
  expect((await unavailableManager.host.request('GET', '/v1/runtimes/setup/scan')).json()).toMatchObject({
    tools: expect.arrayContaining([
      expect.objectContaining({
        harness: 'fourth',
        install: {
          kind: 'no-package-manager',
          reason: 'No supported package manager is available for Fourth.',
          manualCommand: 'npm install -g fixture-fourth',
        },
      }),
    ]),
  });
  f.detectFailure(false);
  f.installThrows(false);
  f.installExit(0);
  const mixed = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
    body: { harnesses: ['fourth', 'codex'] },
  });
  expect(mixed.status).toBe(200);
  expect(mixed.json()).toMatchObject({
    outcomes: expect.arrayContaining([
      expect.objectContaining({ harness: 'fourth', outcome: 'installed' }),
      expect.objectContaining({ harness: 'codex' }),
    ]),
  });
});

test('the start source forwards a native runtime default model and turns a refused read into a typed refusal', async () => {
  const f = await fixture();
  expect(await f.source?.resolve('custom', undefined, 'auto')).toMatchObject({ ok: true, model: 'provider/model' });
  const custom = RuntimeIdSchema.parse('custom');
  const answer = { ok: true as const, harness: 'fourth', login: 'key' };
  const source = f.generic.start({ resolve: async () => answer, login: async () => ({ ok: true }) });
  expect(await source.resolve(custom)).toEqual({ ...answer, model: 'provider/model' });
  f.models({ choices: [{ id: 'provider/model', label: 'Model' }] });
  expect(await source.resolve(custom)).toEqual(answer);
  f.modelFailure(true);
  expect(await source.resolve(custom)).toEqual({
    ok: false,
    sentence: 'Fourth could not report its installation and models',
  });
  const refused = { ok: false as const, refusal: 'unknown' as const, sentence: 'not here' };
  const passed = f.generic.start({ resolve: async () => refused, login: async () => ({ ok: true }) });
  expect(await passed.resolve(custom)).toEqual(refused);
});

test('the machine view carries what a login with no runtime yet would offer, and leaves out a login the tool cannot read', async () => {
  const f = await fixture({ configured: false });
  const seen = async () =>
    (await f.host.request('GET', '/v1/runtimes/machine')).json<{ nativeModels?: unknown }>().nativeModels;
  expect(await seen()).toEqual([{ login: 'key', harness: 'fourth', models: ['provider/model'] }]);
  f.modelFailure(true);
  expect(await seen()).toBeUndefined();
});

test('a harness that declares a machine sign-in runs a runtime with no login record; one without the fact still refuses it', async () => {
  const files = { custom: { harness: 'fourth', login: 'fourth', profile: 'plain' } };
  const machine = await fixture({ configured: false, files, signIn: 'machine' });
  const listed = await machine.host.request('GET', '/v1/runtimes');
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  const row = listed
    .json<{
      runtimes: { name: string; credential: { id: string; store: string; label?: string; status?: string } }[];
    }>()
    .runtimes.find(row => row.name === 'custom');
  expect(row?.credential).toEqual({
    id: 'fourth',
    store: 'host',
    label: "this computer's sign-in",
    status: 'checking',
  });
  expect(await machine.start()).toEqual({ allow: true });
  // The start answer names the harness and a model and NO login, so nothing asks Logins for one.
  expect(await machine.source?.resolve('custom')).toEqual({ ok: true, harness: 'fourth', model: 'provider/model' });
  expect(await machine.source?.resolve('custom', 'codex')).toMatchObject({ ok: false });
  expect(
    await machine.generic.decide({
      runtime: 'custom',
      harness: 'fourth',
      model: 'other/model',
      ferret: 't',
    } as StartDecideInput),
  ).toMatchObject({
    allow: false,
  });
  // A runtime that cannot launch now (its tool is not installed) is refused by its own reason, with no login read.
  machine.installed(false);
  expect(await machine.source?.resolve('custom')).toEqual({
    ok: false,
    sentence: 'runtime custom was not started: Install Fourth',
  });
  machine.installed(true);
  // No default model offered: the answer names the harness alone.
  machine.models({ choices: [{ id: 'provider/model', label: 'Real fixture model' }] });
  expect(await machine.source?.resolve('custom')).toEqual({ ok: true, harness: 'fourth' });
  machine.models({ choices: [{ id: 'provider/model', label: 'Real fixture model' }], default: 'provider/model' });
  const offered = (await machine.host.request('GET', '/v1/runtimes/machine')).json<{
    nativeModels?: { login: string; harness: string; models: string[] }[];
  }>();
  expect(offered.nativeModels).toContainEqual({ login: 'fourth', harness: 'fourth', models: ['provider/model'] });
  // The machine view carries the fact itself, so a surface offers a no-login pick from it and never from a tool's name.
  const viewed = (await machine.host.request('GET', '/v1/runtimes/machine')).json<{
    tools: { harness: string; signIn?: string }[];
  }>();
  expect(viewed.tools.find(tool => tool.harness === 'fourth')?.signIn).toBe('machine');

  const unreadable = await fixture({ configured: false, files, signIn: 'machine', invalidState: RUNTIME_ITEMS });
  expect(await unreadable.source?.resolve('custom')).toMatchObject({
    ok: false,
    sentence: expect.stringContaining('could not be read'),
  });

  const plain = await fixture({ configured: false, files });
  const refused = await plain.source?.resolve('custom');
  expect(
    (await plain.host.request('GET', '/v1/runtimes/machine'))
      .json<{ tools: { harness: string; signIn?: string }[] }>()
      .tools.find(tool => tool.harness === 'fourth')?.signIn,
  ).toBeUndefined();
  expect(refused).toMatchObject({ ok: false, sentence: expect.stringContaining('Login fourth does not exist') });
  expect(await plain.start()).toMatchObject({
    allow: false,
    reason: expect.stringContaining('Login fourth does not exist'),
  });
});

test('a machine whose only runtime is on a registered harness is set up, and one with none is not', async () => {
  const setUp = async (files: Record<string, { harness: string; login: string; profile: string }>) => {
    const { host } = await fixture({ configured: false, files, keyOfThisToolOnly: true });
    const { setUp, runtimeCount } = (await host.request('GET', '/v1/runtimes/machine')).json<{
      setUp: boolean;
      runtimeCount: number;
    }>();
    return [setUp, runtimeCount];
  };
  expect(await setUp({ only: { harness: 'fourth', login: 'key', profile: 'plain' } })).toEqual([true, 1]);
  expect(await setUp({})).toEqual([false, 0]);
});

test('a machine sign-in harness allows a second and a third runtime on the one sign-in: same login id, nothing copied, the first untouched', async () => {
  const f = await fixture({
    configured: false,
    files: { first: { harness: 'fourth', login: 'fourth', profile: 'plain' } },
    signIn: 'machine',
  });
  const change = (name: string) => ({
    kind: 'runtime.put',
    name,
    credential: 'whatever',
    profile: 'plain',
    harness: 'fourth',
    create: true,
  });
  const firstBefore = JSON.stringify(f.kernel.config.collection(RUNTIME_ITEMS as never).get('first'));
  let asked = 0;
  f.logins.launchRefusal = async () => {
    asked += 1;
    return undefined;
  };
  for (const name of ['second', 'third']) {
    const staged = await f.proposal(change(name));
    expect(staged.status, JSON.stringify(staged.body)).toBe(200);
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
  }
  const files = f.kernel.config.collection(RUNTIME_ITEMS as never);
  // Every runtime names the harness's own key as its login: the one sign-in of this computer, counted once, whatever the number of runtimes.
  for (const name of ['first', 'second', 'third'])
    expect(files.get(name)).toMatchObject({ harness: 'fourth', login: 'fourth' });
  expect(JSON.stringify(files.get('first'))).toBe(firstBefore);
  for (const name of ['first', 'second', 'third']) expect(await f.source?.resolve(name)).toMatchObject({ ok: true });
  // No login was read or spent for any of them: the sign-in is the computer's own, so nothing of it was copied or asked for.
  expect(asked).toBe(0);
  const rows = (await f.host.request('GET', '/v1/runtimes')).json<{
    runtimes: { name: string; credential: { id: string; store: string; label?: string } }[];
  }>().runtimes;
  for (const name of ['first', 'second', 'third'])
    expect(rows.find(row => row.name === name)?.credential).toMatchObject({
      id: 'fourth',
      store: 'host',
      label: "this computer's sign-in",
    });
});

test('two staged creates of a machine sign-in harness both apply', async () => {
  const f = await fixture({ configured: false, signIn: 'machine' });
  const stage = async (name: string) => {
    const staged = await f.proposal({
      kind: 'runtime.put',
      name,
      credential: 'whatever',
      profile: 'plain',
      harness: 'fourth',
      create: true,
    });
    expect(staged.status, JSON.stringify(staged.body)).toBe(200);
    return staged.json<{ id: string }>().id;
  };
  const first = await stage('first');
  const second = await stage('second');
  expect((await f.apply(first)).status).toBe(200);
  expect((await f.apply(second)).status).toBe(200);
  expect(f.kernel.config.collection(RUNTIME_ITEMS as never).has('second')).toBe(true);
});

test('a hand-written second runtime of a machine sign-in harness is read and starts, as the first does', async () => {
  const f = await fixture({
    configured: false,
    signIn: 'machine',
    files: {
      alpha: { harness: 'fourth', login: 'fourth', profile: 'plain' },
      beta: { harness: 'fourth', login: 'fourth', profile: 'plain' },
    },
  });
  expect(await f.source?.resolve('alpha')).toMatchObject({ ok: true });
  expect(await f.source?.resolve('beta')).toMatchObject({ ok: true });
});

test('a runtime added on a login only one registered tool can spend runs that tool, with no harness named', async () => {
  const f = await fixture({ configured: false, solo: true });
  const staged = await f.proposal({
    kind: 'runtime.put',
    name: 'solo-rt',
    credential: 'solo',
    profile: 'fourth-plain',
    create: true,
    createPlainProfile: true,
  });
  expect(staged.status, JSON.stringify(staged.body)).toBe(200);
  expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
  expect(f.kernel.config.collection(RUNTIME_ITEMS as never).get('solo-rt')).toMatchObject({
    harness: 'fourth',
    login: 'solo',
  });
  expect((await f.api.get(RuntimeIdSchema.parse('solo-rt')))?.harness).toBe('fourth');
});

test('a login that is SHARED (Claude Code spends it too, as DeepSeek’s key is for dsh) makes the named tool’s runtime, and the login is not taken from Claude Code', async () => {
  const f = await fixture({ configured: false });
  const staged = await f.proposal({
    kind: 'runtime.put',
    name: 'shared-rt',
    credential: 'key',
    profile: 'fourth-plain',
    harness: 'fourth',
    create: true,
    createPlainProfile: true,
  });
  expect(staged.status, JSON.stringify(staged.body)).toBe(200);
  expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
  expect(f.kernel.config.collection(RUNTIME_ITEMS as never).get('shared-rt')).toMatchObject({
    harness: 'fourth',
    login: 'key',
  });
  expect((await f.api.get(RuntimeIdSchema.parse('shared-rt')))?.harness).toBe('fourth');
});

test('a login Claude Code can spend still makes a Claude Code runtime when no harness is named', async () => {
  const f = await fixture({ configured: false });
  const staged = await f.proposal({
    kind: 'runtime.put',
    name: 'claude-rt',
    credential: 'key',
    profile: 'plain',
    create: true,
  });
  // Not the native path: it is the account provisioner's to answer, never a Fourth runtime.
  expect(JSON.stringify(staged.body)).not.toContain('fourth');
  expect(f.kernel.config.collection(RUNTIME_ITEMS as never).has('claude-rt')).toBe(false);
});

test('a refusal names the real cause: a built-in Claude Code and Codex profile, and a profile with instruction layers', async () => {
  const f = await fixture({ configured: false, solo: true });
  const builtin = await f.proposal({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'solo',
    profile: 'ferretry-codex',
    harness: 'fourth',
    create: true,
  });
  expect(builtin.status).toBe(409);
  expect(JSON.stringify(builtin.body)).toContain(
    'Profile ferretry-codex is built in for Claude Code and Codex and holds their instructions and settings, which Fourth cannot use',
  );
  expect(JSON.stringify(builtin.body)).not.toContain('does not exist');
  expect(JSON.stringify(builtin.body)).not.toContain('not supported by Ferretry yet');
  const absent = await f.proposal({
    kind: 'runtime.put',
    name: 'custom',
    credential: 'solo',
    profile: 'nowhere',
    harness: 'fourth',
    create: true,
  });
  expect(absent.status).toBe(409);
  expect(JSON.stringify(absent.body)).toContain('Profile nowhere does not exist');
});

test('a configured binary path that is not there is named, and the fix is that path or the override, never PATH', async () => {
  const unsupported = await fixture({ noInstall: true, binary: '/nonexistent/fourth' });
  unsupported.installed(false);
  const scan = await unsupported.host.request('GET', '/v1/runtimes/setup/scan');
  expect(scan.json<{ tools: unknown[] }>().tools).toContainEqual({
    harness: 'fourth',
    label: 'Fourth',
    installed: false,
    install: {
      kind: 'no-package-manager',
      reason:
        'Fourth is set to run /nonexistent/fourth, which is not there: fix that path or change the binary setting.',
    },
  });
});

test('a registered harness says how its replies are talked to: one plain line until it declares a measured protocol', async () => {
  const f = await fixture();
  const channelOf = async () => {
    const listed = await f.host.request('GET', '/v1/runtimes');
    return listed
      .json<{ runtimes: { name: string; channel?: unknown }[] }>()
      .runtimes.find(row => row.name === 'custom')?.channel;
  };
  expect(await channelOf()).toEqual({
    asked: 'default',
    resolved: 'typed',
    replies: { control: 'line', line: 'Fourth has no live route in Ferretry yet, so it runs normally.' },
  });
  (f.facts as { protocol?: unknown }).protocol = {
    kind: 'acp',
    streams: true,
    typedRoute: true,
    evidence: 'measured',
  };
  expect(await channelOf()).toMatchObject({
    resolved: 'typed',
    replies: { control: 'choice', protocol: 'acp', defaultsTo: 'typed', liveRepliesOn: false },
  });
});

test('the Replies control cannot write to a registered harness that declares no protocol with a normal route', async () => {
  const f = await fixture();
  const staged = await f.proposal({ kind: 'runtime.channel', name: 'custom', channel: 'typed' });
  expect(staged.status).toBe(409);
  expect(JSON.stringify(staged.body)).toContain('Fourth: not supported by Ferretry yet');
  // A protocol that is the only route has nothing to switch either.
  (f.facts as { protocol?: unknown }).protocol = {
    kind: 'acp',
    streams: true,
    typedRoute: false,
    evidence: 'measured',
  };
  const only = await f.proposal({ kind: 'runtime.channel', name: 'custom', channel: 'protocol' });
  expect(only.status).toBe(409);
  expect(JSON.stringify(only.body)).toContain('Fourth: not supported by Ferretry yet');
});

describe.each(['copilot', 'opencode'])(
  'a %s runtime: its protocol has a normal route, so the Replies control can write',
  key => {
    const withProtocol = async (file: Record<string, unknown> = {}) => {
      const f = await fixture({
        key,
        files: { custom: { harness: key, login: 'key', profile: 'plain', ...file } },
      });
      (f.facts as { protocol?: unknown }).protocol = {
        kind: 'acp',
        streams: true,
        typedRoute: true,
        evidence: 'measured',
      };
      return f;
    };
    const file = (f: Awaited<ReturnType<typeof fixture>>) =>
      f.kernel.config.collection(RUNTIME_ITEMS as never).get('custom');

    test('a pick stages and writes only the channel key; default removes it', async () => {
      const f = await withProtocol();
      const staged = await f.proposal({ kind: 'runtime.channel', name: 'custom', channel: 'protocol' });
      expect(staged.status).toBe(200);
      expect(staged.json()).toMatchObject({ summary: 'Set how runtime custom replies', state: 'pending' });
      expect((await f.apply(staged.json<{ id: string }>().id)).json()).toMatchObject({
        outcome: 'executed',
        executor: 'runtime',
      });
      expect(file(f)).toEqual({ harness: key, login: 'key', profile: 'plain', channel: 'protocol' });
      const back = await f.proposal({ kind: 'runtime.channel', name: 'custom', channel: 'default' });
      expect((await f.apply(back.json<{ id: string }>().id)).status).toBe(200);
      expect(file(f)).toEqual({ harness: key, login: 'key', profile: 'plain' });
    });

    test('a write is a key patch, never a rewrite of the file: the staged document is the channel patch alone', async () => {
      const f = await withProtocol({ channel: 'typed' });
      const staged = await f.proposal({ kind: 'runtime.channel', name: 'custom', channel: 'protocol' });
      const preview = staged.json<{ preview: { documents: { path: string; bytes: number }[] } }>().preview;
      expect(preview.documents).toEqual([
        { path: 'runtimes/custom.yaml', bytes: JSON.stringify({ channel: 'protocol' }).length },
      ]);
    });

    test('a runtime that does not exist is still refused, and a staged change applies once', async () => {
      const f = await withProtocol();
      expect((await f.proposal({ kind: 'runtime.channel', name: 'nowhere', channel: 'typed' })).status).toBe(409);
      const staged = await f.proposal({ kind: 'runtime.channel', name: 'custom', channel: 'typed' });
      const id = staged.json<{ id: string }>().id;
      expect((await f.apply(id)).status).toBe(200);
      expect((await f.apply(id)).status).toBe(409);
      expect(file(f)).toMatchObject({ channel: 'typed' });
    });
  },
);

test('a tool’s plugin being off does not take the Claude runtime of the same login away', async () => {
  const f = await fixture();
  expect(await f.api.resolve(RuntimeIdSchema.parse('key'))).toMatchObject({ ok: true });
  f.enabled(false);
  expect(await f.api.resolve(RuntimeIdSchema.parse('key'))).toMatchObject({ ok: true });
});

describe('machine.settings while the default is a tool of its own', () => {
  const SETTINGS = (moved: Record<string, unknown> = {}) => ({
    kind: 'machine.settings',
    defaultRuntime: null,
    browserPorts: 'random',
    browserFirewallFailure: 'warn',
    autoResume: true,
    ...moved,
  });
  const saved = (f: Awaited<ReturnType<typeof fixture>>) => f.kernel.config.file(RUNTIMES_CONFIG as never);
  const save = async (f: Awaited<ReturnType<typeof fixture>>, change: unknown) => {
    const staged = await f.proposal(change);
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    return staged;
  };

  test('setting the default to a tool of its own saves it, with the other keys, and the machine reports it', async () => {
    const f = await fixture();
    const staged = await save(f, SETTINGS({ defaultRuntime: 'custom', autoResume: false }));
    expect(staged.json()).toMatchObject({
      summary: 'Set the default runtime for new agents to custom; auto-resume after restart off',
    });
    expect((await f.apply(staged.json<{ id: string }>().id)).json()).toMatchObject({ outcome: 'executed' });
    expect(saved(f)).toEqual({ defaultRuntime: 'custom', autoResume: false });
    expect(await f.api.default()).toBe(RuntimeIdSchema.parse('custom'));
  });

  test('auto-resume saves while the default is a tool of its own, and the default stays', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom' });
    const staged = await save(f, SETTINGS({ defaultRuntime: 'custom', autoResume: false }));
    expect(staged.json()).toMatchObject({ summary: 'Set auto-resume after restart off' });
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ defaultRuntime: 'custom', autoResume: false });
  });

  test('the other two keys save the same way, and a port setting back to its default drops its key', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom' });
    const first = await save(
      f,
      SETTINGS({ defaultRuntime: 'custom', browserPorts: 'per-user', browserFirewallFailure: 'refuse' }),
    );
    await f.apply(first.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ defaultRuntime: 'custom', browserPorts: 'per-user', browserFirewallFailure: 'refuse' });
    const back = await save(f, SETTINGS({ defaultRuntime: 'custom' }));
    await f.apply(back.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ defaultRuntime: 'custom' });
  });

  test('a save that changes nothing keeps the default and writes nothing', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom' });
    const staged = await save(f, SETTINGS({ defaultRuntime: 'custom' }));
    expect(staged.json()).toMatchObject({ summary: 'Keep machine settings the same' });
    expect(staged.json<{ preview: { documents: unknown[] } }>().preview.documents).toEqual([]);
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ defaultRuntime: 'custom' });
  });

  test('the default the machine reports without a saved one (claude-default in a tool of its own) is not written back', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes', {
      'claude-default': { harness: 'fourth', login: 'key', profile: 'plain' },
      custom: { harness: 'fourth', login: 'key', profile: 'plain' },
    });
    const staged = await save(f, SETTINGS({ defaultRuntime: 'claude-default', autoResume: false }));
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ autoResume: false });
  });

  test('going back to a Claude runtime replaces the tool of its own', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom' });
    const staged = await save(f, SETTINGS({ defaultRuntime: 'key' }));
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toMatchObject({ defaultRuntime: 'key' });
  });

  test('automatic (null) clears a default that is a tool of its own', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes.yaml', { defaultRuntime: 'custom', autoResume: false });
    const staged = await save(f, SETTINGS({ autoResume: false }));
    expect(staged.json()).toMatchObject({ summary: 'Set the default runtime for new agents back to automatic' });
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ autoResume: false });
  });

  test('a name that is no runtime anywhere is still refused', async () => {
    const f = await fixture();
    expect((await f.proposal(SETTINGS({ defaultRuntime: 'nowhere' }))).status).toBe(409);
  });

  test('a staged save applies once', async () => {
    const f = await fixture();
    const staged = await save(f, SETTINGS({ defaultRuntime: 'custom' }));
    const id = staged.json<{ id: string }>().id;
    expect((await f.apply(id)).status).toBe(200);
    expect((await f.apply(id)).status).toBe(409);
  });
});

describe('a tool of its own and the logins nothing is derived for', () => {
  const saved = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.kernel.config.file(RUNTIMES_CONFIG as never) as
      | { withoutRuntime?: string[]; defaultRuntime?: string }
      | undefined;

  test('removing the last runtime on a login adds it, says so, and keeps the one Ferretry derived from coming back', async () => {
    const f = await fixture();
    expect((await f.api.list()).map(row => row.id as string)).toContain('key');
    const staged = await f.proposal({ kind: 'runtime.remove', name: 'custom' });
    expect(staged.json<{ consequences: string[] }>().consequences).toEqual([
      'Ferrets already running on it keep going. Its past sessions stay in history.',
      'Ferretry will not make one for this login again; add one any time.',
    ]);
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(saved(f)?.withoutRuntime).toEqual(['key']);
    expect((await f.api.list()).map(row => row.id as string)).not.toContain('key');
  });

  test('what the config layer would hold asks for the passkey before the write; without it nothing is written and the change waits', async () => {
    const f = await fixture({ solo: true });
    const native = f.generic.assembly(f.base);
    const on = (name: string, credential: string) =>
      ({ kind: 'runtime.put', name, credential, profile: 'plain', harness: 'fourth', create: true }) as const;
    const asked: [string, boolean | undefined][] = [];
    const ends: string[] = [];
    const bracket = (yes: boolean) => ({
      open: (kind: string, needs?: boolean) => {
        asked.push([kind, needs]);
        if (needs === true && !yes) throw new Error('the page asks for a passkey');
        return { covered: true, end: () => void ends.push(kind) };
      },
    });
    const file = (name: string) =>
      f.kernel.config.collection(RUNTIME_ITEMS as never).get(name) as { login?: string } | undefined;

    // The name of the login `solo`'s own runtime, on another login.
    const taken = await native.catalog.propose(on('solo', 'key'));
    await expect(native.catalog.apply(taken.id, undefined, undefined, bracket(false))).rejects.toThrow('passkey');
    expect(file('solo')).toBeUndefined();
    await native.catalog.apply(taken.id, undefined, undefined, bracket(true));
    expect(file('solo')?.login).toBe('key');
    // Added under a new name: nothing to ask.
    const added = await native.catalog.propose(on('evening', 'solo'));
    await native.catalog.apply(added.id, undefined, undefined, bracket(false));
    // Taken away.
    const removed = await native.catalog.propose({ kind: 'runtime.remove', name: 'evening' });
    await expect(native.catalog.apply(removed.id, undefined, undefined, bracket(false))).rejects.toThrow('passkey');
    expect(file('evening')?.login).toBe('solo');
    await native.catalog.apply(removed.id, undefined, undefined, bracket(true));
    expect(file('evening')).toBeUndefined();

    expect(asked).toEqual([
      ['runtime.put', true],
      ['runtime.put', true],
      ['runtime.put', false],
      ['runtime.remove', true],
      ['runtime.remove', true],
    ]);
    expect(ends).toEqual(['runtime.put', 'runtime.put', 'runtime.remove']);
  });

  test('removing one of two keeps the login off the list, and removing the default clears it in the same write', async () => {
    const f = await fixture({ files: { second: { harness: 'fourth', login: 'key', profile: 'plain' } } });
    f.host.setConfig('runtimes.yaml', { defaultRuntime: 'second' });
    const staged = await f.proposal({ kind: 'runtime.remove', name: 'second' });
    expect(staged.json<{ consequences: string[] }>().consequences).toHaveLength(1);
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toEqual({});
    const last = await f.proposal({ kind: 'runtime.remove', name: 'custom' });
    await f.apply(last.json<{ id: string }>().id);
    expect(saved(f)).toEqual({ withoutRuntime: ['key'] });
  });

  test('adding a runtime on the login takes it out again', async () => {
    const f = await fixture({ configured: false });
    f.host.setConfig('runtimes.yaml', { withoutRuntime: ['key', 'other'] });
    const staged = await f.proposal({
      kind: 'runtime.put',
      name: 'fresh',
      credential: 'key',
      profile: 'plain',
      harness: 'fourth',
      create: true,
    });
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(saved(f)?.withoutRuntime).toEqual(['other']);
    const next = await f.proposal({
      kind: 'runtime.put',
      name: 'another',
      credential: 'key',
      profile: 'plain',
      harness: 'fourth',
      create: true,
    });
    expect((await f.apply(next.json<{ id: string }>().id)).status).toBe(200);
    expect(saved(f)?.withoutRuntime).toEqual(['other']);
  });

  test('adding the only one left on the list drops the key', async () => {
    const f = await fixture({ configured: false });
    f.host.setConfig('runtimes.yaml', { withoutRuntime: ['key'] });
    const staged = await f.proposal({
      kind: 'runtime.put',
      name: 'fresh',
      credential: 'key',
      profile: 'plain',
      harness: 'fourth',
      create: true,
    });
    await f.apply(staged.json<{ id: string }>().id);
    expect(saved(f)).toEqual({});
  });
});

describe('a name the owner gave a tool of its own', () => {
  const file = (f: Awaited<ReturnType<typeof fixture>>, name = 'custom') =>
    f.kernel.config.collection(RUNTIME_ITEMS as never).get(name) as Record<string, unknown> | undefined;

  test('runtime.label writes the label key alone, and the runtime shows it', async () => {
    const f = await fixture();
    const staged = await f.proposal({ kind: 'runtime.label', name: 'custom', label: ' Fourth at work ' });
    expect(staged.status).toBe(200);
    expect(staged.json()).toMatchObject({
      summary: 'Name runtime custom Fourth at work',
      preview: {
        documents: [{ path: 'runtimes/custom.yaml', bytes: JSON.stringify({ label: 'Fourth at work' }).length }],
      },
    });
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(file(f)).toEqual({ harness: 'fourth', login: 'key', profile: 'plain', label: 'Fourth at work' });
    expect((await f.api.get(RuntimeIdSchema.parse('custom')))?.label).toBe('Fourth at work');
    expect((await f.api.list()).find(row => row.id === 'custom')?.label).toBe('Fourth at work');
  });

  test('two runtimes of different tools never show one name, ignoring case', async () => {
    const f = await fixture();
    f.host.setConfig('runtimes', {
      custom: { harness: 'fourth', login: 'key', profile: 'plain' },
      other: { login: 'key', profile: 'plain', label: 'Shared' },
    });
    const clash = await f.proposal({ kind: 'runtime.label', name: 'custom', label: 'SHARED' });
    expect(clash.status).toBe(409);
    expect(JSON.stringify(clash.json())).toContain('SHARED is already the name of another runtime.');
    // The Claude side is refused by the same rule when the other runtime is the tool of its own.
    f.host.setConfig('runtimes', {
      custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'Shared' },
      other: { login: 'key', profile: 'plain' },
    });
    expect((await f.proposal({ kind: 'runtime.label', name: 'other', label: 'shared' })).status).toBe(409);
  });

  test('runtime.put takes a label on create and on update, checked the same way', async () => {
    const f = await fixture();
    const created = await f.proposal({
      kind: 'runtime.put',
      name: 'fresh',
      credential: 'key',
      profile: 'plain',
      harness: 'fourth',
      create: true,
      label: 'Fresh one',
    });
    expect((await f.apply(created.json<{ id: string }>().id)).status).toBe(200);
    expect(file(f, 'fresh')).toMatchObject({ label: 'Fresh one' });
    const update = await f.proposal({
      kind: 'runtime.put',
      name: 'fresh',
      credential: 'key',
      profile: 'plain',
      create: false,
      label: 'Fresher',
    });
    await f.apply(update.json<{ id: string }>().id);
    expect(file(f, 'fresh')).toMatchObject({ label: 'Fresher' });
    const clash = await f.proposal({
      kind: 'runtime.put',
      name: 'custom',
      credential: 'key',
      profile: 'plain',
      create: false,
      label: 'fresher',
    });
    expect(clash.status).toBe(409);
  });

  test('a start by the label reaches the tool of its own, model and all', async () => {
    const f = await fixture({
      files: { custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'Fourth Work' } },
    });
    expect(await f.source?.resolve('fourth WORK', undefined, undefined)).toMatchObject({
      ok: true,
      harness: 'fourth',
      model: 'provider/model',
      runtime: 'custom',
    });
    expect(await f.source?.catalog?.('custom')).toMatchObject({ harness: 'fourth' });
    expect(await f.source?.resolve('nobody called this', undefined, undefined)).toMatchObject({ ok: false });
  });
});

describe('a login the person set another tool up on, and the Claude runtime Ferretry made for it', () => {
  const add = { kind: 'runtime.put', name: 'mine', credential: 'key', create: true, addAnother: true };
  const files = (f: Awaited<ReturnType<typeof fixture>>) =>
    [...f.kernel.config.collection(RUNTIME_ITEMS as never).keys()].map(String).sort();
  const defaultOf = async (f: Awaited<ReturnType<typeof fixture>>) =>
    (await f.host.request('GET', '/v1/runtimes/machine')).json<{ defaultRuntime: string | null }>().defaultRuntime;

  for (const harness of ['claude-code', 'codex'])
    test(`adding ${harness} there does not bring up the one nobody chose`, async () => {
      const f = await fixture({ codexToo: true });
      expect(files(f)).toEqual(['custom']);
      const staged = await f.proposal({
        ...add,
        harness,
        profile: `ferretry-${harness === 'codex' ? 'codex' : 'claude'}`,
      });
      expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
      expect(files(f)).toEqual(['custom', 'mine']);
      expect(await defaultOf(f)).not.toBe('key');
    });

  test('the saved default is somebody’s choice: it stays', async () => {
    const f = await fixture({ codexToo: true });
    const chosen = await f.proposal({
      kind: 'machine.settings',
      defaultRuntime: 'key',
      autoResume: true,
      browserPorts: 'random',
      browserFirewallFailure: 'warn',
    });
    expect((await f.apply(chosen.json<{ id: string }>().id)).status).toBe(200);
    const staged = await f.proposal({ ...add, harness: 'claude-code', profile: 'ferretry-claude' });
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(files(f)).toEqual(['custom', 'key', 'mine']);
    expect(await defaultOf(f)).toBe('key');
  });
});

describe('a model asked for when a tool of its own is added', () => {
  const TWO: HarnessRuntimeModels = {
    choices: [
      { id: 'provider/model', label: 'Real fixture model' },
      { id: 'other/model', label: 'Other model' },
    ],
    default: 'provider/model',
  };
  const read = (f: Awaited<ReturnType<typeof fixture>>, def: unknown, name: string) =>
    f.kernel.config.collection(def as never).get(name) as Record<string, unknown> | undefined;
  const put = (over: object = {}) => ({
    kind: 'runtime.put',
    name: 'fresh',
    credential: 'key',
    harness: 'fourth',
    profile: 'plain',
    create: true,
    ...over,
  });

  test('a made profile ends with a model set of its own, written with the runtime in one apply', async () => {
    const f = await fixture({ configured: false });
    f.models(TWO);
    const staged = await f.proposal(put({ createPlainProfile: true, profile: 'fresh', model: 'other/model' }));
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    expect(
      staged
        .json<{ preview: { documents: { path: string }[] } }>()
        .preview.documents.map(d => d.path)
        .sort(),
    ).toEqual(['model-sets/fresh.yaml', 'profiles/fresh.yaml', 'runtimes/fresh.yaml']);
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(read(f, RUNTIME_ITEMS, 'fresh')).toMatchObject({ profile: 'fresh' });
    expect(read(f, PROFILE_ITEMS, 'fresh')).toEqual({ contents: ['modelSets/fresh'] });
    expect(read(f, MODEL_SET_ITEMS, 'fresh')).toEqual({ models: ['other/model'], default: 'other/model' });
    expect((await f.api.resolve(RuntimeIdSchema.parse('fresh'))).ok).toBe(true);
  });

  test('over a profile the person chose, a new profile named after the runtime ends with the new model set', async () => {
    const f = await fixture({ profile: ['modelSets/pinned'] });
    f.models(TWO);
    const staged = await f.proposal(put({ name: 'second', model: 'other/model' }));
    expect(staged.status).toBe(200);
    await f.apply(staged.json<{ id: string }>().id);
    expect(read(f, RUNTIME_ITEMS, 'second')).toMatchObject({ profile: 'second' });
    expect(read(f, PROFILE_ITEMS, 'second')).toEqual({ contents: ['modelSets/pinned', 'modelSets/second'] });
    expect(read(f, MODEL_SET_ITEMS, 'second')).toEqual({ models: ['other/model'], default: 'other/model' });
  });

  test('the model the profile already starts on makes nothing, and a made profile on the tool’s default stays empty', async () => {
    const f = await fixture({ profile: ['modelSets/pinned'] });
    f.models(TWO);
    const same = await f.proposal(put({ name: 'same', model: 'provider/model' }));
    await f.apply(same.json<{ id: string }>().id);
    expect(read(f, RUNTIME_ITEMS, 'same')).toMatchObject({ profile: 'plain' });
    const plainDefault = await f.proposal(
      put({ name: 'empty', createPlainProfile: true, profile: 'empty', model: 'provider/model' }),
    );
    await f.apply(plainDefault.json<{ id: string }>().id);
    expect(read(f, PROFILE_ITEMS, 'empty')).toEqual({ contents: [] });
  });

  test('a free name is taken when a profile or a model set already has the runtime’s name', async () => {
    const f = await fixture();
    f.models(TWO);
    const staged = await f.proposal(put({ name: 'pinned', model: 'other/model' }));
    await f.apply(staged.json<{ id: string }>().id);
    expect(read(f, RUNTIME_ITEMS, 'pinned')).toMatchObject({ profile: 'pinned-2' });
    expect(read(f, MODEL_SET_ITEMS, 'pinned-2')).toEqual({ models: ['other/model'], default: 'other/model' });
  });

  test('a made profile whose model set name is taken gets a free model set name', async () => {
    const f = await fixture({ configured: false });
    f.models(TWO);
    const staged = await f.proposal(
      put({ name: 'pinned', createPlainProfile: true, profile: 'pinned', model: 'other/model' }),
    );
    await f.apply(staged.json<{ id: string }>().id);
    expect(read(f, PROFILE_ITEMS, 'pinned')).toEqual({ contents: ['modelSets/pinned-2'] });
  });

  test('a model the tool does not offer is refused by a sentence, and nothing is staged', async () => {
    const f = await fixture();
    f.models(TWO);
    const refused = await f.proposal(put({ model: 'nowhere/model' }));
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.json())).toContain(
      'nowhere/model is not a model Fourth offers here. It offers: provider/model, other/model.',
    );
  });

  test('a long list is cut, and a model on an edit is ignored', async () => {
    const f = await fixture();
    f.models({
      choices: Array.from({ length: 10 }, (_, index) => ({ id: `m/${String(index)}`, label: `M ${String(index)}` })),
      default: 'm/0',
    });
    const refused = await f.proposal(put({ model: 'x' }));
    expect(JSON.stringify(refused.json())).toContain('m/7, and more.');
    const edit = await f.proposal(put({ name: 'custom', create: false, model: 'x' }));
    expect(edit.status).toBe(200);
  });
});

test('a label the same as the stored name of a runtime Ferretry derived never takes that name from it', async () => {
  const f = await fixture({ files: { custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'Key' } } });
  // `key` is the Claude runtime derived from the login; the first read of the roster is what makes the daemon know it.
  await f.api.list();
  const started = await f.source?.resolve('KEY', undefined, undefined);
  expect(started).toMatchObject({ ok: true, harness: 'fourth' });
  const stored = await f.source?.resolve('key', undefined, undefined);
  expect(stored).toMatchObject({ ok: true, harness: 'claude-code' });
});

test('the start check reads a name the owner gave a runtime as that runtime, and a start naming none is checked as before', async () => {
  const f = await fixture({
    files: { custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'Fourth Work' } },
  });
  const named = {
    runtime: 'fourth work',
    harness: 'fourth',
    model: 'provider/model',
    ferret: 'test',
  } as StartDecideInput;
  expect(await f.decide(named)).toEqual({ allow: true });
  expect(await f.decide({ ...named, runtime: 'custom' })).toEqual({ allow: true });
  expect(await f.decide({ ...named, runtime: undefined })).not.toMatchObject({
    reason: expect.stringContaining('fourth'),
  });
});

describe('native tools: a governed device removes or moves a runtime with ONE passkey', () => {
  test('remove: 403 loosen-config before any write, still pending; with a fresh proof it lands once', async () => {
    const governed = { fresh: 0 };
    const f = await fixture({ governed });
    const staged = await f.proposal({ kind: 'runtime.remove', name: 'custom' });
    expect(staged.status).toBe(200);
    const id = staged.json<{ id: string }>().id;
    const refused = await f.apply(id);
    expect(refused.status).toBe(403);
    expect(refused.json()).toMatchObject({
      code: 'grant_step_up_required',
      demand: { capability: 'fleet', axis: 'configure', act: 'loosen-config', subject: id },
    });
    expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeDefined();
    expect((await f.host.request('GET', `/v1/runtimes/proposals/${id}`)).json()).toMatchObject({ state: 'pending' });
    governed.fresh = 1;
    expect((await f.apply(id)).status).toBe(200);
    expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeUndefined();
    expect(governed.fresh).toBe(0);
    expect((await f.apply(id)).status).toBeGreaterThanOrEqual(400);
  });

  test('a MOVE of a runtime to another login asks for the passkey first, like a removal', async () => {
    const governed = { fresh: 0 };
    const f = await fixture({ governed, solo: true });
    const staged = await f.proposal({
      kind: 'runtime.put',
      name: 'custom',
      credential: 'solo',
      profile: 'plain',
      harness: 'fourth',
      create: false,
      addAnother: true,
    });
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    const id = staged.json<{ id: string }>().id;
    const refused = await f.apply(id);
    expect(refused.status).toBe(403);
    expect(refused.json()).toMatchObject({
      code: 'grant_step_up_required',
      demand: { act: 'loosen-config', subject: id },
    });
    governed.fresh = 1;
    expect((await f.apply(id)).status).toBe(200);
    expect(f.kernel.config.collection(RUNTIME_ITEMS as never).get('custom')).toMatchObject({ login: 'solo' });
  });

  test('a stale change of an other tool is refused (409) BEFORE the passkey: the proof stays fresh and the file is not written', async () => {
    const governed = { fresh: 1 };
    const f = await fixture({ governed });
    const staged = await f.proposal({ kind: 'runtime.remove', name: 'custom' });
    expect(staged.status).toBe(200);
    // The file changes on the machine after the staging.
    f.host.setConfig('runtimes', {
      custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'Changed by hand' },
    });
    const applied = await f.apply(staged.json<{ id: string }>().id);
    expect(applied.status).toBe(409);
    expect(governed.fresh).toBe(1);
    expect(await f.api.get(RuntimeIdSchema.parse('custom'))).toBeDefined();
  });

  test('a file that changes WHILE the passkey is asked for is not written over: refused, the act ends, the change waits', async () => {
    const f = await fixture();
    const native = f.generic.assembly(f.base);
    const removed = await native.catalog.propose({ kind: 'runtime.remove', name: 'custom' });
    const ends: string[] = [];
    const applied = native.catalog.apply(removed.id, undefined, undefined, {
      open: (kind: string) => {
        // The first look at the file is over: it changes on the machine now.
        f.host.setConfig('runtimes', {
          custom: { harness: 'fourth', login: 'key', profile: 'plain', label: 'Changed by hand' },
        });
        return { covered: true, end: () => void ends.push(kind) };
      },
    });
    await expect(applied).rejects.toThrow('The runtime configuration could not be written; review it again');
    expect(ends).toEqual(['runtime.remove']);
    expect(f.kernel.config.collection(RUNTIME_ITEMS as never).get('custom')).toMatchObject({
      label: 'Changed by hand',
    });
    expect((await native.catalog.read(removed.id))?.state).toBe('pending');
  });

  test('a label asks nothing; off and on are not changes of a native tool here (staging answers 409, no passkey question)', async () => {
    const governed = { fresh: 0 };
    const f = await fixture({ governed });
    const label = await f.proposal({ kind: 'runtime.label', name: 'custom', label: 'Fourth tool' });
    expect(label.status).toBe(200);
    expect((await f.apply(label.json<{ id: string }>().id)).status).toBe(200);
    for (const change of [
      { kind: 'runtime.disable', name: 'custom' },
      { kind: 'runtime.enable', name: 'custom' },
    ]) {
      const staged = await f.proposal(change);
      expect([change.kind, staged.status]).toEqual([change.kind, 409]);
    }
    expect(governed.fresh).toBe(0);
  });
});

describe('native tools: a FIRST runtime file over another login’s own runtime name asks, an ordinary new name does not', () => {
  const put = (name: string) => ({
    kind: 'runtime.put',
    name,
    credential: 'solo',
    profile: 'plain',
    harness: 'fourth',
    create: true,
  });

  test('named like the login "key" own runtime: asked for the passkey before the write, and lands with one proof', async () => {
    const governed = { fresh: 0 };
    const f = await fixture({ governed, solo: true, configured: false });
    const staged = await f.proposal(put('key'));
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    const id = staged.json<{ id: string }>().id;
    const refused = await f.apply(id);
    expect(refused.status).toBe(403);
    expect(refused.json()).toMatchObject({
      code: 'grant_step_up_required',
      demand: { act: 'loosen-config', subject: id },
    });
    governed.fresh = 1;
    expect((await f.apply(id)).status).toBe(200);
  });

  test('an ordinary new name asks nothing', async () => {
    const governed = { fresh: 0 };
    const f = await fixture({ governed, solo: true, configured: false });
    const staged = await f.proposal(put('plain-new'));
    expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
    const applied = await f.apply(staged.json<{ id: string }>().id);
    expect([applied.status, applied.status === 403 ? 'asked' : '']).toEqual([200, '']);
  });
});

test('a blocked download, as the daemon words it, reaches the card as words a person can act on (both sides, one chain)', async () => {
  for (const [raw, where, code] of [
    ['getaddrinfo EAI_AGAIN storage.googleapis.com', 'storage.googleapis.com', 'EAI_AGAIN'],
    ['ECONNREFUSED: Unable to connect. Is the computer able to access the url?', 'the download server', 'ECONNREFUSED'],
  ] as const) {
    const f = await fixture({ noInstall: true, installer: true, installerFails: raw });
    f.installed(false);
    const answered = await f.host.request('POST', '/v1/runtimes/machine/tools/install', {
      body: { harnesses: ['fourth'] },
    });
    const outcome = answered.json<{ outcomes: Parameters<typeof installFailureSentence>[1][] }>().outcomes[0];
    // The daemon's reason and its log line stay as they are: its own words in front of the raw error.
    expect(outcome?.reason).toBe(`Fourth could not be installed: ${raw}`);
    expect(installFailureSentence('Fourth', outcome as never, true)).toBe(
      `Fourth could not be installed: this computer could not reach ${where}. Check its internet connection, or whether a firewall or proxy blocks that address, then try again. (${code})`,
    );
  }
});

describe('a runtime on an OWN ACCOUNT of a tool that signs in by itself (Kiro)', () => {
  const FILES = {
    own: { harness: 'kiro-account', login: 'work', profile: 'plain' },
    host: { harness: 'kiro', login: 'kiro', profile: 'plain' },
    keyed: { harness: 'kiro', login: 'key', profile: 'plain' },
  };
  /** Kiro with this computer's own sign-in turned on, a key login, and the accounts Logins answers for. */
  async function world(files: Readonly<Record<string, unknown>> = FILES, allowWrite?: boolean) {
    const f = await fixture({
      key: 'kiro',
      configured: false,
      signIn: 'machine',
      files,
      ...(allowWrite === undefined ? {} : { allowWrite }),
    });
    const accounts = new Map<string, { said: 'yes' | 'no' | 'unknown'; refused?: string }>([
      ['work', { said: 'yes' }],
      ['home', { said: 'yes' }],
    ]);
    const asked: string[] = [];
    const before = f.logins.get.bind(f.logins);
    Object.assign(f.logins, {
      get: async (id: never) => {
        asked.push(id);
        return await before(id);
      },
      toolLogin: (id: string) => (accounts.has(id) ? { id, harness: 'kiro' } : undefined),
      toolLogins: () => [...accounts.keys()].map(id => ({ id, harness: 'kiro' })),
      toolLoginSaid: (id: string) => accounts.get(id)?.said ?? 'unknown',
      toolLoginRefusal: (id: string) =>
        accounts.has(id) ? accounts.get(id)?.refused : `There is no Kiro account ${id} on this computer`,
    });
    const rows = async () =>
      (await f.host.request('GET', '/v1/runtimes')).json<{
        runtimes: {
          name: string;
          harness: string;
          credential: { id: string; store: string; status?: string; label?: string };
          launch: { available: boolean; reason?: string };
        }[];
      }>().runtimes;
    const file = (name: string) => f.kernel.config.collection(RUNTIME_ITEMS as never).get(name) as object | undefined;
    const put = async (name: string, credential: string, create = true) =>
      await f.proposal({
        kind: 'runtime.put',
        name,
        credential,
        profile: 'plain',
        harness: 'kiro',
        create,
      });
    return { ...f, accounts, asked, rows, file, put };
  }

  test('each runtime keeps its own account: the own one, this computer’s and a key stand side by side', async () => {
    const f = await world();
    expect(await f.source?.resolve('own')).toMatchObject({ ok: true, harness: 'kiro', login: 'work' });
    // This computer's own sign-in names no login, as it always did.
    const host = await f.source?.resolve('host');
    expect(host).toMatchObject({ ok: true, harness: 'kiro' });
    expect(host).not.toHaveProperty('login');
    expect(await f.source?.resolve('keyed')).toMatchObject({ ok: true, harness: 'kiro', login: 'key' });
    const rows = await f.rows();
    expect(rows.find(row => row.name === 'own')).toMatchObject({
      harness: 'kiro',
      credential: { id: 'work', status: 'ready' },
      launch: { available: true },
    });
    expect(rows.find(row => row.name === 'host')?.credential).toMatchObject({ id: 'kiro', store: 'host' });
    // Asked for another tool, it says which one it runs.
    const sentence = 'runtime own runs the kiro harness, not codex';
    expect(await f.source?.resolve('own', 'codex')).toMatchObject({ ok: false, sentence });
    expect(await f.api.resolve('own' as never, 'codex' as never)).toMatchObject({
      ok: false,
      refusal: 'not_signed_in',
      sentence,
    });
    // An own account is no login of the list: nobody looked for it there.
    expect(f.asked).not.toContain('work');
  });

  test('switched off, gone or signed out: refused by its own name, never answered with another one', async () => {
    const f = await world();
    f.accounts.set('work', { said: 'yes', refused: 'The Kiro account work is switched off' });
    expect(await f.source?.resolve('own')).toEqual({
      ok: false,
      sentence: 'runtime own was not started: The Kiro account work is switched off',
    } as never);
    f.accounts.delete('work');
    expect(await f.source?.resolve('own')).toMatchObject({
      ok: false,
      sentence: 'runtime own was not started: There is no Kiro account work on this computer',
    });
    f.accounts.set('work', { said: 'no' });
    const row = (await f.rows()).find(each => each.name === 'own');
    expect(row?.credential.status).toBe('needs_sign_in');
    expect(row?.launch.available).toBe(false);
    expect(row?.launch.reason).toContain('account work is not signed in. Sign in to work in Settings, Logins');
    f.accounts.set('work', { said: 'unknown' });
    expect((await f.rows()).find(each => each.name === 'own')?.credential.status).toBe('checking');
  });

  test('no name a person gave the account leaves with the runtimes', async () => {
    const f = await world();
    Object.assign(f.logins, { toolLogin: () => ({ id: 'work', harness: 'kiro', label: 'ada@studio.example' }) });
    expect(JSON.stringify(await f.rows())).not.toContain('ada@studio.example');
  });

  test('the file says which kind of sign-in it is: the mark for an own account, the plain tool for the others', async () => {
    const f = await world({});
    for (const [name, credential, harness] of [
      ['own', 'work', 'kiro-account'],
      ['host', 'kiro', 'kiro'],
      ['keyed', 'key', 'kiro'],
    ] as const) {
      const staged = await f.put(name, credential);
      expect(staged.status, JSON.stringify(staged.body)).toBe(200);
      expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
      expect(f.file(name)).toMatchObject({ harness, login: credential });
    }
    // An account that is not there makes no runtime.
    expect((await f.put('gone', 'nobody')).status).toBe(409);
    // With no tool named, the account says which.
    const staged = await f.proposal({
      kind: 'runtime.put',
      name: 'second',
      credential: 'home',
      profile: 'plain',
      create: true,
    });
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(f.file('second')).toMatchObject({ harness: 'kiro-account', login: 'home' });
  });

  test('moved between the three: the mark comes and goes with the choice', async () => {
    const f = await world();
    for (const [credential, harness] of [
      ['kiro', 'kiro'],
      ['home', 'kiro-account'],
      ['key', 'kiro'],
    ] as const) {
      const staged = await f.put('own', credential, false);
      expect(staged.status, JSON.stringify(staged.body)).toBe(200);
      expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
      expect(f.file('own')).toMatchObject({ harness, login: credential });
    }
  });

  test('a move to another account is held for a caller who may not loosen, as a changed login is', async () => {
    const f = await world(FILES, false);
    for (const credential of ['home', 'kiro']) {
      const staged = await f.put('own', credential, false);
      expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(409);
      expect(f.file('own')).toMatchObject({ harness: 'kiro-account', login: 'work' });
    }
  });

  test('a default nobody chose never lands on an own account', async () => {
    const f = await world({ own: FILES.own });
    expect(await f.api.default()).not.toBe('own' as never);
  });

  test('a removed runtime on an own account leaves no word about a login behind', async () => {
    const f = await world();
    const staged = await f.proposal({ kind: 'runtime.remove', name: 'own' });
    expect((await f.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    expect(JSON.stringify(f.kernel.config.file(RUNTIMES_CONFIG as never) ?? {})).not.toContain('work');
  });

  test('a copy of this setup carries each account as a name alone; the computer it goes to makes empty slots of them', async () => {
    const f = await world({ own: FILES.own, claude: { login: 'key', profile: 'plain' } });
    const bundle = (await f.host.request('GET', '/v1/runtimes/export')).json<Record<string, unknown>>();
    expect(bundle.toolLogins).toEqual([
      { id: 'work', harness: 'kiro' },
      { id: 'home', harness: 'kiro' },
    ]);
    expect(Object.keys(bundle.runtimes as object)).not.toContain('own');
    expect(JSON.stringify(bundle.notCopied)).toContain('the runtime own');
    const there = await world({ claude: { login: 'key', profile: 'plain' } });
    const made: unknown[] = [];
    Object.assign(there.logins, {
      adoptToolLogins: async (slots: unknown, from: string) => {
        made.push([slots, from]);
        return [];
      },
    });
    const staged = await there.proposal({
      kind: 'clone.import',
      mode: 'alongside',
      bundle: { ...bundle, daemon: 'studio-daemon', machine: 'studio' },
    });
    expect(staged.status, JSON.stringify(staged.body)).toBe(200);
    const view = staged.json<{ id: string; consequences: string[] }>();
    expect(view.consequences.at(-1)).toContain(
      'Accounts come as a name only: work, home. Sign in there on this computer',
    );
    expect(made).toEqual([]);
    expect((await there.apply(view.id)).status).toBe(200);
    expect(made).toEqual([[bundle.toolLogins, 'studio']]);
  });

  test('an account of a copy that cannot be made does not undo the copy, and no log line names it', async () => {
    const f = await world({ own: FILES.own, claude: { login: 'key', profile: 'plain' } });
    const bundle = (await f.host.request('GET', '/v1/runtimes/export')).json<Record<string, unknown>>();
    const there = await world({ claude: { login: 'key', profile: 'plain' } });
    Object.assign(there.logins, {
      adoptToolLogins: async () => {
        throw new Error('no slot for work');
      },
    });
    const staged = await there.proposal({
      kind: 'clone.import',
      mode: 'alongside',
      bundle: { ...bundle, daemon: 'studio-daemon', machine: 'studio' },
    });
    expect((await there.apply(staged.json<{ id: string }>().id)).status).toBe(200);
    const said = there.host.logs.filter(line => line.level === 'warn' && line.message.includes('a copy names'));
    expect(said).toEqual([expect.not.objectContaining({ fields: expect.anything() })]);
    expect(JSON.stringify(there.host.logs)).not.toContain('no slot for work');
  });
});

test('the mark alone is a change of account: the same name behind another kind of sign-in waits for the owner', () => {
  const own = { harness: 'kiro-account', login: 'work', profile: 'plain' } as never;
  const key = { harness: 'kiro', login: 'work', profile: 'plain' } as never;
  expect(runtimeFileLoosens(own, key)).toEqual([expect.stringContaining('another sign-in called "work"')]);
  expect(runtimeFileLoosens(key, own)).toHaveLength(1);
  expect(runtimeFileLoosens(own, own)).toEqual([]);
});

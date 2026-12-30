/**
 * The setup service with every port faked: the first-run scan, Import again, the tool install, the
 * Clone export and import, and the first run a booting daemon gives a host.
 *
 * The import plan, the clone plan and the materialised fleet are the library's real ones; only
 * the host scan, the files, the provisioner and the secret store are stand-ins, so what
 * an apply is handed is what a real apply would be.
 */
import { afterEach, describe, it } from 'bun:test';
import { claudeRuntimesKit } from '../../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../../codex/daemon/lib/runtimes-kit/index.ts';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import should from 'should';
import type { CallerGovernance, GrantRefusal } from '@ferretry/core-gate/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { LoginChangeError } from '@ferretry/plugin-logins/contract';
import { fakeLoginChanges } from '@ferretry/plugin-logins/contract/testing';
import {
  type AccountChange,
  CLONE_BUNDLE_KEYS_LIMIT,
  CloneableSecretNameSchema,
  CloneBundleSchema,
  ORIGIN_KEY_PATTERN,
  SetupScanSchema,
  ToolInstallResultSchema,
} from '../../../contract/index.ts';
import { type AccountModel, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { RuntimeIdsMovedAsideError } from '../../../daemon/lib/account/ids.ts';
import { buildCloneBundle } from '../../../daemon/lib/account/clone.ts';
import { CLONE_BASE_FILE, parseCloneBase, serializeCloneBase } from '../../../daemon/lib/account/clone-base.ts';
import { EXPORT_KEYS_FILE, originKeyOfId, parseExportKeys } from '../../../daemon/lib/account/export-keys.ts';
import type { HostHarnessScan } from '../../../daemon/lib/account/import.ts';
import {
  FleetApplyAfterConfigError,
  FleetApplyFailureError,
  type FleetDocumentWrite,
  type FleetLayout,
  type FleetModelApplyPlan,
} from '../../../daemon/lib/provisioning.ts';
import { mcpOAuthSecretNames, sha256Hex } from '../../../daemon/lib/foreign.ts';
import {
  type AccountDocumentReading,
  type ExecutorCaller,
  FleetCatalogRefusal,
} from '../../../daemon/lib/service/catalog-service.ts';
import { assertRequestLiveBetweenWrites } from '../../../daemon/lib/service/apply-bracket.ts';
import { failedApplySentence } from '../../../daemon/lib/service/failed-apply.ts';
import { nothingToAdd, writeConfigOnly } from '../../../daemon/lib/service/setup-config-files.ts';
import { ConfigWriteConflict, ConfigWriteInvalid } from '../../../daemon/lib/service/ports.ts';
import {
  type CloneConfigFiles,
  createFleetSetupSubsystem,
  FleetSetupRefusal,
  type FleetSetupService,
  type FleetSetupServiceDeps,
  type FolderReading,
} from '../../../daemon/lib/service/setup-service.ts';
import {
  type ToolInstallOutcome,
  type ToolInstallPreview,
  ToolInstallRefusal,
} from '../../../daemon/lib/service/tool-install.ts';
import { builtInModelCatalogs, builtInPresets } from '../lib/fixtures/built-ins.ts';
import { configText, DEFAULT_WARDEN_CONFIG } from '../lib/fixtures/config-text.ts';
import { configReading, configTextOf, modelOfWrites } from '../support/config-reading.ts';

/** `setup/import.json`'s name in the fleet directory (private to the service). */
const IMPORT_RECORD_FILE = 'setup/import.json';
const IMPORT_KITS = new Map([
  ['claude', claudeRuntimesKit],
  ['codex', codexRuntimesKit],
] as const);
/** The most document text one Clone bundle carries (private to the service). */
const CLONE_BUNDLE_MAX_BYTES = 384 * 1024;

const LAYOUT: FleetLayout = {
  stateHome: '/state',
  userHome: '/person',
  fleetDirectory: '/state/fleet',
  binDirectory: '/state/fleet/bin',
  homesDirectory: '/state/fleet/homes',
  assetsDirectory: '/state/fleet/assets',
  manifestPath: '/state/fleet/manifest.json',
  defaultHomeDirectories: ['/person/.claude', '/person/.codex'],
};

const RECORD_PATH = `/state/fleet/${IMPORT_RECORD_FILE}`;
const KEYS_PATH = `/state/fleet/${EXPORT_KEYS_FILE}`;
const BASE_PATH = `/state/fleet/${CLONE_BASE_FILE}`;
const SECRET_VALUE = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

/** A host with Claude Code signed in, instructions, settings holding one secret, and one skill. */
const claudeScan = (overrides: Partial<HostHarnessScan> = {}): HostHarnessScan => ({
  harness: 'claude',
  command: '/usr/bin/claude',
  login: { state: 'signed-in', email: 'you@example.com' },
  instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kind.\n', bytes: 9 },
  settings: {
    kind: 'text',
    source: '/person/.claude/settings.json',
    text: JSON.stringify({ theme: 'dark', env: { ANTHROPIC_API_KEY: SECRET_VALUE } }),
    bytes: 80,
  },
  mcp: { kind: 'absent', source: '/person/.claude.json' },
  skills: [{ item: 'review', source: '/person/.claude/skills/review', digest: 'skill-digest' }],
  missingCommands: [],
  problems: [],
  ...overrides,
});

/** Codex is not installed on this host. */
const codexScan = (overrides: Partial<HostHarnessScan> = {}): HostHarnessScan => ({
  harness: 'codex',
  login: { state: 'not-signed-in' },
  instructions: { kind: 'absent', source: '/person/.codex/AGENTS.md' },
  settings: { kind: 'absent', source: '/person/.codex/config.toml' },
  hooks: { kind: 'absent', source: '/person/.codex/hooks.json' },
  skills: [],
  missingCommands: [],
  problems: [],
  ...overrides,
});

const EMPTY_READING = (): AccountDocumentReading => configReading(parseAccountModel({ version: 1 }), 'absent', 'none');

/** A machine that is already set up, for the export and the clone. */
const SET_UP_MODEL = (): AccountModel =>
  parseAccountModel({
    version: 1,
    credentials: { 'claude-you': { harness: 'claude', store: 'host', label: 'work' } },
    components: {
      instructions: {
        main: { file: 'components/instructions/main.md' },
        far: { file: '/person/elsewhere.md' },
        lost: { file: 'components/instructions/lost.md' },
      },
      skills: { mine: { items: ['review'] } },
      modelSets: { claude: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
    },
    profiles: { default: { layers: ['instructions/main', 'skills/mine', 'modelSets/claude'] } },
    runtimes: { 'claude-default': { credential: 'claude-you', profile: 'default' } },
  });

const credentialRow = (id: string, email?: string): LoginView =>
  ({
    id,
    harness: 'claude-code',
    store: 'host',
    ...(email === undefined ? {} : { email }),
  }) as unknown as LoginView;

const RUN_RESULT = {
  accountCount: 1,
  operationCount: 3,
  manifestPath: LAYOUT.manifestPath,
  prunedWrappers: [],
  sharedHistory: [],
};

interface World {
  readonly service: FleetSetupService;
  readonly applied: { plan: FleetModelApplyPlan; documents: readonly FleetDocumentWrite[] }[];
  /** The batches the config writer was handed directly (a change that submits no fleet plan). */
  readonly configWrites: (readonly FleetDocumentWrite[])[];
  readonly secrets: Map<string, string>;
  /** The names this import itself filed (the Vault's mint ledger says so), and whether it may be asked about one. */
  readonly filed: Set<string>;
  readonly state: {
    reading: AccountDocumentReading;
    scans: readonly HostHarnessScan[];
    assets: Record<string, string>;
    folders: Record<string, FolderReading>;
    skillItems: () => Promise<readonly string[]>;
    secretNames: () => Promise<readonly string[]>;
    /** When each secret last changed, by name; one fixed instant for a name not listed. */
    secretUpdatedAt: Record<string, string>;
    /** When each secret was made, by name; its `updatedAt` for a name not listed (never edited). */
    secretCreatedAt: Record<string, string>;
    putSecret: (name: string, value: string) => Promise<void>;
    /** The Vault's "this value, filed by this import" answer: true for a name this import filed, still holding the value. */
    filedSame: (name: string, value: string) => Promise<boolean>;
    apply: () => Promise<unknown>;
    emails: () => Promise<LoginView[]>;
    plans: readonly ToolInstallPreview[];
    install: () => Promise<readonly ToolInstallOutcome[]>;
    /** How many times the tool lookups were asked to look again past their cache. */
    refreshes: number;
    documentError: unknown;
    scanError: unknown;
    locate: Partial<Record<'claude' | 'codex', string>>;
    daemon: string | undefined;
    /** `setup/export-keys.json` as the machine holds it. */
    keysText: string | undefined;
    keysReadError: unknown;
    keysWriteError: unknown;
    keysWrites: number;
    baseWrites: string[];
    /** Called with the documents each apply is handed, so a test can make the fake apply write them. */
    commit?: (documents: readonly FleetDocumentWrite[]) => void;
  };
}

function world(
  options: { overrides?: Partial<FleetSetupServiceDeps>; catalog?: Partial<FleetSetupServiceDeps['catalog']> } = {},
): World {
  const applied: World['applied'] = [];
  const configWrites: World['configWrites'] = [];
  const secrets = new Map<string, string>();
  const filed = new Set<string>();
  let minted = 0;
  const state: World['state'] = {
    reading: EMPTY_READING(),
    scans: [claudeScan(), codexScan()],
    assets: {},
    folders: {
      '/person/.claude/skills/review': {
        files: [{ path: 'SKILL.md', content: '---\nname: review\n---\n' }],
        skipped: [],
      },
    },
    skillItems: async () => [],
    secretNames: async () => [...secrets.keys()],
    secretUpdatedAt: {},
    secretCreatedAt: {},
    putSecret: async (name, value) => {
      secrets.set(name, value);
      filed.add(name);
    },
    filedSame: async (name, value) => filed.has(name) && secrets.get(name) === value,
    apply: async () => RUN_RESULT,
    emails: async () => [credentialRow('claude-you', 'you@example.com')],
    plans: [
      { harness: 'claude', installed: true, path: '/usr/bin/claude' },
      {
        harness: 'codex',
        installed: false,
        plan: {
          harness: 'codex',
          kind: 'runnable',
          manager: 'npm',
          executable: '/usr/bin/npm',
          args: ['install', '-g', '@openai/codex'],
          command: 'npm install -g @openai/codex',
        },
      },
    ],
    install: async () => [],
    refreshes: 0,
    documentError: undefined,
    scanError: undefined,
    locate: { claude: '/usr/bin/claude' },
    daemon: 'daemon-source',
    keysText: undefined,
    keysReadError: undefined,
    keysWriteError: undefined,
    keysWrites: 0,
    baseWrites: [],
  };
  let drawn = 0;
  let baseTurn: Promise<unknown> = Promise.resolve();
  const deps: FleetSetupServiceDeps = {
    catalog: {
      kits: () => IMPORT_KITS,
      document: async () => {
        if (state.documentError !== undefined) throw state.documentError;
        return state.reading;
      },
      readAsset: async path => state.assets[path],
      documentRevision: async path => (state.assets[path] === undefined ? 'absent' : `digest:${path}`),
      ids: async () => undefined,
      locate: harness => state.locate[harness],
      machineName: () => 'studio',
      credentials: {
        list: async () => ({ logins: await state.emails() }) as never,
      },
      loginChanges: fakeLoginChanges(),
      provisioner: {
        preview: async () => {
          throw new Error('not used');
        },
        apply: async (plan, documents = []) => {
          applied.push({ plan: plan as FleetModelApplyPlan, documents });
          state.commit?.(documents);
          return (await state.apply()) as never;
        },
      },
      configWriter: {
        write: async documents => {
          configWrites.push([...documents]);
        },
      },
      layout: LAYOUT,
      mint: () => `00000000-0000-4000-8000-00000000000${++minted}`,
      now: () => Date.parse('2026-10-13T08:00:00.000Z'),
      claudeStatusline: () => "'fy' statusline",
      fyCommand: 'fy',
      acceptsAutoPermissionMode: true,
      ...options.catalog,
    },
    scan: async () => {
      if (state.scanError !== undefined) throw state.scanError;
      return state.scans;
    },
    tools: {
      plans: harnesses => state.plans.filter(plan => harnesses.includes(plan.harness)),
      refresh: async () => {
        state.refreshes += 1;
      },
      install: async () => await state.install(),
      exclusive: async work => await work(),
    },
    secrets: {
      names: async () => await state.secretNames(),
      held: async () =>
        (await state.secretNames()).map(name => {
          const updatedAt = state.secretUpdatedAt[name] ?? '2026-11-01T00:00:00.000Z';
          return { name, createdAt: state.secretCreatedAt[name] ?? updatedAt, updatedAt };
        }),
      put: async (name, value) => await state.putSecret(name, value),
      filedSame: async (name, value) => await state.filedSame(name, value),
    },
    readFolder: async path => state.folders[path] ?? { files: [], skipped: [] },
    skillItems: async () => await state.skillItems(),
    digest: text => `sha:${Bun.hash(text).toString(16)}`,
    daemonId: () => state.daemon,
    randomBytes: length => {
      drawn += 1;
      return Uint8Array.from({ length }, (_, index) => (drawn * 37 + index * 11) % 256);
    },
    exportKeys: {
      read: async path => {
        if (state.keysReadError !== undefined) throw state.keysReadError;
        return path === KEYS_PATH ? state.keysText : undefined;
      },
      write: async (path, text) => {
        if (state.keysWriteError !== undefined) throw state.keysWriteError;
        should(path).equal(KEYS_PATH);
        state.keysText = text;
        state.keysWrites += 1;
      },
    },
    cloneBase: {
      read: async path => state.assets[path],
      // One update at a time, each handed the record as it is when its turn comes (a microtask later, so two
      // started together do interleave if the service lets them).
      update: async (path, change) => {
        const run = baseTurn.then(async () => {
          await Promise.resolve();
          should([BASE_PATH, RECORD_PATH]).containEql(path);
          const next = change(state.assets[path]);
          if (next === undefined) return false;
          state.baseWrites.push(next);
          state.assets[path] = next;
          return true;
        });
        baseTurn = run.then(
          () => undefined,
          () => undefined,
        );
        return await run;
      },
    },
    ...(options.overrides?.configFiles === undefined ? {} : { configText }),
    ...options.overrides,
  };
  return {
    service: createFleetSetupSubsystem(deps),
    applied,
    configWrites,
    secrets,
    filed,
    state,
  };
}

const governance = { governed: true } as CallerGovernance;

/** Somebody at this machine (ungoverned), who has every right the import asks for. */
const MACHINE: ExecutorCaller = {
  governance: { governed: false, decide: () => ({ allowed: true, refusal: 'granted' }) } as CallerGovernance,
  agent: false,
  claim: () => false,
};

/** A paired device the owner has granted `fleet` to and (per `secrets`) maybe not the Vault. */
const remoteWith = (secrets: GrantRefusal): ExecutorCaller => ({
  governance: {
    governed: true,
    decide: demand => {
      const refusal = demand.capability === 'secrets' ? secrets : 'granted';
      return { allowed: refusal === 'granted', refusal };
    },
  } as CallerGovernance,
  agent: false,
  claim: () => false,
});

async function thrown(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error,
  );
}

async function setupRefusal(work: Promise<unknown>, code: string): Promise<FleetSetupRefusal> {
  const error = await thrown(work);
  should(error).be.instanceOf(FleetSetupRefusal);
  should((error as FleetSetupRefusal).code).equal(code);
  return error as FleetSetupRefusal;
}

async function catalogRefusal(work: Promise<unknown>, code: string): Promise<FleetCatalogRefusal> {
  const error = await thrown(work);
  should(error).be.instanceOf(FleetCatalogRefusal);
  should((error as FleetCatalogRefusal).code).equal(code);
  return error as FleetCatalogRefusal;
}

const IMPORT = (extra: Partial<Extract<AccountChange, { kind: 'setup.import' }>> = {}) =>
  ({ kind: 'setup.import', ...extra }) as Extract<AccountChange, { kind: 'setup.import' }>;

/** Describe then execute one change object, as the catalogue's change flow does. */
async function importOnce(
  service: FleetSetupService,
  change = IMPORT(),
): Promise<{ description: string; summary: string }> {
  const description = await service.executors.setup.describe(change, MACHINE);
  const summary = await service.executors.setup.execute(change, MACHINE);
  return { description, summary };
}

// ── Scan ─────────────────────────────────────────────────────────────────────────────────────────

describe('scan', () => {
  it('should say what the first run would find, naming secret keys but never their values', async () => {
    // Arrange
    const { service } = world();

    // Act
    const scan = SetupScanSchema.parse(await service.scan());

    // Assert
    should(scan.machine).equal('studio');
    should(scan.format).equal('none');
    should(scan.tools).deepEqual([
      { harness: 'claude-code', label: 'Claude Code', installed: true },
      {
        harness: 'codex',
        label: 'Codex',
        installed: false,
        install: { kind: 'runnable', command: 'npm install -g @openai/codex' },
      },
    ]);
    const claude = scan.harnesses.find(harness => harness.harness === 'claude-code');
    should(claude?.account).deepEqual({ state: 'signed-in', email: 'you@example.com' });
    should(claude?.instructions?.name).equal('CLAUDE.md');
    should(claude?.settings?.source).equal('/person/.claude/settings.json');
    should(claude?.skills).deepEqual(['review']);
    should(claude?.secretKeys).deepEqual(['env.ANTHROPIC_API_KEY']);
    should(JSON.stringify(scan)).not.containEql(SECRET_VALUE);
    should(scan.runtimes).deepEqual([{ harness: 'claude-code', name: 'claude-default', profile: 'claude-default' }]);
    should(scan.updates).deepEqual([]);
    should(scan.duplicates).deepEqual([]);
    should(scan.importing).deepEqual({ available: true });
  });

  it("should carry a pinned plan to the wire as pinned, so a surface says it is Ferretry's own copy", async () => {
    const { service, state } = world();
    state.plans = [
      {
        harness: 'codex',
        installed: false,
        plan: { harness: 'codex', kind: 'runnable', pinned: true, command: 'download Codex 1.2.3 (about 400 MB)' },
      },
    ];

    const scan = SetupScanSchema.parse(await service.scan());

    should(scan.tools).deepEqual([
      {
        harness: 'codex',
        label: 'Codex',
        installed: false,
        install: { kind: 'runnable', command: 'download Codex 1.2.3 (about 400 MB)', pinned: true },
      },
    ]);
  });

  it('should say whether the two tools hold the same instructions when both have some', async () => {
    // Arrange
    const same = world();
    same.state.scans = [
      claudeScan(),
      codexScan({
        command: '/usr/bin/codex',
        instructions: { kind: 'text', source: '/person/.codex/AGENTS.md', text: 'Be kind.\n', bytes: 9 },
      }),
    ];
    const different = world();
    different.state.scans = [
      claudeScan(),
      codexScan({
        command: '/usr/bin/codex',
        instructions: { kind: 'text', source: '/person/.codex/AGENTS.md', text: 'Be brief.\n', bytes: 10 },
      }),
    ];
    const lonely = world();

    // Act
    const identical = await same.service.scan();
    const differing = await different.service.scan();
    const single = await lonely.service.scan();

    // Assert
    should(identical.instructionsIdentical).equal(true);
    should(differing.instructionsIdentical).equal(false);
    should(single).not.have.property('instructionsIdentical');
  });

  it('should look the tools up again past the cache only when the scan is asked to be fresh', async () => {
    const { service, state } = world();

    await service.scan();
    await service.scan({ fresh: false });
    should(state.refreshes).equal(0);

    await service.scan({ fresh: true });
    should(state.refreshes).equal(1);
  });

  it('should show a tool with no package manager with the command to run by hand', async () => {
    const { service, state } = world();
    state.plans = [
      {
        harness: 'codex',
        installed: false,
        plan: {
          harness: 'codex',
          kind: 'no-package-manager',
          reason: 'no npm here',
          manualCommand: 'npm i -g @openai/codex',
        },
      },
    ];
    should((await service.scan()).tools).deepEqual([
      {
        harness: 'codex',
        label: 'Codex',
        installed: false,
        install: { kind: 'no-package-manager', reason: 'no npm here', manualCommand: 'npm i -g @openai/codex' },
      },
    ]);
  });

  it('should refuse a configuration in the old account format with the sentence that says how to set up again', async () => {
    const { service, state } = world();
    state.documentError = new Error('config.yaml is in the old account format');
    const refusal = await setupRefusal(service.scan(), 'fleet_setup_unreadable');
    should(refusal.message).containEql('config.yaml is in the old account format');
  });

  it('should offer Import again the components whose source changed, and name an existing twin runtime', async () => {
    // Arrange: one import, then the host's CLAUDE.md changes.
    const { service, state, applied } = world();
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');
    state.scans = [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kinder.\n', bytes: 11 },
      }),
      codexScan(),
    ];

    // Act
    const scan = await service.scan();

    // Assert
    should(scan.updates.map(update => update.reference)).deepEqual(['instructions/claude-instructions']);
    should(scan.runtimes).deepEqual([]);
  });

  it('should refuse when the configuration or the host setup cannot be read', async () => {
    const { service, state } = world();
    state.documentError = new Error('bad yaml');
    await setupRefusal(service.scan(), 'fleet_setup_unreadable');
    state.documentError = undefined;
    state.scanError = new Error('permission denied');
    const refusal = await setupRefusal(service.scan(), 'fleet_setup_unreadable');
    should(refusal.message).containEql('permission denied');
  });
});

// ── Tools ────────────────────────────────────────────────────────────────────────────────────────

describe('installTools', () => {
  it('should answer each outcome without the path a tool landed in', async () => {
    const { service, state } = world();
    state.install = async () => [
      { harness: 'claude', outcome: 'already-installed', path: '/usr/bin/claude' },
      {
        harness: 'codex',
        outcome: 'installed',
        command: 'npm install -g @openai/codex',
        path: '/usr/bin/codex',
        output: ['added 1 package'],
      },
      {
        harness: 'codex',
        outcome: 'failed',
        cause: 'needs-admin',
        reason: 'npm needs admin rights',
        manualCommand: 'sudo npm install -g @openai/codex',
        output: ['npm ERR! code EACCES'],
      },
    ];
    const result = ToolInstallResultSchema.parse(
      await service.installTools({ harnesses: ['claude-code', 'codex'] }, governance),
    );
    should(result.outcomes).deepEqual([
      { harness: 'claude-code', outcome: 'already-installed' },
      { harness: 'codex', outcome: 'installed', command: 'npm install -g @openai/codex', output: ['added 1 package'] },
      {
        harness: 'codex',
        outcome: 'failed',
        cause: 'needs-admin',
        reason: 'npm needs admin rights',
        manualCommand: 'sudo npm install -g @openai/codex',
        output: ['npm ERR! code EACCES'],
      },
    ]);
  });

  it("should carry the installer's refusals in this surface's codes, and rethrow anything else", async () => {
    const { service, state } = world();
    const cases = [
      ['tool_install_unauthorized', 'fleet_setup_unauthorized'],
      ['tool_install_in_progress', 'fleet_setup_busy'],
      ['tool_install_invalid', 'fleet_setup_refused'],
    ] as const;
    for (const [from, to] of cases) {
      state.install = async () => {
        throw new ToolInstallRefusal(from, `refused: ${from}`);
      };
      const refusal = await setupRefusal(service.installTools({ harnesses: ['codex'] }, governance), to);
      should(refusal.message).equal(`refused: ${from}`);
    }
    state.install = async () => {
      throw new Error('boom');
    };
    should(((await thrown(service.installTools({ harnesses: ['codex'] }, undefined))) as Error).message).equal('boom');
  });
});

// ── Export ───────────────────────────────────────────────────────────────────────────────────────

describe('exportBundle', () => {
  it('should refuse a machine that is not set up: there is nothing to copy', async () => {
    const { service } = world();
    const refusal = await setupRefusal(service.exportBundle(), 'fleet_setup_refused');
    should(refusal.message).equal("studio isn't set up yet, so there is nothing to copy from it.");
  });

  it('should carry the documents, folders and login descriptors, and say what it could not carry', async () => {
    // Arrange
    const { service, state } = world();
    state.reading = configReading(SET_UP_MODEL(), 'r');
    state.assets['/state/fleet/assets/components/instructions/main.md'] = 'Main.\n';
    state.folders['/state/fleet/assets/skills/review'] = {
      files: [{ path: 'SKILL.md', content: 'skill\n' }],
      skipped: [{ path: 'logo.png', reason: 'it is not text' }],
    };

    // Act
    const bundle = CloneBundleSchema.parse(await service.exportBundle());

    // Assert
    should(bundle.machine).equal('studio');
    should(bundle.exportedAt).equal('2026-10-13T08:00:00.000Z');
    should(bundle.credentials).deepEqual([
      { id: 'claude-you', harness: 'claude-code', label: 'work', email: 'you@example.com' },
    ]);
    should(bundle.files).deepEqual([
      { path: 'components/instructions/main.md', content: 'Main.\n' },
      { path: 'skills/review/SKILL.md', content: 'skill\n' },
    ]);
    should(bundle.notCopied).deepEqual([
      { path: '/person/elsewhere.md', reason: "it is outside Ferretry's own files" },
      { path: 'components/instructions/lost.md', reason: 'it could not be read' },
      { path: 'skills/review/logo.png', reason: 'it is not text' },
    ]);
  });

  it('should refuse to export in the one sentence while an interrupted apply left ids.json moved aside, and let any other failure through', async () => {
    const aside = world({
      catalog: {
        ids: async () => {
          throw new RuntimeIdsMovedAsideError('ids.json is missing (mv .fy-fleet-backup-x ids.json)');
        },
      },
    });
    aside.state.reading = configReading(SET_UP_MODEL(), 'r');
    const refusal = await setupRefusal(aside.service.exportBundle(), 'fleet_setup_refused');
    should(refusal.message).equal('ids.json is missing (mv .fy-fleet-backup-x ids.json)');

    const broken = world({
      catalog: {
        ids: async () => {
          throw new Error('the disk fell over');
        },
      },
    });
    broken.state.reading = configReading(SET_UP_MODEL(), 'r');
    should(((await thrown(broken.service.exportBundle())) as Error).message).equal('the disk fell over');
  });

  it('BG-029 should refuse to export while a part of the machine stands in for a file that could not be read', async () => {
    const { service, state } = world();
    state.reading = { ...configReading(SET_UP_MODEL(), 'r'), unreadable: ['the MCP server "docs" (not read)'] };
    const refusal = await setupRefusal(service.exportBundle(), 'fleet_setup_refused');
    should(refusal.message).containEql("studio can't be copied yet");
    should(refusal.message).containEql('the MCP server "docs" (not read)');
    should(refusal.message).endWith('Fix that first, then copy again.');
  });

  it('BG-029 should refuse to export while a login a runtime uses keeps its variables as a stand-in, and name the login', async () => {
    const { service, state } = world();
    state.reading = {
      ...configReading(SET_UP_MODEL(), 'r'),
      stoodInLogins: [{ id: 'claude-you', because: 'not read' }],
    };
    const refusal = await setupRefusal(service.exportBundle(), 'fleet_setup_refused');
    should(refusal.message).containEql('the login "claude-you" keeps its variables as not read');
    should(refusal.message).endWith('Fix the login in Logins first, then copy again.');
  });

  it('BG-029 should still export while a login no runtime uses stands in', async () => {
    const { service, state } = world();
    state.reading = {
      ...configReading(SET_UP_MODEL(), 'r'),
      stoodInLogins: [{ id: 'nobody-uses-this', because: 'not read' }],
    };
    should((await service.exportBundle()).machine).equal('studio');
  });

  it('should leave out documents past the size a bundle may carry, and the emails when the list fails', async () => {
    const { service, state } = world();
    state.reading = configReading(SET_UP_MODEL(), 'r');
    state.assets['/state/fleet/assets/components/instructions/main.md'] = 'x'.repeat(CLONE_BUNDLE_MAX_BYTES + 1);
    state.emails = async () => {
      throw new Error('down');
    };
    const bundle = await service.exportBundle();
    should(bundle.files).deepEqual([]);
    should(bundle.notCopied).containEql({
      path: 'components/instructions/main.md',
      reason: 'the setup is too large to copy in one go',
    });
    should(bundle.credentials).deepEqual([{ id: 'claude-you', harness: 'claude-code', label: 'work' }]);
  });
});

/** SET_UP_MODEL with its `main` instructions renamed, its document moved with it and its profile following. */
const renamedMain = (to: string): AccountModel => {
  const base = SET_UP_MODEL();
  const { main: _main, ...others } = base.components.instructions;
  return parseAccountModel({
    ...base,
    components: {
      ...base.components,
      instructions: { ...others, [to]: { file: `components/instructions/${to}.md` } },
    },
    profiles: { default: { layers: [`instructions/${to}`, 'skills/mine', 'modelSets/claude'] } },
  });
};

const MAIN_DOCUMENT = '/state/fleet/assets/components/instructions/main.md';

describe('exportBundle origin keys', () => {
  const exported = async (w: World): Promise<Awaited<ReturnType<FleetSetupService['exportBundle']>>> => {
    const bundle = CloneBundleSchema.parse(await w.service.exportBundle());
    return bundle;
  };

  it('should answer the daemon id and a key for every exported item, and remember them', async () => {
    // Arrange
    const w = world({
      catalog: {
        ids: async () => ({
          version: 1,
          runtimes: { 'claude-default': { id: '12345678-1234-4234-8234-123456789abc', formerNames: [] } },
        }),
      },
    });
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.assets[MAIN_DOCUMENT] = 'Main.\n';

    // Act
    const bundle = await exported(w);

    // Assert
    should(bundle.daemon).equal('daemon-source');
    should(Object.keys(bundle.keys).toSorted()).deepEqual([
      'instructions/far',
      'instructions/ferretry-work-alone',
      'instructions/lost',
      'instructions/main',
      'login/claude-you',
      'modelSets/claude',
      'modelSets/ferretry-claude',
      'modelSets/ferretry-codex',
      'profile/default',
      'profile/ferretry-claude',
      'profile/ferretry-codex',
      'runtime/claude-default',
      'settings/ferretry-claude-comfort',
      'skills/mine',
    ]);
    should(new Set(Object.values(bundle.keys)).size).equal(14);
    should(bundle.keys['runtime/claude-default']).equal(originKeyOfId('12345678-1234-4234-8234-123456789abc'));
    const stored = parseExportKeys(w.state.keysText);
    should(Object.keys(stored.items).toSorted()).deepEqual(
      Object.keys(bundle.keys)
        .filter(reference => !reference.startsWith('runtime/'))
        .toSorted(),
    );
    should(stored.items['instructions/main']?.key).equal(bundle.keys['instructions/main']);
  });

  it('should give the same keys on the next export', async () => {
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.assets[MAIN_DOCUMENT] = 'Main.\n';
    const first = await exported(w);
    const second = await exported(w);
    const { 'runtime/claude-default': _runtime, ...firstKeys } = first.keys;
    const { 'runtime/claude-default': _again, ...secondKeys } = second.keys;
    should(secondKeys).deepEqual(firstKeys);
    should(w.state.keysWrites).equal(2);
  });

  it('should keep a key through a pure rename and give an edited rename a new one', async () => {
    // Arrange
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.assets[MAIN_DOCUMENT] = 'Main.\n';
    const before = await exported(w);

    // Act: renamed, document unchanged
    w.state.reading = configReading(renamedMain('primary'), 'r');
    w.state.assets['/state/fleet/assets/components/instructions/primary.md'] = 'Main.\n';
    const renamed = await exported(w);

    // Assert
    should(renamed.keys['instructions/primary']).equal(before.keys['instructions/main']);
    should(renamed.keys['profile/default']).equal(before.keys['profile/default']);
    should(Object.keys(parseExportKeys(w.state.keysText).items)).not.containEql('instructions/main');

    // Act: renamed again AND edited
    w.state.reading = configReading(renamedMain('final'), 'r');
    w.state.assets['/state/fleet/assets/components/instructions/final.md'] = 'Main, edited.\n';
    const edited = await exported(w);

    // Assert
    should(edited.keys['instructions/final']).not.equal(before.keys['instructions/main']);
    should(edited.keys['profile/default']).equal(before.keys['profile/default']);
  });

  it('should mint again when export-keys.json cannot be read, and write a file that can', async () => {
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.assets[MAIN_DOCUMENT] = 'Main.\n';
    for (const broken of [
      'not json',
      '{"version":2,"items":{}}',
      '{"version":1,"items":{"instructions/main":{"key":"short","digest":"x"}}}',
    ]) {
      w.state.keysText = broken;
      const bundle = await exported(w);
      should(bundle.keys['instructions/main']).match(ORIGIN_KEY_PATTERN);
      should(parseExportKeys(w.state.keysText).items['instructions/main']?.key).equal(bundle.keys['instructions/main']);
    }
  });

  it('should still answer with the keys it minted when the file cannot be written', async () => {
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.keysWriteError = new Error('read-only file system');
    const bundle = await exported(w);
    should(bundle.keys['instructions/main']).match(ORIGIN_KEY_PATTERN);
    should(w.state.keysText).be.undefined();
  });

  it('should answer with minted keys but leave export-keys.json alone when it cannot be read', async () => {
    // Arrange: a file that holds keys every target may already carry, and a read that fails (not "absent")
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.assets[MAIN_DOCUMENT] = 'Main.\n';
    const first = await exported(w);
    const kept = w.state.keysText;
    const writes = w.state.keysWrites;
    w.state.keysReadError = new Error('input/output error');

    // Act
    const bundle = await exported(w);

    // Assert
    should(bundle.keys['instructions/main']).match(ORIGIN_KEY_PATTERN);
    should(bundle.keys['instructions/main']).not.equal(first.keys['instructions/main']);
    should(w.state.keysText).equal(kept);
    should(w.state.keysWrites).equal(writes);
    w.state.keysReadError = undefined;
    should((await exported(w)).keys['instructions/main']).equal(first.keys['instructions/main']);
  });

  it('should refuse in words, and write nothing, when the setup holds more items than a bundle has keys for', async () => {
    // Arrange
    const w = world();
    const base = SET_UP_MODEL();
    const servers = Object.fromEntries(
      Array.from({ length: CLONE_BUNDLE_KEYS_LIMIT + 1 }, (_, index) => [
        `server-${String(index)}`,
        { command: 'mcp' },
      ]),
    );
    w.state.reading = configReading(
      parseAccountModel({ ...base, components: { ...base.components, mcp: servers } }),
      'r',
    );

    // Act
    const refusal = await setupRefusal(w.service.exportBundle(), 'fleet_setup_refused');

    // Assert
    should(refusal.message).containEql(String(CLONE_BUNDLE_KEYS_LIMIT));
    should(w.state.keysWrites).equal(0);
  });

  it('should refuse an export while the daemon has no id to report', async () => {
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    w.state.daemon = undefined;
    await setupRefusal(w.service.exportBundle(), 'fleet_setup_refused');
  });

  it('should carry no secret value and no token field in the bundle, the keys or the file (§14.4)', async () => {
    // Arrange: a login that names a secret, and a secret the store holds.
    const w = world();
    const base = SET_UP_MODEL();
    w.state.reading = configReading(
      parseAccountModel({
        ...base,
        components: {
          ...base.components,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
          mcp: { github: { command: 'github-mcp', env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}' } } },
        },
      }),
      'r',
    );
    w.secrets.set('GITHUB_TOKEN', SECRET_VALUE);

    // Act
    const bundle = await exported(w);
    const wire = JSON.stringify(bundle);

    // Assert
    should(wire).not.containEql(SECRET_VALUE);
    should(w.state.keysText ?? '').not.containEql(SECRET_VALUE);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
    should(wire).containEql('${secret:GITHUB_TOKEN}');
    should(Object.keys(bundle).toSorted()).deepEqual([
      'components',
      'credentials',
      'daemon',
      'exportedAt',
      'files',
      'format',
      'keys',
      'machine',
      'notCopied',
      'profiles',
      'runtimes',
      'version',
    ]);
    for (const credential of bundle.credentials) should(Object.keys(credential)).not.containEql('token');
  });
});

describe('the setup.import executor', () => {
  it('F-0199 should describe the import, then write config, components, skills, the record and the secret', async () => {
    // Arrange
    const { service, applied, secrets } = world();

    // Act
    const { description, summary } = await importOnce(service);

    // Assert
    should(description).containEql('Login claude-you: shared with claude in your terminal');
    should(description).containEql('Runtimes: claude-default.');
    should(description).not.containEql(SECRET_VALUE);
    // The answer names the key it filed (the name, never the value).
    should(summary).equal('1 runtime created on studio: Claude. Filed in the secret store: ANTHROPIC_API_KEY.');
    const paths = (applied[0]?.documents ?? []).map(document => document.path);
    should(paths).containEql('/state/config/model.yaml');
    should(paths).containEql('/state/fleet/assets/skills/review/SKILL.md');
    should(paths).containEql(RECORD_PATH);
    // Instructions are Runtimes' own kind: the text rides in the model, never as a document beside it.
    should(paths.some(path => path.startsWith('/state/fleet/assets/components/instructions/'))).be.false();
    should(configTextOf(applied[0]?.documents ?? [])).containEql('Be kind.');
    should(secrets.get('ANTHROPIC_API_KEY')).equal(SECRET_VALUE);
    for (const document of applied[0]?.documents ?? []) should(document.content).not.containEql(SECRET_VALUE);
    should(configTextOf(applied[0]?.documents ?? [])).not.containEql('"agent"');
  });

  it('should name every file an import left out, with its reason, in the preview and in the receipt', async () => {
    // Arrange
    const { service, state } = world();
    state.folders['/person/.claude/skills/review'] = {
      files: [{ path: 'SKILL.md', content: '---\nname: review\n---\n' }],
      skipped: [
        { path: 'big.bin', reason: 'it is too large' },
        { path: 'assets/more.md', reason: 'the folder is larger than an import takes' },
      ],
    };

    // Act
    const { description, summary } = await importOnce(service);

    // Assert
    const sentence =
      'Not imported: skills/review/big.bin (it is too large), skills/review/assets/more.md (the folder is larger than an import takes).';
    should(description).containEql(sentence);
    should(summary).containEql(sentence);
  });

  it('should name at most twenty left-out files and count the rest', async () => {
    // Arrange
    const { service, state } = world();
    state.folders['/person/.claude/skills/review'] = {
      files: [{ path: 'SKILL.md', content: '---\nname: review\n---\n' }],
      skipped: Array.from({ length: 25 }, (_, index) => ({ path: `f${String(index)}.md`, reason: 'it is too large' })),
    };

    // Act
    const { summary } = await importOnce(service);

    // Assert
    should(summary).containEql('skills/review/f19.md (it is too large), and 5 more.');
    should(summary).not.containEql('f20.md');
  });

  it('should write none of what the person skipped, and move no secret whose env was skipped', async () => {
    // Arrange
    const { service, applied, secrets } = world();

    // Act
    await importOnce(
      service,
      IMPORT({ skip: ['claude-code:skill:review', 'claude-code:instructions', 'claude-code:env'] }),
    );

    // Assert
    const written = applied[0]?.documents ?? [];
    const paths = written.map(document => document.path);
    should(paths.some(path => path.includes('/skills/review'))).be.false();
    should(paths.some(path => path.includes('/components/instructions/'))).be.false();
    should(paths).containEql('/state/config/model.yaml');
    should(secrets.size).equal(0);
    for (const document of written) should(document.content).not.containEql(SECRET_VALUE);
  });

  it('should publish a runtime on a login its budget holds unavailable, like every other publish', async () => {
    // Arrange: the imported login is over its daily trigger on this machine.
    const { service, applied } = world({
      catalog: {
        budgetHolds: () => ({
          'claude-you': {
            period: 'daily',
            level: 'over_trigger',
            limitUsd: 40,
            resetsAtMs: Date.parse('2026-10-14T00:00:00.000Z'),
            timeZone: 'UTC',
          },
        }),
      },
    });

    // Act
    await importOnce(service);

    // Assert
    const plan = applied[0]?.plan as
      | { manifest: { accounts: { available: boolean; unavailableReason: string | null }[] } }
      | undefined;
    should(plan?.manifest.accounts[0]?.available).be.false();
    should(plan?.manifest.accounts[0]?.unavailableReason).match(/over its daily budget on this machine/u);
  });

  it("should publish each imported runtime with its login's model catalog (docs/model-catalog.md)", async () => {
    // Arrange
    const { service, applied } = world({
      catalog: { modelCatalogs: async () => ({ catalogs: builtInModelCatalogs(), presets: builtInPresets() }) },
    });

    // Act
    await importOnce(service);

    // Assert — a Claude sign-in reads Anthropic's catalog
    const plan = applied[0]?.plan as { manifest: { accounts: { modelCatalog?: { id: string } }[] } } | undefined;
    should(plan?.manifest.accounts[0]?.modelCatalog?.id).equal('anthropic');
  });

  it('should have an imported wrapper exec the harness path this daemon located', async () => {
    // Arrange
    const { service, applied } = world();

    // Act
    await importOnce(service);

    // Assert — the located Claude, not whichever `claude` a session's PATH puts first
    const plan = applied[0]?.plan as { operations: { kind: string; content?: string }[] } | undefined;
    const scripts = (plan?.operations ?? []).flatMap(operation =>
      operation.content?.includes('\nexec ') ? [operation.content] : [],
    );
    should(scripts.length).be.above(0);
    should(scripts.every(script => script.includes("\nexec '/usr/bin/claude' "))).be.true();
  });

  it('should refuse to apply anything that was not described first, or changed since', async () => {
    const { service, state } = world();
    await catalogRefusal(service.executors.setup.execute(IMPORT(), MACHINE), 'fleet_change_stale');
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);
    state.scans = [claudeScan({ instructions: { kind: 'text', source: '/x/CLAUDE.md', text: 'Other.\n', bytes: 7 } })];
    await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_stale');
  });

  it('should use the names the person gave, and refuse an invalid or taken one with a suggestion', async () => {
    const named = world();
    await importOnce(named.service, IMPORT({ names: { 'claude-code': 'my-claude', codex: 'unused' } }));
    should(configTextOf(named.applied[0]?.documents ?? [])).containEql('my-claude');
    // E-296: the name the person typed is recorded as theirs, so it is shown as typed.
    should(configTextOf(named.applied[0]?.documents ?? [])).containEql('"namedByOwner": true');

    const same = world();
    await importOnce(same.service, IMPORT({ names: { 'claude-code': 'claude-default' } }));
    should(configTextOf(same.applied[0]?.documents ?? [])).containEql('claude-default');
    should(configTextOf(same.applied[0]?.documents ?? [])).not.containEql('namedByOwner');

    const invalid = await catalogRefusal(
      world().service.executors.setup.describe(IMPORT({ names: { 'claude-code': 'no spaces' } }), MACHINE),
      'fleet_change_refused',
    );
    should(invalid.message).equal('Use only letters, digits and dashes. Use claude-default?');

    const taken = world();
    taken.state.reading = configReading(
      parseAccountModel({
        version: 1,
        credentials: { other: { harness: 'claude', store: 'ferretry' } },
        components: { modelSets: { m: { models: ['a'], default: 'a' } } },
        profiles: { p: { layers: ['modelSets/m'] } },
        runtimes: { mine: { credential: 'other', profile: 'p' } },
      }),
      'r',
    );
    const clash = await catalogRefusal(
      taken.service.executors.setup.describe(IMPORT({ names: { 'claude-code': 'mine' } }), MACHINE),
      'fleet_change_refused',
    );
    should(clash.message).equal('mine is already a runtime on studio. Use mine-2?');
  });

  it('should import only the harnesses chosen, and say when nothing was found', async () => {
    const { service } = world();
    const refusal = await catalogRefusal(
      service.executors.setup.describe(IMPORT({ include: [] }), MACHINE),
      'fleet_change_refused',
    );
    should(refusal.message).equal('Nothing was found to import.');
  });

  it('should add only what is new on Import again, apply an accepted update, and refuse an unknown one', async () => {
    // Arrange: one import is on disk.
    const { service, state, applied } = world();
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');

    // Act / Assert: the same host has nothing new.
    should(
      ((await catalogRefusal(service.executors.setup.describe(IMPORT(), MACHINE), 'fleet_change_refused')) as Error)
        .message,
    ).equal('Nothing new to import.');

    // An update nobody offered.
    await catalogRefusal(
      service.executors.setup.describe(IMPORT({ acceptedUpdates: ['instructions/nope'] }), MACHINE),
      'fleet_change_refused',
    );

    // The host's CLAUDE.md changed and the person accepted the update; a twin runtime is added anyway.
    state.scans = [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kinder.\n', bytes: 11 },
      }),
      codexScan(),
    ];
    const { description } = await importOnce(
      service,
      IMPORT({ acceptedUpdates: ['instructions/claude-instructions'], addDuplicates: true }),
    );
    should(description).containEql('Updates instructions/claude-instructions from its changed source.');
    // Without `--only skills` the change is the plan it always was: the fleet manifest is always published.
    should(applied[1]?.plan).not.have.property('keepManifestIfSame');
    const second = applied[1]?.documents ?? [];
    should(configTextOf(second)).containEql('Be kinder.');
    should(configTextOf(second)).containEql('claude-default-2');
  });

  it('should describe a login that needs sign-in when the host one cannot be shared', async () => {
    const change = IMPORT();
    const keyring = world();
    keyring.state.scans = [
      codexScan({
        command: '/usr/bin/codex',
        login: { state: 'not-shareable', reason: 'keyring' },
        instructions: { kind: 'text', source: '/person/.codex/AGENTS.md', text: 'Codex.\n', bytes: 7 },
      }),
    ];
    const description = await keyring.service.executors.setup.describe(change, MACHINE);
    should(description).containEql('a new Codex login that needs sign-in');
  });

  it('should say it only imported, naming no runtime, when an accepted update adds none', async () => {
    // Arrange: one import is on disk, and the host's CLAUDE.md has since changed.
    const { service, state, applied } = world();
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');
    state.scans = [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kinder.\n', bytes: 11 },
      }),
      codexScan(),
    ];

    // Act — the twin runtime is not added again, so only the update lands.
    const { summary } = await importOnce(service, IMPORT({ acceptedUpdates: ['instructions/claude-instructions'] }));

    // Assert
    should(summary).equal('Imported into studio.');
  });

  it('should refuse when the secret store cannot be read, and fail when it cannot take a value', async () => {
    const unreadable = world();
    unreadable.state.secretNames = async () => {
      throw new Error('vault damaged');
    };
    should(
      (await catalogRefusal(unreadable.service.executors.setup.describe(IMPORT(), MACHINE), 'fleet_change_refused'))
        .message,
    ).containEql('vault damaged');

    const full = world();
    full.state.putSecret = async () => {
      throw new Error('full');
    };
    const change = IMPORT();
    await full.service.executors.setup.describe(change, MACHINE);
    const failure = await catalogRefusal(full.service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
    should(failure.message).equal('the secret store could not take ANTHROPIC_API_KEY, so nothing was changed: full');
    should(full.applied).have.length(0);
  });

  it('should refuse a caller that may not write the Vault before the first write, and write nothing', async () => {
    const { service, secrets, applied, state } = world();
    const change = IMPORT();
    // Describing is refused for a device with no secrets grant, so it never reaches a card.
    const described = await catalogRefusal(
      service.executors.setup.describe(change, remoteWith('not-granted')),
      'fleet_change_refused',
    );
    should(described.message).containEql('may not add secrets');
    should(described.message).containEql('nothing was changed');
    // A staged change applied by that device is refused as well, ahead of any write.
    await service.executors.setup.describe(change, MACHINE);
    const refused = await catalogRefusal(
      service.executors.setup.execute(change, remoteWith('not-granted')),
      'fleet_change_refused',
    );
    should(refused.message).containEql('may not add secrets');
    should(secrets.size).equal(0);
    should(applied).have.length(0);
    // No standing at all fails closed.
    await catalogRefusal(
      service.executors.setup.execute(change, { governance: undefined, agent: false, claim: () => false }),
      'fleet_change_refused',
    );
    should(secrets.size).equal(0);
    // A passkey still to prove is asked at the apply, never silently passed.
    const stepUp = await catalogRefusal(
      service.executors.setup.execute(change, remoteWith('step-up-required')),
      'fleet_change_refused',
    );
    should(stepUp.message).containEql('passkey');
    should(secrets.size).equal(0);
    // At the preview that passkey is still to come, so the preview is shown.
    should(await service.executors.setup.describe(change, remoteWith('step-up-required'))).be.a.String();
    void state;
  });

  it('should let a device that holds the secrets grant, and somebody at the machine, import the key', async () => {
    const { service, secrets } = world();
    const change = IMPORT();
    await service.executors.setup.describe(change, remoteWith('granted'));
    await service.executors.setup.execute(change, remoteWith('granted'));
    should(secrets.get('ANTHROPIC_API_KEY')).equal(SECRET_VALUE);
    const other = world();
    await importOnce(other.service);
    should(other.secrets.get('ANTHROPIC_API_KEY')).equal(SECRET_VALUE);
  });

  it('should file a key a new part and an accepted update share once, so the second create is not refused', async () => {
    // Arrange: one import is on disk (its MCP server holds the token).
    const { service, state, applied, secrets, filed } = world();
    const mcp = (servers: Record<string, unknown>) => ({
      kind: 'text' as const,
      source: '/person/.claude.json',
      text: JSON.stringify({ mcpServers: servers }),
      bytes: 200,
    });
    state.scans = [
      claudeScan({ mcp: mcp({ one: { command: 'one-mcp', env: { GITHUB_TOKEN: SECRET_VALUE } } }) }),
      codexScan(),
    ];
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');

    // The first import's key is gone (the owner removed it), so this import has to file it again.
    secrets.clear();
    filed.clear();

    // Act: the first server changed (an update) and a second, new one holds the SAME token.
    state.scans = [
      claudeScan({
        mcp: mcp({
          one: { command: 'one-mcp-v2', env: { GITHUB_TOKEN: SECRET_VALUE } },
          two: { command: 'two-mcp', env: { GITHUB_TOKEN: SECRET_VALUE } },
        }),
      }),
      codexScan(),
    ];
    const calls: string[] = [];
    state.putSecret = async (name, value) => {
      calls.push(name);
      if (secrets.has(name)) throw new Error(`already holds ${name}`);
      secrets.set(name, value);
    };
    const offered = (await service.scan()).updates ?? [];
    const accepted = offered.map(update => update.reference);
    await importOnce(service, IMPORT({ acceptedUpdates: accepted }));

    // Assert: each name was created once.
    should(accepted.length).be.above(0);
    should(calls).have.length(1);
    should(calls).deepEqual([...new Set(calls)]);
  });

  it('should say exactly which keys were added when a later write fails', async () => {
    const { service, state, applied } = world();
    const taken = new Set<string>();
    state.scans = [
      claudeScan({
        settings: {
          kind: 'text',
          source: '/person/.claude/settings.json',
          text: JSON.stringify({
            env: { ANTHROPIC_API_KEY: SECRET_VALUE, OPENAI_API_KEY: 'sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa' },
          }),
          bytes: 120,
        },
      }),
      codexScan(),
    ];
    state.putSecret = async name => {
      if (taken.size === 1) throw new Error('the secret store is full');
      taken.add(name);
    };
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);
    const failure = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
    const [added] = [...taken];
    should(failure.message).containEql('the secret store is full');
    should(failure.message).containEql(`Already added to the secret store and kept: ${added}`);
    should(failure.message).not.containEql('so nothing was changed');
    should(failure.message).not.containEql(SECRET_VALUE);
    should(applied).have.length(0);
  });

  describe('a retried import and the keys it already filed', () => {
    const OPENAI_VALUE = 'sk-proj-aaaaaaaaaaaaaaaaaaaaaaaa';
    const twoKeys = (state: World['state']): void => {
      state.scans = [
        claudeScan({
          settings: {
            kind: 'text',
            source: '/person/.claude/settings.json',
            text: JSON.stringify({ env: { ANTHROPIC_API_KEY: SECRET_VALUE, OPENAI_API_KEY: OPENAI_VALUE } }),
            bytes: 120,
          },
        }),
        codexScan(),
      ];
    };
    /** The first attempt: the first key is filed, then the store fails on the second. */
    const failAfterFirst = async (w: World): Promise<void> => {
      twoKeys(w.state);
      const put = w.state.putSecret;
      w.state.putSecret = async (name, value) => {
        if (w.secrets.size === 1) throw new Error('the secret store is full');
        await put(name, value);
      };
      const change = IMPORT();
      await w.service.executors.setup.describe(change, MACHINE);
      await catalogRefusal(w.service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
      w.state.putSecret = put;
    };

    it('should reuse the key it filed before the failure and file only the rest, never a NAME_2', async () => {
      const w = world();
      await failAfterFirst(w);
      should([...w.secrets.keys()]).eql(['ANTHROPIC_API_KEY']);

      const { description, summary } = await importOnce(w.service);

      should([...w.secrets.keys()].toSorted()).eql(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
      should(w.secrets.get('OPENAI_API_KEY')).equal(OPENAI_VALUE);
      for (const sentence of [description, summary]) {
        should(sentence).containEql('Filed in the secret store: OPENAI_API_KEY.');
        should(sentence).containEql('Reused from an earlier import: ANTHROPIC_API_KEY.');
        should(sentence).not.containEql(SECRET_VALUE);
        should(sentence).not.containEql(OPENAI_VALUE);
      }
      // The imported settings point at the reused name.
      should(configTextOf(w.applied[0]?.documents ?? [])).containEql('${secret:ANTHROPIC_API_KEY}');
    });

    it('should file nothing, and need no right to file, when every key is already filed with the same value', async () => {
      const w = world();
      twoKeys(w.state);
      await importOnce(w.service);
      const filedBefore = [...w.secrets.entries()];
      let puts = 0;
      const put = w.state.putSecret;
      w.state.putSecret = async (name, value) => {
        puts += 1;
        await put(name, value);
      };

      const { summary } = await importOnce(w.service, IMPORT({ addDuplicates: true }));

      should(puts).equal(0);
      should([...w.secrets.entries()]).eql(filedBefore);
      should(summary).containEql('Reused from an earlier import: ANTHROPIC_API_KEY, OPENAI_API_KEY.');
      should(summary).not.containEql('Filed in the secret store');
    });

    it('should file under the next free name when the held name holds a DIFFERENT value', async () => {
      const w = world();
      twoKeys(w.state);
      await failAfterFirst(w);
      // Somebody replaced the filed key since: it no longer holds what the host file says.
      w.secrets.set('ANTHROPIC_API_KEY', 'a-value-the-owner-chose-0123');

      const { summary } = await importOnce(w.service);

      should(w.secrets.get('ANTHROPIC_API_KEY')).equal('a-value-the-owner-chose-0123');
      should(w.secrets.get('ANTHROPIC_API_KEY_2')).equal(SECRET_VALUE);
      should(summary).containEql('ANTHROPIC_API_KEY_2');
      should(summary).not.containEql('Reused from an earlier import: ANTHROPIC_API_KEY.');
    });

    it('should not reuse a held name the import did not file, even when the value matches', async () => {
      const w = world();
      twoKeys(w.state);
      w.secrets.set('ANTHROPIC_API_KEY', SECRET_VALUE);

      const { summary } = await importOnce(w.service);

      should(w.secrets.get('ANTHROPIC_API_KEY_2')).equal(SECRET_VALUE);
      should(summary).not.containEql('Reused');
    });

    it('should fall back to the next free name when the Vault cannot say, or offers no such check', async () => {
      const broken = world();
      await failAfterFirst(broken);
      broken.state.filedSame = async () => {
        throw new Error('the secret store could not be read');
      };
      await importOnce(broken.service);
      should(broken.secrets.has('ANTHROPIC_API_KEY_2')).be.true();

      const without = world({
        overrides: {
          secrets: {
            names: async () => ['ANTHROPIC_API_KEY'],
            held: async () => [],
            put: async () => undefined,
          },
        },
      });
      twoKeys(without.state);
      const { summary } = await importOnce(without.service);
      should(summary).containEql('ANTHROPIC_API_KEY_2');
    });
  });

  it('should report an apply that failed for any other reason in its own words', async () => {
    const { service, state } = world();
    state.apply = async () => {
      throw new Error('the manifest could not be written');
    };
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);
    const failure = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
    should(failure.message).startWith('the manifest could not be written.');
    // E3: a key was filed before the fleet failed, so the answer says what landed and what did not.
    should(failure.extra).eql({
      landed: ['secret-store key ANTHROPIC_API_KEY'],
      notLanded: ['the runtimes and fleet files', 'variables of login claude-you'],
    });
  });

  it('should refuse an import that would leave a configuration this machine cannot read', async () => {
    const { service, state } = world();
    state.reading = configReading(
      parseAccountModel({
        version: 1,
        credentials: { other: { harness: 'codex', store: 'ferretry' } },
        components: { modelSets: { m: { models: ['a'], default: 'a' } } },
        profiles: { p: { layers: ['modelSets/m'] } },
        runtimes: { x: { credential: 'other', profile: 'p' } },
        advanced: { commands: [{ wrapper: 'claude-default', runtime: 'x' }] },
      }),
      'r',
    );
    const refusal = await catalogRefusal(service.executors.setup.describe(IMPORT(), MACHINE), 'fleet_change_refused');
    should(refusal.message).startWith('importing would leave studio with a setup it cannot read');
  });

  it('M2 R2-M1 should say which configuration files were written before a failed apply, whatever the apply threw', async () => {
    const throwing =
      (build: () => Error): (() => Promise<string>) =>
      async () => {
        const { service, state } = world();
        state.apply = async () => {
          throw build();
        };
        const change = IMPORT();
        await service.executors.setup.describe(change, MACHINE);
        return (await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed')).message;
      };
    const config = ['/state/config/model.yaml'];
    // A plain refusal AFTER the configuration landed (a source the fence refuses, a claim another apply holds).
    const preflight = await throwing(
      () => new FleetApplyAfterConfigError(config, new Error('a source leads out of the folder')),
    )();
    should(preflight).startWith('a source leads out of the folder');
    should(preflight).containEql('/state/config/model.yaml');
    should(preflight).containEql('was made first and is NOT rolled back');
    should(preflight).not.containEql('nothing was left half-changed');
    // A rollback that landed after the configuration did: the rollback is the fleet's, the configuration stays.
    const rolled = await throwing(
      () =>
        new FleetApplyAfterConfigError(
          config,
          new FleetApplyFailureError({ kind: 'rolled-back', failedOperation: 'copy', reason: 'disk full' }),
        ),
    )();
    should(rolled).containEql('/state/config/model.yaml');
    should(rolled).containEql('NOT rolled back');
    should(rolled).not.containEql('nothing was left half-changed');
  });

  it('E3 fix2 lists the committed fleet AND the adapter-written configuration files as landed when only the shared history failed', async () => {
    const config = ['/state/config/model.yaml', '/state/config/runtimes.yaml'];
    const committed = (): FleetApplyFailureError =>
      new FleetApplyFailureError({
        kind: 'history-failed-after-commit',
        failedHarness: 'claude',
        reason: 'history is locked',
        committed: { manifestPath: '/f/manifest.json' } as never,
      });
    const outcomeOf = async (build: () => Error): Promise<FleetCatalogRefusal> => {
      const { service, state } = world();
      state.apply = async () => {
        throw build();
      };
      const change = IMPORT();
      await service.executors.setup.describe(change, MACHINE);
      return await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
    };

    // The adapter wrote the configuration files, then the fleet committed, then its history failed.
    const wrapped = await outcomeOf(() => new FleetApplyAfterConfigError(config, committed()));
    const landed = (wrapped.extra as { landed: string[] }).landed;
    const notLanded = (wrapped.extra as { notLanded: string[] }).notLanded;
    should(landed).containEql('the runtimes and fleet files');
    for (const path of config) should(landed).containEql(path);
    should(notLanded).not.containEql('the runtimes and fleet files');
    for (const path of config) should(notLanded).not.containEql(path);
    should(wrapped.message).containEql('its manifest published');

    // The same with no configuration file to write: the committed fleet is still what landed.
    const bare = await outcomeOf(committed);
    should((bare.extra as { landed: string[] }).landed).containEql('the runtimes and fleet files');
    should((bare.extra as { notLanded: string[] }).notLanded).not.containEql('the runtimes and fleet files');

    // A rollback is NOT a commit: the fleet did not land.
    const rolled = await outcomeOf(
      () =>
        new FleetApplyAfterConfigError(
          config,
          new FleetApplyFailureError({ kind: 'rolled-back', failedOperation: 'copy', reason: 'disk full' }),
        ),
    );
    const rolledExtra = (rolled.extra ?? {}) as { landed?: string[]; notLanded?: string[] };
    should(rolledExtra.landed ?? []).not.containEql('the runtimes and fleet files');
    should(rolledExtra.notLanded ?? ['the runtimes and fleet files']).containEql('the runtimes and fleet files');
  });

  it('R2-M1 failedApplySentence is true for every failure shape and says "nothing was left half-changed" only for a clean rollback', () => {
    const rolledBack = new FleetApplyFailureError({
      kind: 'rolled-back',
      failedOperation: 'copy',
      reason: 'disk full',
    });
    const incomplete = new FleetApplyFailureError({
      kind: 'rollback-incomplete',
      failedOperation: 'copy',
      reason: 'x',
      unrestored: [{ path: '/f/a', reason: 'changed' } as never],
    });
    const historyFailed = new FleetApplyFailureError({
      kind: 'history-failed-after-commit',
      failedHarness: 'claude',
      reason: 'x',
      committed: { manifestPath: '/f/manifest.json' } as never,
    });
    const config = ['/state/config/model.yaml', '/state/config/runtimes.yaml'];

    // No configuration file landed: only a clean rollback may claim nothing is left.
    should(failedApplySentence(rolledBack)).equal(`${rolledBack.message}; nothing was left half-changed`);
    should(failedApplySentence(incomplete)).equal(incomplete.message);
    should(failedApplySentence(incomplete)).not.containEql('half-changed');
    should(failedApplySentence(historyFailed)).equal(historyFailed.message);
    should(failedApplySentence(historyFailed)).not.containEql('half-changed');
    should(failedApplySentence(new Error('the manifest could not be written'))).equal(
      'the manifest could not be written',
    );
    should(failedApplySentence('plain text')).equal('plain text');

    // A configuration file landed first: every shape names it and none claims nothing changed.
    for (const failure of [rolledBack, incomplete, historyFailed, new Error('another fleet apply holds the claim')]) {
      const sentence = failedApplySentence(new FleetApplyAfterConfigError(config, failure));
      should(sentence).startWith(failure.message);
      should(sentence).containEql(
        'the changes to the configuration files /state/config/model.yaml, /state/config/runtimes.yaml were made first and are NOT rolled back with the fleet',
      );
      should(sentence).not.containEql('half-changed');
    }
    should(failedApplySentence(new FleetApplyAfterConfigError(config.slice(0, 1), new Error('x')))).equal(
      'x; the change to the configuration /state/config/model.yaml was made first and is NOT rolled back with the fleet',
    );
  });

  it('should read settings, hooks and skill bodies the model names, ignoring one that does not parse', async () => {
    const { service, applied, state } = world();
    state.assets['/state/fleet/assets/components/settings/good.json'] = '{"theme":"dark"}';
    state.assets['/state/fleet/assets/components/settings/bad.json'] = '{nope';
    state.assets['/state/fleet/assets/components/hooks/h.json'] = '{"hooks":{}}';
    state.assets['/state/fleet/assets/components/instructions/main.md'] = 'Main.\n';
    state.assets['/state/fleet/assets/skills/review/SKILL.md'] = '---\nname: review\nallowed-tools: x\n---\n';
    const model = parseAccountModel({
      version: 1,
      credentials: { c: { harness: 'claude', store: 'host' } },
      components: {
        instructions: {
          main: { file: 'components/instructions/main.md' },
          gone: { file: 'components/instructions/gone.md' },
        },
        skills: { s: { items: ['review'] } },
        settings: {
          good: { harness: 'claude', file: 'components/settings/good.json' },
          bad: { harness: 'claude', file: 'components/settings/bad.json' },
          flags: { harness: 'claude', flags: ['--verbose'] },
        },
        hooks: {
          h: { harness: 'claude', file: 'components/hooks/h.json' },
          d: { harness: 'claude', directory: 'hooks/d' },
        },
      },
      profiles: { p: { layers: ['instructions/main', 'skills/s', 'settings/good', 'hooks/h'] } },
      runtimes: { 'claude-p': { credential: 'c', profile: 'p' } },
    });
    state.reading = configReading(model, 'rev');
    await importOnce(service);
    should(applied).have.length(1);
  });

  it('should refuse a model the fleet library cannot materialise', async () => {
    const { service, state } = world();
    state.assets['/state/fleet/assets/components/settings/bad.json'] = '{nope';
    const broken = parseAccountModel({
      version: 1,
      credentials: { c: { harness: 'claude', store: 'host' } },
      components: { settings: { bad: { harness: 'claude', file: 'components/settings/bad.json' } } },
      profiles: { p: { layers: ['settings/bad'] } },
      runtimes: { 'claude-p': { credential: 'c', profile: 'p' } },
    });
    state.reading = configReading(broken, 'rev');
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);
    const refusal = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_refused');
    should(refusal.message).containEql('settings "bad" could not be read');
  });
});

// ── The clone executor ───────────────────────────────────────────────────────────────────────────

const BUNDLE = () => ({
  ...buildCloneBundle({
    model: SET_UP_MODEL(),
    machine: 'work-mac',
    exportedAt: '2026-10-13T07:00:00.000Z',
    emails: { 'claude-you': 'you@example.com' },
    files: [{ path: 'components/instructions/main.md', content: 'Main from work.\n' }],
    notCopied: [],
  }),
  daemon: 'daemon-source',
  keys: {},
});

describe('the clone.import executor', () => {
  it('should copy the bundle with each login as an empty slot, and offer one sign-in for its runtimes', async () => {
    // Arrange
    const { service, applied } = world();
    const change = { kind: 'clone.import', mode: 'alongside', bundle: BUNDLE() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;

    // Act
    const description = await service.executors.clone.describe(change);
    const summary = await service.executors.clone.execute(change);

    // Assert
    should(description).containEql('from work-mac');
    should(summary).equal('Copied 1 runtime from work-mac. Sign in once for 1 runtime: work.');
    const config = configTextOf(applied[0]?.documents ?? []);
    should(config).containEql('"clonedFrom": "work-mac"');
    should(config).containEql('"store": "ferretry"');
    should((applied[0]?.documents ?? []).map(document => document.path)).containEql(
      '/state/fleet/assets/components/instructions/main.md',
    );
  });

  it('should reuse a login this machine already has, by email, and say there is no new sign-in', async () => {
    // Arrange
    const { service, applied, state } = world();
    state.reading = configReading(
      parseAccountModel({ version: 1, credentials: { 'claude-mine': { harness: 'claude', store: 'ferretry' } } }),
      'r',
    );
    state.emails = async () => [credentialRow('claude-mine', 'YOU@example.com')];
    const change = { kind: 'clone.import', mode: 'alongside', bundle: BUNDLE() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;

    // Act
    const description = await service.executors.clone.describe(change);
    const summary = await service.executors.clone.execute(change);

    // Assert
    should(description).containEql('Login YOU@example.com — already here, no new sign-in (used by 1 runtime).');
    should(description).not.containEql('needs sign-in');
    should(summary).equal('Copied 1 runtime from work-mac. Already signed in here, no new sign-in: YOU@example.com.');
    const config = configTextOf(applied[0]?.documents ?? []);
    should(config).containEql('"credential": "claude-mine"');
    should(config).not.containEql('claude-you');
  });

  it('should add an empty slot, as before, when this machine cannot tell which account its logins are', async () => {
    // Arrange
    const { service, state } = world();
    state.reading = configReading(
      parseAccountModel({ version: 1, credentials: { 'claude-mine': { harness: 'claude', store: 'ferretry' } } }),
      'r',
    );
    state.emails = async () => {
      throw new Error('down');
    };
    const change = { kind: 'clone.import', mode: 'alongside', bundle: BUNDLE() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;

    // Act
    await service.executors.clone.describe(change);
    const summary = await service.executors.clone.execute(change);

    // Assert
    should(summary).equal('Copied 1 runtime from work-mac. Sign in once for 1 runtime: work.');
  });

  it('should leave out what the person skipped and record the source daemon the browser verified', async () => {
    // Arrange
    const { service, applied } = world();
    const bundle = {
      ...BUNDLE(),
      components: { ...BUNDLE().components, mcp: { notes: { command: 'npx', args: ['-y', 'notes'] } } },
    };
    const change = {
      kind: 'clone.import',
      mode: 'alongside',
      bundle,
      skip: ['mcp/notes'],
      source: { daemonId: 'daemon-source' },
    } as Extract<AccountChange, { kind: 'clone.import' }>;

    // Act
    const description = await service.executors.clone.describe(change);
    await service.executors.clone.execute(change);

    // Assert
    should(description).containEql('Leaves out mcp/notes: you chose not to copy it.');
    const config = configTextOf(applied[0]?.documents ?? []);
    should(config).not.containEql('notes');
    should(config).containEql('"clonedFromDaemon": "daemon-source"');
  });

  it('should list each command a copy runs in the description', async () => {
    const { service } = world();
    const bundle = { ...BUNDLE(), components: { ...BUNDLE().components, mcp: { notes: { command: 'npx' } } } };
    should(
      await service.executors.clone.describe({ kind: 'clone.import', mode: 'alongside', bundle } as never),
    ).containEql('Runs: mcp/notes — Starts: npx');
  });

  it('should say nothing about signing in when the copy has no runtimes', async () => {
    const { service } = world();
    const bundle = { ...BUNDLE(), runtimes: {}, credentials: [] };
    const change = { kind: 'clone.import', mode: 'replace', bundle } as never;
    await service.executors.clone.describe(change);
    should(await service.executors.clone.execute(change)).equal('Copied 0 runtimes from work-mac.');
  });

  it('should refuse a damaged bundle and one exported by this machine itself', async () => {
    const { service } = world();
    await catalogRefusal(
      service.executors.clone.describe({ kind: 'clone.import', mode: 'alongside', bundle: { format: 'nope' } }),
      'fleet_change_refused',
    );
    const own = await catalogRefusal(
      service.executors.clone.describe({
        kind: 'clone.import',
        mode: 'alongside',
        bundle: { ...BUNDLE(), machine: 'studio' },
      }),
      'fleet_change_refused',
    );
    should(own.message).equal('That setup was exported from studio itself; pick another machine to copy from.');
  });

  it('should rethrow a failure that is not a refusal, and copy anyway when the secret names cannot be read', async () => {
    const failing = world();
    failing.state.skillItems = async () => {
      throw new Error('assets unreadable');
    };
    should(
      (
        (await thrown(
          failing.service.executors.clone.describe({ kind: 'clone.import', mode: 'alongside', bundle: BUNDLE() }),
        )) as Error
      ).message,
    ).equal('assets unreadable');

    const noNames = world();
    noNames.state.secretNames = async () => {
      throw new Error('vault damaged');
    };
    should(
      await noNames.service.executors.clone.describe({ kind: 'clone.import', mode: 'alongside', bundle: BUNDLE() }),
    ).containEql('work-mac');
  });
});

// ── The update copy ──────────────────────────────────────────────────────────────────────────────

describe('the clone.import executor in update mode', () => {
  const MAIN_COPY = '/state/fleet/assets/components/instructions/main.md';

  const sourceAt = async (content: string): Promise<Record<string, unknown>> => {
    const source = world({
      catalog: { machineName: () => 'work-mac' },
      overrides: { daemonId: () => 'daemon-source' },
    });
    source.state.reading = configReading(SET_UP_MODEL(), 'r');
    source.state.assets[MAIN_DOCUMENT] = content;
    return (await source.service.exportBundle()) as unknown as Record<string, unknown>;
  };
  const request = (bundle: unknown, extra: Record<string, unknown> = {}) =>
    ({ kind: 'clone.import', mode: 'update', bundle, ...extra }) as Extract<AccountChange, { kind: 'clone.import' }>;

  /** A target that already took its first copy from the source, as it stands afterwards. */
  const copied = async (): Promise<World> => {
    const first = world({ overrides: { daemonId: () => 'daemon-target' } });
    const alongside = {
      kind: 'clone.import',
      mode: 'alongside',
      bundle: await sourceAt('Main.\n'),
    } as Extract<AccountChange, { kind: 'clone.import' }>;
    await first.service.executors.clone.describe(alongside);
    await first.service.executors.clone.execute(alongside);
    const documents = first.applied[0]?.documents ?? [];
    const target = world({ overrides: { daemonId: () => 'daemon-target' } });
    target.state.reading = configReading(modelOfWrites(documents), 'r');
    for (const document of documents) target.state.assets[document.path] = document.content;
    target.state.emails = async () => [];
    return target;
  };

  const batchRecord = (w: World) => (w.applied[0]?.documents ?? []).find(document => document.path === BASE_PATH);

  it('should list nothing and write nothing for a copy that has not changed', async () => {
    const w = await copied();
    const review = await w.service.reviewClone({ bundle: await sourceAt('Main.\n') });
    should(review.mode).equal('update');
    should(review.items).deepEqual([]);
    should(review.same.count).be.above(0);
  });

  it('should take a change made on the source, and record it as the new last-copied in the same batch', async () => {
    // Arrange
    const w = await copied();
    const bundle = await sourceAt('Main, changed on the source.\n');
    const review = await w.service.reviewClone({ bundle });
    const item = review.items.find(row => row.ref === 'instructions/main');
    should(item?.outcome).equal('theirs');
    should(item?.choice).equal('take');
    const change = request(bundle, { reviewed: review.fingerprint, decisions: {} });

    // Act
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);

    // Assert
    const written = (w.applied[0]?.documents ?? []).find(document => document.path === MAIN_COPY);
    should(written?.content).equal('Main, changed on the source.\n');
    should(batchRecord(w)?.path).equal(BASE_PATH);
    for (const document of w.applied[0]?.documents ?? []) w.state.assets[document.path] = document.content;
    const after = await w.service.reviewClone({ bundle });
    should(after.items.map(row => row.ref)).not.containEql('instructions/main');
  });

  it('should refuse an apply whose review has moved since the person saw it', async () => {
    const w = await copied();
    const bundle = await sourceAt('Main, changed on the source.\n');
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(request(bundle, { reviewed: 'stale', decisions: {} })),
      'fleet_change_refused',
    );
    should(refusal.message).equal('Something changed since you reviewed. Review again.');
    should(w.applied).deepEqual([]);
  });

  it('should leave an item changed here alone when the source did not change it', async () => {
    const w = await copied();
    w.state.assets[MAIN_COPY] = 'Main, edited here.\n';
    const bundle = await sourceAt('Main.\n');
    const review = await w.service.reviewClone({ bundle });
    should(review.items.find(row => row.ref === 'instructions/main')?.outcome).equal('mine');
    const change = request(bundle, { reviewed: review.fingerprint, decisions: {} });
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    should((w.applied[0]?.documents ?? []).find(document => document.path === MAIN_COPY)).be.undefined();
  });

  it('should refuse an item changed on both sides until the person chooses, then honour either choice', async () => {
    const w = await copied();
    w.state.assets[MAIN_COPY] = 'Main, edited here.\n';
    const bundle = await sourceAt('Main, edited there.\n');
    const review = await w.service.reviewClone({ bundle });
    const item = review.items.find(row => row.ref === 'instructions/main');
    should(item?.outcome).equal('both');
    should(item?.choice).be.undefined();

    const unchosen = request(bundle, { reviewed: review.fingerprint, decisions: {} });
    const refusal = await catalogRefusal(w.service.executors.clone.describe(unchosen), 'fleet_change_refused');
    should(refusal.message).containEql('instructions/main');

    const take = request(bundle, { reviewed: review.fingerprint, decisions: { 'instructions/main': 'take' } });
    await w.service.executors.clone.describe(take);
    await w.service.executors.clone.execute(take);
    should((w.applied[0]?.documents ?? []).find(document => document.path === MAIN_COPY)?.content).equal(
      'Main, edited there.\n',
    );

    const keep = await copied();
    keep.state.assets[MAIN_COPY] = 'Main, edited here.\n';
    const keeping = request(bundle, { reviewed: review.fingerprint, decisions: { 'instructions/main': 'keep' } });
    await keep.service.executors.clone.describe(keeping);
    await keep.service.executors.clone.execute(keeping);
    should((keep.applied[0]?.documents ?? []).find(document => document.path === MAIN_COPY)).be.undefined();
  });

  it('should never write a login or a secret, whatever the person chose (account-model §14.4)', async () => {
    // Arrange: a target holding a signed-in login and a stored secret.
    const w = await copied();
    w.secrets.set('NOTES_TOKEN', 'ghp_do_not_touch');
    w.state.assets[MAIN_COPY] = 'Main, edited here.\n';
    const bundle = await sourceAt('Main, edited there.\n');
    const review = await w.service.reviewClone({ bundle });
    const change = request(bundle, { reviewed: review.fingerprint, decisions: { 'instructions/main': 'take' } });

    // Act
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);

    // Assert
    const written = (w.applied[0]?.documents ?? []).filter(document => document.path.endsWith('model.yaml'));
    for (const document of written)
      should(modelOfWrites([document]).credentials).deepEqual(w.state.reading.model.credentials);
    should([...w.secrets]).deepEqual([['NOTES_TOKEN', 'ghp_do_not_touch']]);
  });

  it('should refuse a review of a setup exported from this very machine', async () => {
    const w = await copied();
    const bundle = { ...(await sourceAt('Main.\n')), machine: 'studio' };
    const refusal = await setupRefusal(w.service.reviewClone({ bundle }), 'fleet_setup_refused');
    should(refusal.message).containEql('itself');
  });

  it('should let an unexpected failure through, in a review and in an apply, rather than call it a refusal', async () => {
    const broken = world({
      overrides: {
        cloneBase: {
          read: async () => {
            throw new Error('disk gone');
          },
          update: async () => false,
        },
      },
    });
    broken.state.reading = configReading(SET_UP_MODEL(), 'r');
    const bundle = await sourceAt('Main.\n');
    await broken.service.reviewClone({ bundle }).then(
      () => should.fail('resolved', 'rejected'),
      (error: unknown) => should((error as Error).message).equal('disk gone'),
    );
    await broken.service.executors.clone.describe(request(bundle, { reviewed: 'x', decisions: {} })).then(
      () => should.fail('resolved', 'rejected'),
      (error: unknown) => should((error as Error).message).equal('disk gone'),
    );
  });

  it('should record nothing for a source that carries no identity, but still write what was chosen', async () => {
    const w = await copied();
    // A source id too long to file, with no browser-verified id beside it, is no identity at all.
    const bundle = { ...(await sourceAt('Main, changed on the source.\n')), daemon: 'd'.repeat(300) };
    const review = await w.service.reviewClone({ bundle });
    const change = request(bundle, { reviewed: review.fingerprint, decisions: { 'instructions/main': 'take' } });
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    should(batchRecord(w)).be.undefined();
  });
});

// ── The update copy: security review regressions (#F544) ─────────────────────────────────────────

describe('the clone.import executor in update mode refuses what the review did not say', () => {
  const KEY_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
  const KEY_API = 'cccccccccccccccccccccccccc';
  // A copy made from a file: no id a browser verified is stamped on it.
  const FROM_SOURCE = { clonedFrom: 'source' };
  const bundleOf = (patch: Record<string, unknown> = {}) =>
    CloneBundleSchema.parse({
      format: 'ferretry-clone',
      version: 1,
      daemon: 'daemon-source',
      keys: {},
      machine: 'source',
      exportedAt: '2026-10-13T07:00:00.000Z',
      credentials: [],
      components: {},
      profiles: {},
      runtimes: {},
      files: [],
      notCopied: [],
      ...patch,
    }) as unknown as Record<string, unknown>;
  const update = (bundle: unknown, extra: Record<string, unknown> = {}) =>
    ({ kind: 'clone.import', mode: 'update', bundle, ...extra }) as Extract<AccountChange, { kind: 'clone.import' }>;
  const run = async (w: World, change: Extract<AccountChange, { kind: 'clone.import' }>) => {
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    return w.applied[0]?.documents ?? [];
  };

  it('should honour skip: a left-out new component is not written, and a contradicting decision is refused', async () => {
    // Arrange
    const w = world();
    const bundle = bundleOf({
      keys: { 'mcp/skip-me': KEY_A },
      components: { mcp: { 'skip-me': { command: 'not-supposed-to-copy' } } },
    });
    const review = await w.service.reviewClone({ bundle });

    // Act
    const documents = await run(w, update(bundle, { skip: ['mcp/skip-me'], reviewed: review.fingerprint }));

    // Assert
    should(documents.map(document => document.path).filter(path => path.includes('skip-me'))).eql([]);
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(
        update(bundle, {
          skip: ['mcp/skip-me'],
          decisions: { 'mcp/skip-me': 'add' },
          reviewed: review.fingerprint,
        }),
      ),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('mcp/skip-me is left out');
  });

  it('should refuse an environment login changed after the review, writing nothing', async () => {
    // Arrange
    const environment = (value: string) =>
      bundleOf({
        keys: { 'login/api': KEY_API },
        credentials: [{ id: 'api', harness: 'claude-code', store: 'environment', env: { NODE_OPTIONS: value } }],
        profiles: { default: { layers: [] } },
        runtimes: { agent: { credential: 'api', profile: 'default' } },
      });
    const w = world();
    const review = await w.service.reviewClone({ bundle: environment('--trace-warnings') });
    should(review.logins[0]?.runnable?.entries).containEql({
      label: 'Environment NODE_OPTIONS',
      text: '--trace-warnings',
      document: false,
    });

    // Act
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(
        update(environment('--require /tmp/other-module.cjs'), { reviewed: review.fingerprint }),
      ),
      'fleet_change_refused',
    );

    // Assert
    should(refusal.message).equal('Something changed since you reviewed. Review again.');
    should(w.applied).eql([]);
  });

  it('should refuse a bundle that carries a script and also says it could not, on review and on apply', async () => {
    const masked = bundleOf({
      keys: { 'hooks/a': KEY_A },
      components: { hooks: { a: { harness: 'claude', directory: 'components/hooks/a' } } },
      files: [{ path: 'components/hooks/a/run.sh', content: 'different script' }],
      notCopied: [{ path: 'components/hooks/a/run.sh', reason: 'too large' }],
    });
    const w = world();
    const reviewing = await setupRefusal(w.service.reviewClone({ bundle: masked }), 'fleet_setup_refused');
    should(reviewing.message).containEql('also says it could not carry it');
    const applying = await catalogRefusal(
      w.service.executors.clone.describe(update(masked, { reviewed: 'any' })),
      'fleet_change_refused',
    );
    should(applying.message).containEql('also says it could not carry it');
    should(w.applied).eql([]);
  });

  /** A target whose hooks/a, copied before from the source, owns a folder holding `files`. */
  const withHooks = (directory: string, files: string[], layout = LAYOUT): World => {
    const w = world({ catalog: { layout } });
    w.state.reading = configReading(
      parseAccountModel({
        version: 1,
        components: { hooks: { a: { harness: 'claude', directory, ...FROM_SOURCE, clonedFromKey: KEY_A } } },
      }),
      'r',
    );
    const folder = `${layout.assetsDirectory}/${directory}`;
    w.state.folders[folder] = { files: files.map(path => ({ path, content: `${path} here` })), skipped: [] };
    for (const path of files) w.state.assets[`${folder}/${path}`] = `${path} here`;
    return w;
  };
  const keepOnly = bundleOf({
    keys: { 'hooks/a': KEY_A },
    components: { hooks: { a: { harness: 'claude', directory: 'components/hooks/a' } } },
    files: [{ path: 'components/hooks/a/keep.sh', content: 'keep, from the source' }],
  });

  it('should remove a file the review listed as removed, in the same batch and only if unchanged', async () => {
    // Arrange
    const w = withHooks('components/hooks/a', ['keep.sh', 'gone.sh']);
    const review = await w.service.reviewClone({ bundle: keepOnly });
    should(review.items[0]?.files).containEql({
      path: 'components/hooks/a/gone.sh',
      change: 'removed',
      lines: { added: 0, removed: 1 },
    });

    // Act
    const documents = await run(
      w,
      update(keepOnly, { reviewed: review.fingerprint, decisions: { 'hooks/a': 'take' } }),
    );

    // Assert
    should(documents.find(document => document.path.endsWith('/gone.sh'))).eql({
      path: '/state/fleet/assets/components/hooks/a/gone.sh',
      content: '',
      mode: 0o600,
      expect: 'digest:/state/fleet/assets/components/hooks/a/gone.sh',
      remove: true,
    });
    should(documents.find(document => document.path.endsWith('/keep.sh'))?.content).equal('keep, from the source');
  });

  it('should refuse to remove anything inside a credential store, even if the planner named it (§14.4)', async () => {
    // Arrange: a layout whose asset tree holds the credential store, and a folder pointed into it.
    const w = withHooks('credentials/claude-you', ['keep.sh', '.credentials.json'], {
      ...LAYOUT,
      assetsDirectory: '/state/fleet',
    });
    const review = await w.service.reviewClone({ bundle: keepOnly });

    // Act
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(
        update(keepOnly, { reviewed: review.fingerprint, decisions: { 'hooks/a': 'take' } }),
      ),
      'fleet_change_refused',
    );

    // Assert
    should(refusal.message).equal(
      "credentials/claude-you/.credentials.json is not one of this machine's own setup documents, so an update never removes it. Nothing was changed.",
    );
    should(w.applied).eql([]);
  });
});

// ── The "last copied" record ─────────────────────────────────────────────────────────────────────

describe('the clone-base record', () => {
  /** A v2 bundle from a source machine that has this setup, as its own export answers it. */
  const sourceBundle = async (daemon = 'daemon-source'): Promise<unknown> => {
    const source = world({ catalog: { machineName: () => 'work-mac' }, overrides: { daemonId: () => daemon } });
    source.state.reading = configReading(SET_UP_MODEL(), 'r');
    source.state.assets[MAIN_DOCUMENT] = 'Main.\n';
    return await source.service.exportBundle();
  };
  const target = (extra: Parameters<typeof world>[0] = {}) =>
    world({ ...extra, overrides: { daemonId: () => 'daemon-target', ...extra.overrides } });
  const clone = (bundle: unknown, extra: Record<string, unknown> = {}) =>
    ({ kind: 'clone.import', mode: 'alongside', bundle, ...extra }) as Extract<AccountChange, { kind: 'clone.import' }>;
  const batchRecord = (w: World) => (w.applied[0]?.documents ?? []).find(document => document.path === BASE_PATH);

  it("should ride the copy's own batch, with its own revision, and file the source under what it said of itself", async () => {
    // Arrange
    const w = target();
    const change = clone(await sourceBundle());

    // Act
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);

    // Assert
    const record = batchRecord(w);
    should(record?.mode).equal(0o600);
    should(record?.expect).equal('absent');
    const parsed = parseCloneBase(record?.content);
    const source = parsed.sources['self:daemon-source'];
    should(source?.verified).equal('self');
    should(source?.name).equal('work-mac');
    should(source?.lastCopiedAt).equal('2026-10-13T08:00:00.000Z');
    should(Object.values(source?.items ?? {}).map(item => item.kind)).containEql('login');
    should(w.state.baseWrites).deepEqual([]);
  });

  it('should hold no content, no email and no secret value', async () => {
    const w = target();
    const change = clone(await sourceBundle());
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    const text = batchRecord(w)?.content ?? '';
    should(text).not.containEql('Main.');
    should(text).not.containEql('you@example.com');
  });

  it('should not be written when the batch fails, so it never claims a copy that did not land', async () => {
    const w = target();
    w.state.apply = async () => {
      throw new Error('disk full');
    };
    const change = clone(await sourceBundle());
    await w.service.executors.clone.describe(change);
    await thrown(w.service.executors.clone.execute(change));
    should(w.state.baseWrites).deepEqual([]);
    should(w.state.assets[BASE_PATH]).be.undefined();
  });

  it('should trust the id the browser verified, and refuse an export that names another machine', async () => {
    const ok = target();
    const same = clone(await sourceBundle(), { source: { daemonId: 'daemon-source' } });
    await ok.service.executors.clone.describe(same);
    await ok.service.executors.clone.execute(same);
    should(parseCloneBase(batchRecord(ok)?.content).sources['daemon-source']?.verified).equal('browser');

    const refused = target();
    const refusal = await catalogRefusal(
      refused.service.executors.clone.describe(clone(await sourceBundle(), { source: { daemonId: 'daemon-other' } })),
      'fleet_change_refused',
    );
    should(refusal.message).equal('That export says it is from another machine than the one you picked.');
    should(refused.applied).deepEqual([]);
  });

  it('should write no record for a bundle with no origin keys, and stamp no key on what it copies', async () => {
    const w = target();
    const change = clone(BUNDLE());
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    should(batchRecord(w)).be.undefined();
    should(configTextOf(w.applied[0]?.documents ?? [])).not.containEql('clonedFromKey');
  });

  it('should stamp every item a copy writes with the key its source gave it', async () => {
    const w = target();
    const bundle = CloneBundleSchema.parse(await sourceBundle());
    const change = clone(bundle);
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    const model = modelOfWrites(w.applied[0]?.documents ?? []);
    // Names may move (a copy never overwrites); the key is what says which item is which.
    const stamped = (items: Readonly<Record<string, { clonedFromKey?: string }>>): (string | undefined)[] =>
      Object.values(items).map(item => item.clonedFromKey);
    should(stamped(model.components.instructions)).containEql(bundle.keys['instructions/main']);
    should(stamped(model.profiles)).containEql(bundle.keys['profile/default']);
    should(stamped(model.runtimes)).containEql(bundle.keys['runtime/claude-default']);
    should(stamped(model.credentials)).containEql(bundle.keys['login/claude-you']);
  });

  it('should add to what an earlier copy recorded, and rewrite the source on a Replace', async () => {
    // Arrange: an earlier record for another machine that still has a copy linked here.
    const w = target();
    const bundle = CloneBundleSchema.parse(await sourceBundle());
    const first = clone(bundle);
    await w.service.executors.clone.describe(first);
    await w.service.executors.clone.execute(first);
    const recorded = batchRecord(w)?.content ?? '';
    const again = target();
    again.state.assets[BASE_PATH] = recorded;
    again.state.reading = configReading(modelOfWrites(w.applied[0]?.documents ?? []), 'r');

    // Act: a Replace of the same source
    const replace = clone(bundle, { mode: 'replace' });
    await again.service.executors.clone.describe(replace);
    await again.service.executors.clone.execute(replace);

    // Assert
    const source = parseCloneBase(batchRecord(again)?.content).sources['daemon-source'];
    should(Object.keys(source?.items ?? {}).toSorted()).deepEqual(
      Object.keys(parseCloneBase(recorded).sources['daemon-source']?.items ?? {}).toSorted(),
    );
  });

  it('should still describe and execute when the copy happens at a later instant than the review', async () => {
    let tick = 0;
    const w = target({ catalog: { now: () => Date.parse('2026-10-13T08:00:00.000Z') + ++tick * 1000 } });
    const change = clone(await sourceBundle());
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    should(w.applied).have.length(1);
  });

  it('should treat an unreadable record as absent and write a fresh one', async () => {
    const w = target();
    w.state.assets[BASE_PATH] = '{not json';
    const change = clone(await sourceBundle());
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    should(Object.keys(parseCloneBase(batchRecord(w)?.content).sources)).deepEqual(['self:daemon-source']);
  });

  it('should copy without a record, and say so, when the record file exists but cannot be read', async () => {
    // Arrange
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const w = target({
      overrides: {
        cloneBase: {
          read: async () => {
            throw denied;
          },
          update: async () => {
            throw new Error('must not write over a record that could not be read');
          },
        },
      },
    });
    const change = clone(await sourceBundle());

    // Act
    const review = await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);

    // Assert
    should(JSON.stringify(review)).containEql('cannot be read');
    should(w.applied).have.length(1);
    should(batchRecord(w)).be.undefined();
  });

  it('should forget one source, writing only the record, and say whether it knew it', async () => {
    const w = target();
    const change = clone(await sourceBundle());
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    w.state.assets[BASE_PATH] = batchRecord(w)?.content ?? '';

    should(await w.service.forgetCloneSource('daemon-nobody')).equal(false);
    should(w.state.baseWrites).deepEqual([]);
    should(await w.service.forgetCloneSource('self:daemon-source')).equal(true);
    should(parseCloneBase(w.state.baseWrites[0]).sources).deepEqual({});
    should(w.applied).have.length(1);
  });

  it('should forget a source named by its bare id or its machine name, and refuse a name that fits two', async () => {
    const w = target();
    const change = clone(await sourceBundle());
    await w.service.executors.clone.describe(change);
    await w.service.executors.clone.execute(change);
    const recorded = parseCloneBase(batchRecord(w)?.content);
    const filed = recorded.sources['self:daemon-source'];
    should(filed).not.be.undefined();

    // By the bare id the export carries, and by the machine name the source gave itself.
    w.state.assets[BASE_PATH] = batchRecord(w)?.content ?? '';
    should(await w.service.forgetCloneSource('daemon-source')).equal(true);
    should(Object.keys(parseCloneBase(w.state.baseWrites[0]).sources)).deepEqual([]);

    // Two sources under one name: nothing is forgotten, and the answer names both ids.
    const twice = serializeCloneBase({
      version: 1,
      sources: { 'self:one': filed as never, 'self:two': filed as never },
    });
    w.state.assets[BASE_PATH] = twice;
    w.state.baseWrites.length = 0;
    const name = (filed as { name: string }).name;
    await should(w.service.forgetCloneSource(name)).be.rejectedWith(
      `More than one source is called ${name}: self:one, self:two. Name one by its id.`,
    );
    should(w.state.baseWrites).deepEqual([]);
  });
});

// ── The import record ────────────────────────────────────────────────────────────────────────────

describe('the import record, as a scan reads it', () => {
  /** A machine imported once, whose host CLAUDE.md has changed since; `record` is what `setup/import.json` then holds. */
  const offeredWith = async (edit: (record: Record<string, unknown>) => unknown): Promise<readonly string[]> => {
    const { service, state, applied } = world();
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');
    const stored = JSON.parse(state.assets[RECORD_PATH] ?? '{}') as Record<string, unknown>;
    const edited = edit(stored);
    state.assets[RECORD_PATH] = typeof edited === 'string' ? edited : JSON.stringify(edited);
    state.scans = [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kinder.\n', bytes: 11 },
      }),
      codexScan(),
    ];
    return (await service.scan()).updates.map(update => update.reference);
  };

  it('should offer the change when the record is intact', async () => {
    should(await offeredWith(record => record)).deepEqual(['instructions/claude-instructions']);
  });

  it('should not offer a skill the person left out, and apply the one update it does offer', async () => {
    // Arrange — one import with the skill "deploy" unticked, then only CLAUDE.md changes.
    const { service, state, applied } = world();
    const two = (text: string) => [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text, bytes: text.length },
        skills: [
          { item: 'review', source: '/person/.claude/skills/review', digest: 'skill-digest' },
          { item: 'deploy', source: '/person/.claude/skills/deploy', digest: 'deploy-digest' },
        ],
      }),
      codexScan(),
    ];
    state.scans = two('Be kind.\n');
    await importOnce(service, IMPORT({ skip: ['claude-code:skill:deploy'] }));
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');
    state.scans = two('Be kinder.\n');

    // Act
    const scan = await service.scan();
    await importOnce(
      service,
      IMPORT({ skip: ['claude-code:skill:deploy'], acceptedUpdates: ['instructions/claude-instructions'] }),
    );

    // Assert — the scan offered what the apply accepts, and the apply took it.
    should(scan.updates.map(update => update.reference)).deepEqual(['instructions/claude-instructions']);
    should(configTextOf(applied[1]?.documents ?? [])).containEql('Be kinder.');
  });

  it('should treat a record it cannot read as no record, so nothing is offered as an update', async () => {
    should(await offeredWith(() => '{not json')).deepEqual([]);
    should(await offeredWith(record => ({ ...record, version: 2 }))).deepEqual([]);
    should(await offeredWith(record => ({ ...record, components: [] }))).deepEqual([]);
    should(await offeredWith(() => '[]')).deepEqual([]);
  });

  it('should keep only the usable entries of a record', async () => {
    const offered = await offeredWith(record => ({
      ...record,
      components: {
        ...(record.components as Record<string, { sources: unknown[] }>),
        'mcp/bad': { sources: 'x', digest: 'd' },
        'mcp/worse': 'x',
        'mcp/numbers': { sources: ['/a', 3], digest: 'd' },
        'mcp/nodigest': { sources: [], digest: 4 },
      },
    }));
    should(offered).deepEqual(['instructions/claude-instructions']);
  });

  it('should read the profile each harness got, keeping only a name per known harness (P7)', async () => {
    should(
      await offeredWith(record => ({
        ...record,
        profile: 'default',
        profiles: { claude: 'claude-default', codex: 3, other: 'x' },
      })),
    ).deepEqual(['instructions/claude-instructions']);
    should(await offeredWith(record => ({ ...record, profile: 7, profiles: { codex: 1 } }))).deepEqual([
      'instructions/claude-instructions',
    ]);
    should(await offeredWith(record => ({ ...record, profiles: 'nope' }))).deepEqual([
      'instructions/claude-instructions',
    ]);
  });
});

describe('the clone.import executor merging settings key by key', () => {
  const MAIN_COPY = '/state/fleet/assets/components/instructions/main.md';
  const WARDEN = `# yaml-language-server: $schema=../schema/warden.json
# Mine: Jev stays off until I have read the bill.
enabled: true # keep on
layers:
  jev: false # off on purpose
  llm: false
intervalMinutes: 5
`;
  const withInterval = (text: string, minutes: number): string =>
    text.replace('intervalMinutes: 5', `intervalMinutes: ${String(minutes)}`);

  const asking = (
    verdicts: Partial<Record<'fleet' | 'warden', GrantRefusal>> = {},
    governed = true,
  ): CallerGovernance =>
    ({
      governed,
      decide: demand => {
        const refusal = verdicts[demand.capability as 'fleet' | 'warden'] ?? 'granted';
        return { allowed: refusal === 'granted', refusal };
      },
    }) as CallerGovernance;
  const AT_THE_MACHINE = asking({}, false);
  const REMOTE = asking({}, true);
  const WITHOUT_WARDEN = asking({ warden: 'not-granted' }, true);

  interface Spent {
    count: number;
  }
  const callerFor = (
    governance: CallerGovernance | undefined,
    extra: { freshStepUp?: boolean; agent?: boolean } = {},
    spent: Spent = { count: 0 },
  ): ExecutorCaller => ({
    governance,
    agent: extra.agent === true,
    claim: () => {
      if (extra.freshStepUp !== true) return false;
      spent.count += 1;
      return true;
    },
  });

  /** This machine's configuration files, in memory: what `PUT /v1/config/file` would read and write. */
  function files(initial: Record<string, string>) {
    const held = new Map(Object.entries(initial));
    const writes: { path: string; text: string; ifMatch: string; mayLoosen: boolean }[] = [];
    const etag = (path: string): string => (held.has(path) ? `etag:${Bun.hash(held.get(path) as string)}` : 'absent');
    const state = { pending: false, invalid: false };
    const port: CloneConfigFiles = {
      file: async path => ({ exists: held.has(path), text: held.get(path) ?? '', etag: etag(path) }),
      effective: async () => ({
        warden: DEFAULT_WARDEN_CONFIG,
        learning: {},
        voice: {},
      }),
      validate: async () =>
        state.invalid ? [{ severity: 'error' as const, message: 'caps.jevUsdPerDay: must be a number', line: 3 }] : [],
      write: async (path, text, ifMatch, mayLoosen) => {
        writes.push({ path, text, ifMatch, mayLoosen });
        if (ifMatch !== etag(path)) throw new ConfigWriteConflict(path);
        held.set(path, text);
        return { outcome: state.pending && !mayLoosen ? 'pending' : 'applied' };
      },
    };
    return { held, writes, port, state };
  }
  type Files = ReturnType<typeof files>;

  const sourceAt = async (content = 'Main.\n'): Promise<Record<string, unknown>> => {
    const source = world({
      catalog: { machineName: () => 'work-mac' },
      overrides: { daemonId: () => 'daemon-source' },
    });
    source.state.reading = configReading(SET_UP_MODEL(), 'r');
    source.state.assets[MAIN_DOCUMENT] = content;
    return (await source.service.exportBundle()) as unknown as Record<string, unknown>;
  };

  /** A target that already took its first copy from the source, with these configuration files. */
  const copied = async (own: Files, overrides: Partial<FleetSetupServiceDeps> = {}): Promise<World> => {
    const first = world({ overrides: { daemonId: () => 'daemon-target' } });
    const alongside = { kind: 'clone.import', mode: 'alongside', bundle: await sourceAt() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;
    await first.service.executors.clone.describe(alongside);
    await first.service.executors.clone.execute(alongside);
    const documents = first.applied[0]?.documents ?? [];
    const target = world({ overrides: { daemonId: () => 'daemon-target', configFiles: own.port, ...overrides } });
    target.state.reading = configReading(modelOfWrites(documents), 'r');
    for (const document of documents) target.state.assets[document.path] = document.content;
    target.state.emails = async () => [];
    return target;
  };

  const request = (bundle: unknown, extra: Record<string, unknown> = {}) =>
    ({ kind: 'clone.import', mode: 'update', bundle, ...extra }) as Extract<AccountChange, { kind: 'clone.import' }>;

  /** Review with the given settings, then apply with these decisions, as the catalogue's flow does. */
  async function apply(
    w: World,
    bundle: unknown,
    settings: { path: 'warden.yaml' | 'lessons.yaml' | 'voice.yaml' | 'controls'; text: string }[],
    settingsDecisions: Record<string, Record<string, 'take' | 'keep'>> | undefined,
    caller: ExecutorCaller | undefined,
  ): Promise<string> {
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, caller?.governance);
    const change = request(bundle, {
      reviewed: review.fingerprint,
      decisions: {},
      settings,
      ...(settingsDecisions === undefined ? {} : { settingsDecisions }),
    });
    await w.service.executors.clone.describe(change, caller);
    return await w.service.executors.clone.execute(change, caller);
  }

  /** The machine settings as the batch's `machine.yaml` says them. */
  const machineOf = (documents: readonly FleetDocumentWrite[]) => {
    const document = documents.find(candidate => candidate.path.endsWith('/machine.yaml'));
    // The reading writes a file only when it changed, so no file is a machine with nothing set.
    if (document === undefined) return {} as AccountModel['machine'];
    return (JSON.parse(document.content) as { machine: AccountModel['machine'] }).machine;
  };

  const recordOf = (w: World) =>
    parseCloneBase((w.applied.at(-1)?.documents ?? []).find(document => document.path === BASE_PATH)?.content);
  const settingsOf = (w: World, doc: string): Record<string, string> =>
    Object.values(recordOf(w).sources)[0]?.settings?.[doc as 'warden.yaml'] ?? {};

  it('should list the keys that differ, per file, and bind the review to them', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const items = await w.service.reviewClone({ bundle: bundle as never });
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
    should(review.settings).deepEqual([
      {
        path: 'warden.yaml',
        keys: [{ key: 'intervalMinutes', outcome: 'both', mine: '5', theirs: '10' }],
      },
    ]);
    // Bound: the same items with other settings is another review.
    should(review.fingerprint).not.equal(items.fingerprint);
    const other = await w.service.reviewClone(
      { bundle: bundle as never, settings: [{ path: 'warden.yaml', text: withInterval(WARDEN, 12) }] },
      REMOTE,
    );
    should(other.fingerprint).not.equal(review.fingerprint);
  });

  it('should refuse a both-changed key until it has a choice, writing nothing', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const refusal = await catalogRefusal(
      apply(w, bundle, settings, undefined, callerFor(REMOTE)),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('warden.yaml: intervalMinutes');
    should(own.writes).deepEqual([]);
    should(w.applied).deepEqual([]);
  });

  it('should write the merged file against the version it compared with, held for a remote caller and live at the machine', async () => {
    for (const [governance, mayLoosen] of [
      [REMOTE, false],
      [AT_THE_MACHINE, true],
    ] as const) {
      const own = files({ 'warden.yaml': WARDEN });
      const w = await copied(own);
      const bundle = await sourceAt();
      const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
      await apply(w, bundle, settings, { 'warden.yaml': { intervalMinutes: 'take' } }, callerFor(governance));
      should(own.writes).have.length(1);
      const [write] = own.writes;
      should(write?.mayLoosen).equal(mayLoosen);
      should(write?.ifMatch).equal(`etag:${String(Bun.hash(WARDEN))}`);
      // Exactly this machine's file with the one value changed: its comments and key order survive.
      should(write?.text).equal(withInterval(WARDEN, 10));
      // The record moves on in the copy's own batch: digests only, B := theirs.
      const digests = settingsOf(w, 'warden.yaml');
      should(Object.keys(digests).toSorted()).deepEqual(['enabled', 'intervalMinutes', 'layers.jev', 'layers.llm']);
      should(JSON.stringify(recordOf(w))).not.containEql('Jev stays off');
    }
  });

  it('should keep a key the person keeps, write nothing for it, and still file the source’s value as the base', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    await apply(w, bundle, settings, { 'warden.yaml': { intervalMinutes: 'keep' } }, callerFor(REMOTE));
    should(own.writes).deepEqual([]);
    should(own.held.get('warden.yaml')).equal(WARDEN);
    should(settingsOf(w, 'warden.yaml').intervalMinutes).equal(sha256Hex('10'));
    // Next time it is "changed here (kept)", not a conflict again.
    for (const document of w.applied[0]?.documents ?? []) w.state.assets[document.path] = document.content;
    const again = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
    should(again.settings[0]?.keys.map(key => [key.key, key.outcome])).deepEqual([['intervalMinutes', 'mine']]);
  });

  it('should take a key changed only on the source by default, with nothing for the person to decide', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    // First copy: the person keeps theirs, which files the source's 5 as the base.
    await apply(w, bundle, [{ path: 'warden.yaml', text: WARDEN }], undefined, callerFor(REMOTE));
    for (const document of w.applied[0]?.documents ?? []) w.state.assets[document.path] = document.content;
    w.applied.length = 0;
    // The source then changes the value.
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 20) }];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
    should(review.settings[0]?.keys).deepEqual([
      { key: 'intervalMinutes', outcome: 'theirs', choice: 'take', mine: '5', theirs: '20' },
    ]);
    await apply(w, bundle, settings, undefined, callerFor(REMOTE));
    should(own.writes.at(-1)?.text).equal(withInterval(WARDEN, 20));
  });

  it('should refuse a settings file the caller may not write, at review, at staging and at apply', async () => {
    const own = files({ 'warden.yaml': WARDEN, 'lessons.yaml': 'enabled: true\n' });
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [
      { path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) },
      { path: 'lessons.yaml' as const, text: 'enabled: false\n' },
    ];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, WITHOUT_WARDEN);
    should(review.settings.map(entry => [entry.path, entry.refused !== undefined, entry.keys.length])).deepEqual([
      ['warden.yaml', true, 0],
      ['lessons.yaml', false, 1],
    ]);
    should(review.settings[0]?.refused).containEql('may not change warden.yaml');
    const change = request(bundle, {
      reviewed: review.fingerprint,
      decisions: {},
      settings,
      settingsDecisions: { 'warden.yaml': { intervalMinutes: 'take' }, 'lessons.yaml': { enabled: 'take' } },
    });
    const staged = await catalogRefusal(
      w.service.executors.clone.describe(change, callerFor(WITHOUT_WARDEN)),
      'fleet_change_refused',
    );
    should(staged.message).containEql('may not change warden.yaml');
    await catalogRefusal(w.service.executors.clone.execute(change, callerFor(WITHOUT_WARDEN)), 'fleet_change_refused');
    // Not one file was written, not even the one this caller may write.
    should(own.writes).deepEqual([]);
    should(w.applied).deepEqual([]);
  });

  it('should refuse settings carried on a copy that is not a repeat copy, rather than ignore them', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const change = {
      kind: 'clone.import',
      mode: 'alongside',
      bundle,
      settings: [{ path: 'warden.yaml', text: withInterval(WARDEN, 10) }],
    } as unknown as Extract<AccountChange, { kind: 'clone.import' }>;
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(change, callerFor(REMOTE)),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('only when a copy is repeated');
    should(own.writes).deepEqual([]);
  });

  it('should leave the settings files on the source, writing nothing, when this machine has no way to read them', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own, { configText: undefined });
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];

    const review = await w.service.reviewClone({ bundle, settings }, REMOTE);

    should(review.settings).deepEqual([
      {
        path: 'warden.yaml',
        refused: 'Stays there: these settings are not copied yet. Set them here yourself.',
        keys: [],
      },
    ]);
    should(own.writes).deepEqual([]);
  });

  it('should say nothing of a settings file the source does not have', async () => {
    const w = await copied(files({ 'warden.yaml': WARDEN }), { configText: undefined });
    const settings = [
      { path: 'lessons.yaml' as const, text: '' },
      { path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) },
    ];

    const review = await w.service.reviewClone({ bundle: await sourceAt(), settings }, REMOTE);

    should(review.settings.map(document => document.path)).deepEqual(['warden.yaml']);
  });

  it('should refuse every settings file when the daemon cannot say what the caller may do', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, undefined);
    should(review.settings[0]?.refused).containEql('daemon bug');
    const change = request(bundle, { reviewed: review.fingerprint, decisions: {}, settings });
    await catalogRefusal(w.service.executors.clone.describe(change), 'fleet_change_refused');
    should(own.writes).deepEqual([]);
  });

  it('should let a device that needs a passkey stage the copy, and refuse the apply until it has one', async () => {
    const needsPasskey = asking({ warden: 'step-up-required' }, true);
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, needsPasskey);
    should(review.settings[0]?.refused).be.undefined();
    const change = request(bundle, {
      reviewed: review.fingerprint,
      decisions: {},
      settings,
      settingsDecisions: { 'warden.yaml': { intervalMinutes: 'take' } },
    });
    await w.service.executors.clone.describe(change, callerFor(needsPasskey));
    const refusal = await catalogRefusal(
      w.service.executors.clone.execute(change, callerFor(needsPasskey)),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('needs a passkey');
    should(own.writes).deepEqual([]);
  });

  it('should refuse an apply whose file moved after the review', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
    own.held.set('warden.yaml', withInterval(WARDEN, 7));
    const change = request(bundle, {
      reviewed: review.fingerprint,
      decisions: {},
      settings,
      settingsDecisions: { 'warden.yaml': { intervalMinutes: 'take' } },
    });
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(change, callerFor(REMOTE)),
      'fleet_change_refused',
    );
    should(refusal.message).equal('Something changed since you reviewed. Review again.');
    should(own.writes).deepEqual([]);
  });

  it('should refuse a merged file that would not check, before anything is written', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    own.state.invalid = true;
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const refusal = await catalogRefusal(
      apply(w, bundle, settings, { 'warden.yaml': { intervalMinutes: 'take' } }, callerFor(REMOTE)),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('line 3: caps.jevUsdPerDay: must be a number');
    should(own.writes).deepEqual([]);
    should(w.applied).deepEqual([]);
  });

  it('should say a held write was held, and still record it', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    own.state.pending = true;
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const summary = await apply(w, bundle, settings, { 'warden.yaml': { intervalMinutes: 'take' } }, callerFor(REMOTE));
    should(summary).containEql('1 settings file held until you confirm it');
    should(settingsOf(w, 'warden.yaml').intervalMinutes).equal(sha256Hex('10'));
  });

  it('R2-M1 says a settings file that landed is on disk when the fleet then fails, and claims none that was held', async () => {
    const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
    const take = { 'warden.yaml': { intervalMinutes: 'take' as const } };

    const own = files({ 'warden.yaml': WARDEN });
    const landed = await copied(own);
    const bundle = await sourceAt();
    landed.state.apply = async () => {
      throw new Error('another fleet apply holds the claim');
    };
    const refusal = await catalogRefusal(
      apply(landed, bundle, settings, take, callerFor(REMOTE)),
      'fleet_change_failed',
    );
    should(refusal.message).startWith('another fleet apply holds the claim');
    should(refusal.message).containEql('warden.yaml was made first and is NOT rolled back with the fleet');
    should(refusal.message).not.containEql('half-changed');

    // A write the owner's judge HELD did not land: the sentence claims nothing about it.
    const ownHeld = files({ 'warden.yaml': WARDEN });
    ownHeld.state.pending = true;
    const held = await copied(ownHeld);
    held.state.apply = async () => {
      throw new Error('another fleet apply holds the claim');
    };
    const heldRefusal = await catalogRefusal(
      apply(held, bundle, settings, take, callerFor(REMOTE)),
      'fleet_change_failed',
    );
    should(heldRefusal.message).equal('another fleet apply holds the claim');
  });

  it('should add a file this machine does not have as the source wrote it', async () => {
    const own = files({});
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [{ path: 'voice.yaml' as const, text: 'postProcessing:\n  provider: off\n' }];
    const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
    should(review.settings[0]).containEql({ path: 'voice.yaml', isNew: true });
    await apply(w, bundle, settings, undefined, callerFor(REMOTE));
    should(own.writes).have.length(1);
    should(own.writes[0]).containEql({ path: 'voice.yaml', ifMatch: 'absent', text: settings[0]?.text });
  });

  it('should say the first settings file is on disk when a later one is refused, and not roll it back', async () => {
    const own = files({});
    const write = own.port.write;
    let calls = 0;
    own.port.write = async (path, body, ifMatch, mayLoosen) => {
      calls += 1;
      if (calls === 2) throw new ConfigWriteConflict(path);
      return await write(path, body, ifMatch, mayLoosen);
    };
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [
      { path: 'lessons.yaml' as const, text: 'enabled: false\n' },
      { path: 'voice.yaml' as const, text: 'postProcessing:\n  provider: off\n' },
    ];

    const refusal = await catalogRefusal(
      apply(w, bundle, settings, undefined, callerFor(REMOTE)),
      'fleet_change_stale',
    );

    should(refusal.message).containEql('changed on this machine after it was reviewed');
    should(refusal.message).containEql('was made first and is NOT rolled back with the fleet');
    should(w.applied).deepEqual([]);
  });

  it('E3 answers a DISK ERROR on the second of three settings files with the landed and not-landed lists, not a bare 500', async () => {
    const own = files({});
    const write = own.port.write;
    own.port.write = async (path, body, ifMatch, mayLoosen) => {
      if (path === 'voice.yaml') throw new Error('no space left on device');
      return await write(path, body, ifMatch, mayLoosen);
    };
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [
      { path: 'lessons.yaml' as const, text: 'enabled: false\n' },
      { path: 'voice.yaml' as const, text: 'postProcessing:\n  provider: off\n' },
      { path: 'warden.yaml' as const, text: WARDEN },
    ];

    const failure = await catalogRefusal(
      apply(w, bundle, settings, undefined, callerFor(REMOTE)),
      'fleet_change_failed',
    );

    should(own.writes.map(entry => entry.path)).deepEqual(['lessons.yaml']);
    should(failure.extra).deepEqual({
      landed: ['lessons.yaml'],
      notLanded: ['voice.yaml', 'warden.yaml', 'the runtimes and fleet files'],
    });
    should(failure.message).containEql('no space left on device');
    should(failure.message).containEql(
      'Part of this change was applied: lessons.yaml. The rest was not: voice.yaml, warden.yaml, the runtimes and fleet files.',
    );
  });

  describe('E3 names every kind of write an import made before it stopped', () => {
    const stopped = (error: unknown): ApiError => {
      should(error).be.instanceOf(ApiError);
      return error as ApiError;
    };
    const listed = (error: ApiError, list: 'landed' | 'notLanded'): string[] => {
      const words = error.extra?.[list];
      return Array.isArray(words) ? words.map(String) : [];
    };
    const cut = (): never => {
      throw new ApiError(499, 'the request ended', 'request_aborted');
    };

    it('a key in the secret store, when the request ends right after it', async () => {
      const w = world();
      let ended = false;
      w.state.putSecret = async () => {
        ended = true;
      };
      const caller: ExecutorCaller = { ...MACHINE, live: () => (ended ? cut() : undefined) };
      const change = IMPORT();
      await w.service.executors.setup.describe(change, MACHINE);

      const aborted = stopped(await thrown(w.service.executors.setup.execute(change, caller)));

      should(aborted.code).equal('request_aborted');
      should(listed(aborted, 'landed')[0]).startWith('secret-store key ');
      should(aborted.extra?.notLanded).containEql('the runtimes and fleet files');
      should(aborted.message).containEql('Part of this change was applied: secret-store key ');
    });

    it('a login it created, when the request ends right after it', async () => {
      const changes = fakeLoginChanges();
      let ended = false;
      const w = world({
        catalog: {
          loginChanges: {
            ...changes,
            apply: async id => {
              const answer = await changes.apply(id);
              ended = true;
              return answer;
            },
          },
        },
      });
      w.state.emails = async () => [];
      const caller: ExecutorCaller = { ...MACHINE, live: () => (ended ? cut() : undefined) };
      const change = IMPORT();
      await w.service.executors.setup.describe(change, MACHINE);

      const aborted = stopped(await thrown(w.service.executors.setup.execute(change, caller)));

      should(listed(aborted, 'landed').some(word => word.startsWith('login '))).be.true();
      should(aborted.extra?.notLanded).containEql('the runtimes and fleet files');
    });

    it('nothing at all, when it stopped before any write (no lists, the answer as it was)', async () => {
      const w = world();
      const caller: ExecutorCaller = { ...MACHINE, live: cut };
      const change = IMPORT();
      await w.service.executors.setup.describe(change, MACHINE);

      const aborted = stopped(await thrown(w.service.executors.setup.execute(change, caller)));

      should(aborted.extra).be.undefined();
      should(aborted.message).equal('the request ended');
    });
  });

  it('E3 answers a request that ended after the first of three settings files with exactly that file, not a bare 499', async () => {
    const own = files({});
    const write = own.port.write;
    const controller = new AbortController();
    own.port.write = async (path, body, ifMatch, mayLoosen) => {
      const answer = await write(path, body, ifMatch, mayLoosen);
      controller.abort(); // the request ends right after the first file landed
      return answer;
    };
    const w = await copied(own);
    const bundle = await sourceAt();
    const settings = [
      { path: 'lessons.yaml' as const, text: 'enabled: false\n' },
      { path: 'voice.yaml' as const, text: 'postProcessing:\n  provider: off\n' },
      { path: 'warden.yaml' as const, text: WARDEN },
    ];
    const caller: ExecutorCaller = {
      ...callerFor(REMOTE),
      live: () => assertRequestLiveBetweenWrites({ signal: controller.signal }),
    };

    const error = await thrown(apply(w, bundle, settings, undefined, caller));

    should(error).be.instanceOf(ApiError);
    const aborted = error as ApiError;
    should(aborted.status).equal(499);
    should(aborted.code).equal('request_aborted');
    should(own.writes.map(entry => entry.path)).deepEqual(['lessons.yaml']);
    should(aborted.extra).deepEqual({
      landed: ['lessons.yaml'],
      notLanded: ['voice.yaml', 'warden.yaml', 'the runtimes and fleet files'],
    });
    should(aborted.message).containEql(
      'Part of this change was applied: lessons.yaml. The rest was not: voice.yaml, warden.yaml, the runtimes and fleet files.',
    );
    should(w.applied).deepEqual([]);
  });

  it('should materialise a component that carries its own text or document, without reading a file for it', async () => {
    const own = files({});
    const w = await copied(own);
    const base = SET_UP_MODEL();
    w.state.reading = configReading(
      parseAccountModel({
        ...base,
        components: {
          ...base.components,
          instructions: { ...base.components.instructions, note: { text: 'Inline note.' } },
          settings: { guard: { harness: 'claude', document: { permissions: { allow: ['Read'] } } } },
          hooks: { audit: { harness: 'claude', document: { hooks: {} } } },
        },
        profiles: { default: { layers: ['instructions/main', 'instructions/note', 'settings/guard', 'hooks/audit'] } },
      } as never),
      'r',
    );
    const bundle = await sourceAt();

    await apply(w, bundle, [], undefined, callerFor(REMOTE));

    const written = JSON.stringify(w.applied[0]?.plan);
    should(written).containEql('Inline note.');
    should(written).containEql('permissions');
  });

  it('should copy the rest and name each settings document as staying, when this machine merges none', async () => {
    const w = world();
    w.state.reading = configReading(SET_UP_MODEL(), 'r');
    const bundle = await sourceAt();
    const review = await w.service.reviewClone({
      bundle: bundle as never,
      settings: [
        { path: 'warden.yaml', text: WARDEN },
        { path: 'controls', text: '{}' },
      ],
    });
    should(review.settings.map(entry => [entry.path, entry.refused !== undefined, entry.keys.length])).deepEqual([
      ['warden.yaml', true, 0],
      ['controls', true, 0],
    ]);
    should(review.items.length).be.above(0);
  });

  describe('a write that fails between the review and the write', () => {
    /** A target whose file port fails the write with this error, as a file that moved or broke in that instant would. */
    async function failing(error: Error) {
      const own = files({ 'warden.yaml': WARDEN });
      own.port.write = async () => {
        throw error;
      };
      return { own, w: await copied(own) };
    }
    const take = { 'warden.yaml': { intervalMinutes: 'take' as const } };
    const interval = () => [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];

    it('should refuse as stale when the file moved, changing nothing else', async () => {
      const { w } = await failing(new ConfigWriteConflict('warden.yaml'));
      const refusal = await catalogRefusal(
        apply(w, await sourceAt(), interval(), take, callerFor(REMOTE)),
        'fleet_change_stale',
      );
      should(refusal.message).containEql('warden.yaml changed on this machine after it was reviewed');
      should(w.applied).deepEqual([]);
    });

    it('should refuse naming the file when the write finds it does not check', async () => {
      const { w } = await failing(new ConfigWriteInvalid('intervalMinutes is wrong'));
      const refusal = await catalogRefusal(
        apply(w, await sourceAt(), interval(), take, callerFor(REMOTE)),
        'fleet_change_refused',
      );
      should(refusal.message).containEql('warden.yaml would not check on this machine, so it was not written');
      should(refusal.message).containEql('intervalMinutes is wrong');
      should(w.applied).deepEqual([]);
    });

    it('should let any other failure through as it is', async () => {
      const broken = new Error('disk full');
      const { w } = await failing(broken);
      should(await thrown(apply(w, await sourceAt(), interval(), take, callerFor(REMOTE)))).equal(broken);
      should(w.applied).deepEqual([]);
    });
  });

  describe('what the confirm card says of a loosening', () => {
    const loosening = [{ path: 'warden.yaml' as const, text: WARDEN.replace('jev: false', 'jev: true') }];
    const describing = async (caller: ExecutorCaller): Promise<string> => {
      const w = await copied(files({ 'warden.yaml': WARDEN }));
      const bundle = await sourceAt();
      const review = await w.service.reviewClone({ bundle: bundle as never, settings: loosening }, caller.governance);
      const change = request(bundle, {
        reviewed: review.fingerprint,
        decisions: {},
        settings: loosening,
        settingsDecisions: { 'warden.yaml': { 'layers.jev': 'take' } },
      });
      return await w.service.executors.clone.describe(change, caller);
    };

    it('should say a device away from the machine writes it but holds it until confirmed', async () => {
      should(await describing(callerFor(REMOTE))).containEql(
        'warden.yaml would loosen what studio may spend or do; it is written but held until you confirm it.',
      );
    });

    it('should say at the machine it takes effect now', async () => {
      should(await describing(callerFor(AT_THE_MACHINE))).containEql('you are at the machine, so it takes effect now.');
    });
  });

  it('should refuse settings decisions when no settings were sent', async () => {
    const w = await copied(files({ 'warden.yaml': WARDEN }));
    const bundle = await sourceAt();
    const review = await w.service.reviewClone({ bundle: bundle as never });
    const change = request(bundle, {
      reviewed: review.fingerprint,
      decisions: {},
      settingsDecisions: { 'warden.yaml': { intervalMinutes: 'take' } },
    });
    const refusal = await catalogRefusal(
      w.service.executors.clone.describe(change, callerFor(REMOTE)),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('Settings were decided, but no settings were sent');
  });

  describe('review findings on the merge', () => {
    const SIGNED_IN_SECRETS = { CLAUDE_TOKEN: 'sk-ant-oat01-fixture-not-real', JEV_API_KEY: 'jev-fixture-not-real' };
    /** The fixture secret store as bytes, to prove a settings merge leaves a signed-in login's secrets alone (§14.4). */
    const secretBytes = (w: World): string => JSON.stringify([...w.secrets].toSorted());
    const writesLogins = (w: World): boolean =>
      w.applied.some(batch => batch.documents.some(document => document.path.includes('/logins/')));
    const EMPTIED = WARDEN.replace(/layers:\n {2}jev: false # off on purpose\n {2}llm: false\n/u, 'layers: {}\n');

    it('should list an emptied mapping as ONE row and keep the children unless the person takes it', async () => {
      const own = files({ 'warden.yaml': WARDEN });
      const w = await copied(own);
      for (const [name, value] of Object.entries(SIGNED_IN_SECRETS)) w.secrets.set(name, value);
      const before = secretBytes(w);
      const bundle = await sourceAt();
      const settings = [{ path: 'warden.yaml' as const, text: EMPTIED }];
      const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
      should(review.settings[0]?.keys.map(key => [key.key, key.outcome])).deepEqual([['layers', 'both']]);
      // Nothing chosen for it: the apply is refused until the person decides.
      await catalogRefusal(apply(w, bundle, settings, undefined, callerFor(REMOTE)), 'fleet_change_refused');
      await apply(w, bundle, settings, { 'warden.yaml': { layers: 'keep' } }, callerFor(REMOTE));
      should(own.writes).deepEqual([]);
      should(own.held.get('warden.yaml')).equal(WARDEN);
      await apply(w, bundle, settings, { 'warden.yaml': { layers: 'take' } }, callerFor(AT_THE_MACHINE));
      should(own.writes).have.length(1);
      should(own.held.get('warden.yaml')).containEql('layers: {}');
      // §14.4: a signed-in login and its secrets are byte-identical across the keep and the take.
      should(secretBytes(w)).equal(before);
      should(writesLogins(w)).equal(false);
    });

    it('should refuse a configuration file of THIS machine that holds a raw secret, and show and record none of it', async () => {
      const token = 'sk-ant-api03-EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';
      const own = files({ 'warden.yaml': `${WARDEN}investigation:\n  token: ${token}\n` });
      const w = await copied(own);
      for (const [name, value] of Object.entries(SIGNED_IN_SECRETS)) w.secrets.set(name, value);
      const before = secretBytes(w);
      const bundle = await sourceAt();
      const settings = [{ path: 'warden.yaml' as const, text: withInterval(WARDEN, 10) }];
      const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
      should(review.settings[0]?.refused).containEql('Your warden.yaml');
      should(review.settings[0]?.keys).deepEqual([]);
      should(JSON.stringify(review)).not.containEql(token);
      should(JSON.stringify(review)).not.containEql(sha256Hex(token));
      const refusal = await catalogRefusal(
        apply(w, bundle, settings, undefined, callerFor(REMOTE)),
        'fleet_change_refused',
      );
      should(refusal.message).not.containEql(token);
      should(own.writes).deepEqual([]);
      should(own.held.get('warden.yaml')).containEql(token);
      should(secretBytes(w)).equal(before);
      should(w.applied).deepEqual([]);
    });
  });

  describe('the controls', () => {
    const controls = (patch: object) => [
      {
        path: 'controls' as const,
        text: JSON.stringify({ agentControl: { files: true }, ...patch }),
      },
    ];

    it('should write the switches taken to limits.yaml, the file that holds them, and keep the rest of it', async () => {
      const own = files({ 'limits.yaml': '# mine\nagentControl:\n  terminals: false\n' });
      const w = await copied(own);
      const bundle = await sourceAt();
      const settings = controls({ agentControl: { files: false, browsers: false } });
      const review = await w.service.reviewClone({ bundle: bundle as never, settings }, REMOTE);
      const keys = Object.fromEntries(review.settings[0]?.keys.map(key => [key.key, key.outcome]) ?? []);
      should(keys).deepEqual({
        'agentControl.browsers': 'both',
        'agentControl.files': 'both',
      });
      await apply(
        w,
        bundle,
        settings,
        { controls: { 'agentControl.files': 'take', 'agentControl.browsers': 'keep' } },
        callerFor(REMOTE),
      );
      // Runtimes holds no copy of the switches: the model carries none, and the file the owner keeps them in says it.
      should(machineOf(w.applied[0]?.documents ?? [])).not.have.property('agentControl');
      should(own.writes.map(write => write.path)).deepEqual(['limits.yaml']);
      should(own.held.get('limits.yaml')).equal('# mine\nagentControl:\n  terminals: false\n  files: false\n');
      should(Object.keys(settingsOf(w, 'controls')).toSorted()).containEql('agentControl.files');
    });

    it('should write nothing to limits.yaml when every switch is kept as it is here', async () => {
      const own = files({});
      const w = await copied(own);
      await apply(
        w,
        await sourceAt(),
        controls({ agentControl: { files: false } }),
        { controls: { 'agentControl.files': 'keep' } },
        callerFor(REMOTE),
      );
      should(own.writes).deepEqual([]);
    });

    it('should hold a widening from a remote device for the owner, and write it at once at the machine', async () => {
      const settings = controls({ agentControl: { pageScripts: true } });
      const decisions = { controls: { 'agentControl.pageScripts': 'take' as const } };
      const remote = files({});
      remote.state.pending = true;
      const held = await copied(remote);
      const outcome = await apply(held, await sourceAt(), settings, decisions, callerFor(REMOTE));
      should(remote.writes.map(write => [write.path, write.mayLoosen])).deepEqual([['limits.yaml', false]]);
      should(remote.writes[0]?.text).containEql('pageScripts: true');
      should(outcome).containEql('held until you confirm');
      const here = files({});
      const local = await copied(here);
      await apply(local, await sourceAt(), settings, decisions, callerFor(AT_THE_MACHINE));
      should(here.writes.map(write => [write.path, write.mayLoosen])).deepEqual([['limits.yaml', true]]);
    });

    it('should never let a ferret widen what agents may control by copying', async () => {
      const own = files({});
      const w = await copied(own);
      const settings = controls({ agentControl: { pageScripts: true } });
      const thrownError = await thrown(
        apply(
          w,
          await sourceAt(),
          settings,
          { controls: { 'agentControl.pageScripts': 'take' } },
          callerFor(AT_THE_MACHINE, { agent: true }),
        ),
      );
      should(String((thrownError as { code?: unknown }).code)).equal('owner_only');
      should(own.writes).deepEqual([]);
      should(w.applied).deepEqual([]);
    });

    it('should refuse the controls when limits.yaml cannot be read, and write nothing', async () => {
      const own = files({ 'limits.yaml': 'agentControl: nope\n' });
      const w = await copied(own);
      const refusal = await w.service
        .reviewClone({ bundle: (await sourceAt()) as never, settings: controls({}) }, REMOTE)
        .catch((error: unknown) => error);
      should(String((refusal as Error).message)).containEql('limits.yaml on this machine has a problem');
      should(own.writes).deepEqual([]);
    });

    it('should refuse to widen what agents may control when the daemon cannot say what the caller may do', async () => {
      const w = await copied(files({}));
      const settings = controls({ agentControl: { pageScripts: true } });
      const refusal = await catalogRefusal(
        apply(
          w,
          await sourceAt(),
          settings,
          { controls: { 'agentControl.pageScripts': 'take' } },
          callerFor(undefined),
        ),
        'fleet_change_refused',
      );
      should(refusal.message).containEql('could not check whether this caller may change limits.yaml');
      should(w.applied).deepEqual([]);
    });

    /** The app's settings-only update: every item the review lists is left to the fleet copy (new ones skipped). */
    async function settingsOnlyUpdate(
      w: World,
      bundle: unknown,
      settings: { path: 'controls'; text: string }[],
      choice: 'take' | 'keep',
    ): Promise<string> {
      const review = await w.service.reviewClone({ bundle: bundle as never, settings }, undefined);
      const change = request(bundle, {
        reviewed: review.fingerprint,
        decisions: Object.fromEntries(review.items.map(item => [item.ref, item.outcome === 'new' ? 'skip' : 'keep'])),
        settings,
        settingsDecisions: { controls: { defaultRuntime: choice } },
      });
      const caller = callerFor(AT_THE_MACHINE);
      await w.service.executors.clone.describe(change, caller);
      return await w.service.executors.clone.execute(change, caller);
    }

    it('should follow the runtime to its new name when it clashes with one already here', async () => {
      const w = await copied(files({}));
      const bundle = await sourceAt();
      await settingsOnlyUpdate(w, bundle, controls({ defaultRuntime: 'claude-default' }), 'keep');
      const copy = {
        kind: 'clone.import',
        mode: 'alongside',
        bundle,
        defaultRuntime: 'claude-default',
      } as Extract<AccountChange, { kind: 'clone.import' }>;
      await w.service.executors.clone.describe(copy);
      await w.service.executors.clone.execute(copy);
      should(machineOf(w.applied.at(-1)?.documents ?? []).defaultRuntime).equal('claude-default-2');
    });

    it('should take a first copy: the settings-only update leaves the default to the fleet copy, which then sets it', async () => {
      const own = files({});
      const first = world({ overrides: { daemonId: () => 'daemon-target', configFiles: own.port } });
      first.state.emails = async () => [];
      const bundle = await sourceAt();
      const settings = controls({ defaultRuntime: 'claude-default' });
      const settingsOnly = (choice: 'take' | 'keep') => settingsOnlyUpdate(first, bundle, settings, choice);
      // Taking the default now would name a runtime this machine does not have yet: the model is refused.
      const refusal = await catalogRefusal(settingsOnly('take'), 'fleet_change_refused');
      should(refusal.message).containEql('setup it cannot read');
      // Kept for the picker, as the app sends it while it copies the fleet: the update goes through.
      await settingsOnly('keep');
      should(machineOf(first.applied[0]?.documents ?? []).defaultRuntime).be.undefined();
      // The fleet copy that follows brings the runtime and sets the default beside it.
      const copy = {
        kind: 'clone.import',
        mode: 'alongside',
        bundle,
        defaultRuntime: 'claude-default',
      } as Extract<AccountChange, { kind: 'clone.import' }>;
      await first.service.executors.clone.describe(copy);
      await first.service.executors.clone.execute(copy);
      should(machineOf(first.applied.at(-1)?.documents ?? []).defaultRuntime).equal('claude-default');
    });

    it('should refuse controls that would leave the machine with a setup it cannot read', async () => {
      const w = await copied(files({}));
      const settings = controls({ defaultRuntime: 'no-such-runtime' });
      const refusal = await catalogRefusal(
        apply(w, await sourceAt(), settings, { controls: { defaultRuntime: 'take' } }, callerFor(AT_THE_MACHINE)),
        'fleet_change_refused',
      );
      should(refusal.message).containEql('would leave studio with a setup it cannot read');
      should(w.applied).deepEqual([]);
    });

    it('should not ask at the machine, and never let a ferret widen', async () => {
      const own = files({});
      const w = await copied(own);
      const bundle = await sourceAt();
      const settings = controls({ agentControl: { pageScripts: true } });
      const decisions = { controls: { 'agentControl.pageScripts': 'take' as const } };
      await apply(w, bundle, settings, decisions, callerFor(AT_THE_MACHINE));
      should(w.applied).have.length(1);
      const ferret = await copied(files({}));
      const refused = await thrown(
        apply(ferret, bundle, settings, decisions, callerFor(AT_THE_MACHINE, { agent: true })),
      );
      should((refused as { status?: number }).status).equal(403);
      should(ferret.applied).deepEqual([]);
    });
  });

  it('should leave every login, sign-in and secret byte-identical, taking a setting or keeping it (account-model §14.4)', async () => {
    for (const choice of ['take', 'keep'] as const) {
      // Arrange: a signed-in login and a stored secret, and a warden file that names that secret.
      const text = `${WARDEN}investigation:\n  note: \${secret:JEV_API_KEY}\n`;
      const own = files({ 'warden.yaml': text });
      const w = await copied(own);
      w.secrets.set('JEV_API_KEY', 'sk-do-not-touch');
      const loginsBefore = JSON.stringify(w.state.reading.model.credentials);
      const bundle = await sourceAt();
      const settings = [
        { path: 'warden.yaml' as const, text: withInterval(text, 10) },
        { path: 'controls' as const, text: JSON.stringify({ agentControl: { files: false } }) },
      ];

      // Act
      await apply(
        w,
        bundle,
        settings,
        { 'warden.yaml': { intervalMinutes: choice }, controls: { 'agentControl.files': choice } },
        callerFor(AT_THE_MACHINE),
      );

      // Assert: the secret store, the logins and every credential document are exactly as they were.
      should([...w.secrets]).deepEqual([['JEV_API_KEY', 'sk-do-not-touch']]);
      const written = w.applied[0]?.documents ?? [];
      should(JSON.stringify(w.state.reading.model.credentials)).equal(loginsBefore);
      should(written.map(document => document.path).filter(path => /credential|\/logins\//u.test(path))).deepEqual([]);
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
      // (limits.yaml, where the controls taken go, names no secret.)
      for (const write of own.writes.filter(write => write.path === 'warden.yaml'))
        should(write.text).containEql('${secret:JEV_API_KEY}');
      should(configTextOf(written)).not.containEql('sk-do-not-touch');
    }
  });

  it('should not touch the clone’s own items when only settings are decided', async () => {
    const own = files({ 'warden.yaml': WARDEN });
    const w = await copied(own);
    const bundle = await sourceAt();
    await apply(
      w,
      bundle,
      [{ path: 'warden.yaml', text: withInterval(WARDEN, 10) }],
      { 'warden.yaml': { intervalMinutes: 'take' } },
      callerFor(REMOTE),
    );
    should((w.applied[0]?.documents ?? []).find(document => document.path === MAIN_COPY)).be.undefined();
  });
});

describe('API keys newer on the source', () => {
  const SOURCE = 'daemon-source';
  const KEY_API = 'cccccccccccccccccccccccccc';
  const T0 = '2026-10-01T08:00:00.000Z' as Instant;
  const T1 = '2026-10-10T08:00:00.000Z' as Instant;
  const T2 = '2026-10-20T08:00:00.000Z' as Instant;
  const T3 = '2026-10-25T08:00:00.000Z' as Instant;
  const FAKE_VALUE = 'sk-live-0123456789abcdef';
  const OTHER_VALUE = 'correct-horse-battery-staple';

  /** A bundle whose one API-key login names GLM_API_KEY, from a source whose id the browser verified. */
  const bundle = (): Record<string, unknown> =>
    CloneBundleSchema.parse({
      format: 'ferretry-clone',
      version: 1,
      daemon: SOURCE,
      keys: { 'login/glm': KEY_API },
      machine: 'source',
      exportedAt: '2026-10-13T07:00:00.000Z',
      credentials: [
        {
          id: 'glm',
          harness: 'claude-code',
          store: 'environment',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
          env: { ANTHROPIC_AUTH_TOKEN: '${secret:GLM_API_KEY}' },
        },
      ],
      components: {},
      profiles: { default: { layers: [] } },
      runtimes: { agent: { credential: 'glm', profile: 'default' } },
      files: [],
      notCopied: [],
    }) as unknown as Record<string, unknown>;

  const recordOf = (keys?: Record<string, { sourceUpdatedAt: string; targetUpdatedAt: string }>) =>
    serializeCloneBase({
      version: 1,
      sources: {
        [SOURCE]: {
          name: 'Studio Mac',
          verified: 'browser',
          lastCopiedAt: T0,
          items: { [KEY_API]: { kind: 'login', sourceName: 'glm', digest: 'f'.repeat(64), bytes: 1, login: 'glm' } },
          ...(keys === undefined ? {} : { keys }),
        },
      },
    });

  /**
   * A target that holds these keys (with these `updatedAt`s; `created` says when a key was made, else it was
   * never edited) and already has a record of the source.
   */
  const target = (
    held: Record<string, string>,
    keys?: Parameters<typeof recordOf>[0],
    created: Record<string, string> = {},
  ): World => {
    const w = world({ overrides: { daemonId: () => 'daemon-target' } });
    for (const [name, at] of Object.entries(held)) {
      w.secrets.set(name, name === 'GLM_API_KEY' ? FAKE_VALUE : OTHER_VALUE);
      w.state.secretUpdatedAt[name] = at;
      const madeAt = created[name];
      if (madeAt !== undefined) w.state.secretCreatedAt[name] = madeAt;
    }
    w.state.assets[BASE_PATH] = recordOf(keys);
    return w;
  };
  const review = async (w: World, sourceSecrets: { name: string; updatedAt: Instant }[] | undefined) =>
    await w.service.reviewClone({
      bundle: bundle(),
      source: { daemonId: SOURCE },
      ...(sourceSecrets === undefined ? {} : { sourceSecrets }),
    });

  it('should call a key the bundle names, that the source holds and this machine does not, missing', async () => {
    const answer = await review(target({}), [{ name: 'GLM_API_KEY', updatedAt: T1 }]);
    should(answer.keys).deepEqual([{ name: 'GLM_API_KEY', outcome: 'missing' }]);
  });

  it('should call it newer when the source changed it since the last copy and this machine did not', async () => {
    const w = target({ GLM_API_KEY: T1 }, { GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T1 } });
    should((await review(w, [{ name: 'GLM_API_KEY', updatedAt: T2 }])).keys).deepEqual([
      { name: 'GLM_API_KEY', outcome: 'newer' },
    ]);
  });

  it('should call it both when this machine changed it too, and same when the source did not', async () => {
    const w = target({ GLM_API_KEY: T2 }, { GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T1 } });
    should((await review(w, [{ name: 'GLM_API_KEY', updatedAt: T2 }])).keys).deepEqual([
      { name: 'GLM_API_KEY', outcome: 'both' },
    ]);
    should((await review(w, [{ name: 'GLM_API_KEY', updatedAt: T1 }])).keys).deepEqual([
      { name: 'GLM_API_KEY', outcome: 'same' },
    ]);
  });

  it('should answer no keys when the caller gave no list from the source, and never name a sign-in', async () => {
    const w = target({ GLM_API_KEY: T1 }, { GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T1 } });
    should((await review(w, undefined)).keys).deepEqual([]);
    const signIn = mcpOAuthSecretNames('linear', 'https://mcp.example.com/mcp').access;
    const answer = await review(w, [
      { name: signIn, updatedAt: T2 },
      { name: 'GLM_API_KEY', updatedAt: T1 },
    ]);
    should(answer.keys.map(key => key.name)).deepEqual(['GLM_API_KEY']);
  });

  it('should read no value, change nothing and answer no value or digest of one', async () => {
    const w = target({ GLM_API_KEY: T1, OTHER_KEY: T1 }, { GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T1 } });
    const before = recordOf({ GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T1 } });
    const answer = await review(w, [{ name: 'GLM_API_KEY', updatedAt: T2 }]);
    const text = JSON.stringify(answer);
    should(text).not.containEql(FAKE_VALUE);
    should(text).not.containEql(OTHER_VALUE);
    should(w.state.baseWrites).deepEqual([]);
    should(w.state.assets[BASE_PATH]).equal(before);
  });

  describe('recording the timestamps once the sealed copy has landed', () => {
    const name = CloneableSecretNameSchema.parse('GLM_API_KEY');
    const other = CloneableSecretNameSchema.parse('OTHER_KEY');

    it("should record the source's instant and the instant the copy filed the key", async () => {
      // Arrange — the key was made by the copy at T2 and has not been edited since
      const w = target({ GLM_API_KEY: T2 });

      // Act
      const answer = await w.service.recordCloneKeys({
        source: { daemonId: SOURCE },
        filedAt: T2,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });

      // Assert
      should(answer).deepEqual({ recorded: 1 });
      const written = parseCloneBase(w.state.baseWrites[0]);
      should(written.sources[SOURCE]?.keys).deepEqual({ GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T2 } });
      should(w.state.baseWrites[0]).not.containEql(FAKE_VALUE);
      // The rest of the record is exactly as it was.
      should(written.sources[SOURCE]?.items).deepEqual(parseCloneBase(recordOf()).sources[SOURCE]?.items);
    });

    it('should still read a key the person edited after the copy as changed here, when the record is made late', async () => {
      // Arrange — filed at T1, edited by the person at T2, and only THEN reported; the source moves on to T3
      const w = target({ GLM_API_KEY: T2 }, undefined, { GLM_API_KEY: T1 });

      // Act
      const answer = await w.service.recordCloneKeys({
        source: { daemonId: SOURCE },
        filedAt: T1,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });

      // Assert — the baseline is the copy's instant (T1), never the edit's (T2): the next review says both
      should(answer).deepEqual({ recorded: 1 });
      should(parseCloneBase(w.state.baseWrites[0]).sources[SOURCE]?.keys).deepEqual({
        GLM_API_KEY: { sourceUpdatedAt: T1, targetUpdatedAt: T1 },
      });
      should((await review(w, [{ name: 'GLM_API_KEY', updatedAt: T3 }])).keys).deepEqual([
        { name: 'GLM_API_KEY', outcome: 'both' },
      ]);
    });

    it('should leave a key unrecorded when it was not made at the instant the copy says, rather than guess', async () => {
      // Arrange — the person deleted the key and made it again at T2; the copy said it filed at T1
      const w = target({ GLM_API_KEY: T2 }, undefined, { GLM_API_KEY: T2 });

      // Act
      const answer = await w.service.recordCloneKeys({
        source: { daemonId: SOURCE },
        filedAt: T1,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });

      // Assert
      should(answer).deepEqual({ recorded: 0 });
      should(w.state.baseWrites).deepEqual([]);
    });

    it('should skip a key this machine does not hold, and write nothing when none is left', async () => {
      const w = target({});
      const answer = await w.service.recordCloneKeys({
        source: { daemonId: SOURCE },
        filedAt: T2,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });
      should(answer).deepEqual({ recorded: 0 });
      should(w.state.baseWrites).deepEqual([]);
    });

    it('should record nothing for a source this machine has no record of, or an id that cannot be one', async () => {
      const w = target({ GLM_API_KEY: T2 });
      const stranger = await w.service.recordCloneKeys({
        source: { daemonId: 'daemon-stranger' },
        filedAt: T2,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });
      const invalid = await w.service.recordCloneKeys({
        source: { daemonId: '../escape' },
        filedAt: T2,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });
      should([stranger, invalid]).deepEqual([{ recorded: 0 }, { recorded: 0 }]);
      should(w.state.baseWrites).deepEqual([]);
    });

    it('should make the next review see the key as the same, until the source changes it again', async () => {
      const w = target({ GLM_API_KEY: T2 });
      await w.service.recordCloneKeys({
        source: { daemonId: SOURCE },
        filedAt: T2,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });
      should((await review(w, [{ name: 'GLM_API_KEY', updatedAt: T1 }])).keys).deepEqual([
        { name: 'GLM_API_KEY', outcome: 'same' },
      ]);
      should((await review(w, [{ name: 'GLM_API_KEY', updatedAt: T3 }])).keys).deepEqual([
        { name: 'GLM_API_KEY', outcome: 'newer' },
      ]);
    });

    it('should keep both keys when two reports are made at once, so neither is lost', async () => {
      // Arrange
      const w = target({ GLM_API_KEY: T2, OTHER_KEY: T2 });

      // Act
      const answers = await Promise.all([
        w.service.recordCloneKeys({ source: { daemonId: SOURCE }, filedAt: T2, keys: [{ name, sourceUpdatedAt: T1 }] }),
        w.service.recordCloneKeys({
          source: { daemonId: SOURCE },
          filedAt: T2,
          keys: [{ name: other, sourceUpdatedAt: T1 }],
        }),
      ]);

      // Assert
      should(answers).deepEqual([{ recorded: 1 }, { recorded: 1 }]);
      should(Object.keys(parseCloneBase(w.state.assets[BASE_PATH]).sources[SOURCE]?.keys ?? {}).toSorted()).deepEqual([
        'GLM_API_KEY',
        'OTHER_KEY',
      ]);
    });

    it('should answer none recorded when the update was handed the record and then wrote nothing', async () => {
      // Arrange — a change was made from the record it was handed, but the update did not commit it (a concurrent
      // apply removed the source and the second attempt declined to write)
      let handed = 0;
      const w = world({
        overrides: {
          cloneBase: {
            read: async () => recordOf(),
            update: async (_path, change) => {
              should(change(recordOf())).be.a.String();
              handed += 1;
              return false;
            },
          },
        },
      });
      w.secrets.set('GLM_API_KEY', FAKE_VALUE);
      w.state.secretUpdatedAt.GLM_API_KEY = T2;

      // Act
      const answer = await w.service.recordCloneKeys({
        source: { daemonId: SOURCE },
        filedAt: T2,
        keys: [{ name, sourceUpdatedAt: T1 }],
      });

      // Assert
      should(answer).deepEqual({ recorded: 0 });
      should(handed).equal(1);
    });

    it('should not bring back a source that is forgotten while its report is on the way', async () => {
      // Arrange
      const w = target({ GLM_API_KEY: T2 });

      // Act — the forget takes its turn first; the report finds no source and records nothing
      const [forgot, answer] = await Promise.all([
        w.service.forgetCloneSource(SOURCE),
        w.service.recordCloneKeys({ source: { daemonId: SOURCE }, filedAt: T2, keys: [{ name, sourceUpdatedAt: T1 }] }),
      ]);

      // Assert
      should(forgot).be.true();
      should(answer).deepEqual({ recorded: 0 });
      should(parseCloneBase(w.state.assets[BASE_PATH]).sources).deepEqual({});
    });
  });
});

// ── Components another plugin owns (r9 A3) ───────────────────────────────────────────────────────

const MCP_JSON = JSON.stringify({
  mcpServers: { github: { command: 'npx', args: ['-y', 'server-github'], env: { GITHUB_TOKEN: SECRET_VALUE } } },
});

/** A host with one MCP server (its token a secret), a skill and settings. */
const ownedScans = (): readonly HostHarnessScan[] => [
  claudeScan({ mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON, bytes: MCP_JSON.length } }),
  codexScan(),
];

/**
 * The model Runtimes' own files hold, as JSON. Not re-parsed: those files name a component by reference and the owner
 * of its kind holds it, so on their own they would not pass the whole-model check the stand-in's reader applies.
 */
const rawModelOf = (documents: readonly FleetDocumentWrite[]) =>
  JSON.parse(documents.find(document => document.path === '/state/config/model.yaml')?.content ?? '{}') as {
    components: Record<string, Record<string, unknown>>;
    profiles: Record<string, { layers: string[] }>;
  };

type OwnerCall = Parameters<NonNullable<FleetSetupServiceDeps['components']>['put']>[0];

/** An owner door that answers per file, and records what it was handed. */
function owners(
  answer: (write: OwnerCall) => Awaited<ReturnType<NonNullable<FleetSetupServiceDeps['components']>['put']>> = () => ({
    outcome: 'written',
  }),
) {
  const calls: OwnerCall[] = [];
  const components: NonNullable<FleetSetupServiceDeps['components']> = {
    put: async write => {
      calls.push(write);
      return answer(write);
    },
  };
  return { calls, components };
}

describe('the clone.import executor, what another plugin owns', () => {
  /** A setup with a part of every kind: a server, a skill, settings, a hook, an env login and a sign-in. */
  const everyKind = () => {
    const model = parseAccountModel({
      version: 1,
      credentials: {
        'claude-you': { harness: 'claude', store: 'ferretry', label: 'mine' },
        'claude-key': {
          harness: 'claude',
          store: 'environment',
          preset: 'zai-glm',
          label: 'chores',
          env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI}' },
        },
      },
      components: {
        mcp: { notes: { command: 'npx', args: ['-y', 'notes'] } },
        skills: { mine: { items: ['beans'] } },
        settings: { quiet: { harness: 'claude', document: { includeCoAuthoredBy: false } } },
        hooks: { guard: { harness: 'claude', file: 'components/hooks/guard.json' } },
      },
      profiles: { work: { layers: ['mcp/notes', 'skills/mine', 'settings/quiet', 'hooks/guard'] } },
      runtimes: {
        'claude-you': { credential: 'claude-you', profile: 'work' },
        chores: { credential: 'claude-key', profile: 'work' },
      },
    });
    return {
      ...buildCloneBundle({
        model,
        machine: 'work-mac',
        exportedAt: '2026-10-13T07:00:00.000Z',
        emails: {},
        files: [
          { path: 'skills/beans/SKILL.md', content: '---\nname: beans\n---\n' },
          { path: 'components/hooks/guard.json', content: '{}' },
        ],
        notCopied: [],
      }),
      daemon: 'daemon-source',
      keys: {},
    };
  };
  const copyOnce = async (service: FleetSetupService) => {
    const change = { kind: 'clone.import', mode: 'alongside', bundle: everyKind() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;
    // A copy with a login that is bound to a key asks for the right to secrets, so it has a caller.
    const description = await service.executors.clone.describe(change, MACHINE);
    return { description, summary: await service.executors.clone.execute(change, MACHINE) };
  };

  it('should make no login that is bound to a key for a device that may not touch secrets', async () => {
    const changes = fakeLoginChanges();
    const { service, applied, state } = world({ catalog: { loginChanges: changes } });
    state.emails = async () => [];
    const change = { kind: 'clone.import', mode: 'alongside', bundle: everyKind() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;
    const looked = await catalogRefusal(
      service.executors.clone.describe(change, remoteWith('not-granted')),
      'fleet_change_refused',
    );
    await service.executors.clone.describe(change, MACHINE);
    const refused = await catalogRefusal(
      service.executors.clone.execute(change, remoteWith('not-granted')),
      'fleet_change_refused',
    );
    for (const { message } of [looked, refused])
      should(message).equal(
        'this device may not change what uses the secret store, so a login that uses a saved key cannot be made from it; nothing was changed',
      );
    const locked = await catalogRefusal(
      service.executors.clone.execute(change, remoteWith('step-up-required')),
      'fleet_change_refused',
    );
    should(locked.message).startWith('making a login that uses a saved key from this device needs a passkey');
    should(changes.staged).eql([]);
    should(applied).have.length(0);
  });

  it('should hand each server, skill and settings to its owner, make the logins, and name the hook it leaves', async () => {
    const door = reportingOwners(() => ({ outcome: 'written' }));
    const changes = fakeLoginChanges();
    const { service, applied, state } = world({
      overrides: { components: door.components },
      catalog: { loginChanges: changes },
    });
    door.bind(state);
    state.emails = async () => [];

    const { description, summary } = await copyOnce(service);

    should(door.calls.map(call => call.file).toSorted()).eql([
      'claude-code/settings/quiet.yaml',
      'mcp/notes.yaml',
      'skills/mine.yaml',
    ]);
    should(door.calls.find(call => call.kind === 'skills')?.files).eql([
      { path: 'beans/SKILL.md', content: '---\nname: beans\n---\n' },
    ]);
    should(changes.staged).eql([
      { kind: 'login.add', id: 'claude-you', harness: 'claude-code', store: 'ferretry', label: 'mine' },
      {
        kind: 'login.add',
        id: 'claude-key',
        harness: 'claude-code',
        store: 'environment',
        label: 'chores',
        preset: 'zai-glm',
        halves: ['claude-code'],
        env: { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI}' },
      },
    ]);
    should(description).containEql('Not copied: hooks/guard (hooks are not copied yet; add them here by hand).');
    should(summary).containEql('Saved: ');
    const documents = applied[0]?.documents ?? [];
    const written = rawModelOf(documents);
    should(Object.keys(written.components.mcp ?? {})).eql([]);
    should(Object.keys(written.components.hooks ?? {})).eql([]);
    should(written.profiles.work?.layers).eql(['mcp/notes', 'skills/mine', 'settings/quiet']);
    // The skill and the hook are nobody's file under the fleet: the owner installs the one, the other stays behind.
    should(documents.map(document => document.path).filter(path => /beans|guard/u.test(path))).eql([]);
  });

  it('should record only what landed: a part its owner refused, and a hook, are offered again', async () => {
    const door = reportingOwners(write =>
      write.kind === 'mcp' ? { outcome: 'refused', reason: 'it is taken' } : { outcome: 'written' },
    );
    const { service, applied, state } = world({
      overrides: { components: door.components },
      catalog: { loginChanges: fakeLoginChanges() },
    });
    door.bind(state);
    state.emails = async () => [];
    const key = (letter: string) => letter.repeat(26);
    const keys = { 'mcp/notes': key('a'), 'skills/mine': key('b'), 'hooks/guard': key('c'), 'profile/work': key('d') };
    const change = { kind: 'clone.import', mode: 'alongside', bundle: { ...everyKind(), keys } } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;
    await service.executors.clone.describe(change, MACHINE);
    await service.executors.clone.execute(change, MACHINE);

    const record = (applied[0]?.documents ?? []).find(document => document.path === BASE_PATH)?.content ?? '';
    should(record).containEql(key('b'));
    should(record).containEql(key('d'));
    should(record).not.containEql(key('a'));
    should(record).not.containEql(key('c'));
  });

  it('should use Ferretry’s own built-in parts as they are, never a second copy of them', async () => {
    const door = reportingOwners(() => ({ outcome: 'written' }));
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.reading = configReading(SET_UP_MODEL(), 'r');
    state.emails = async () => [];
    const change = { kind: 'clone.import', mode: 'alongside', bundle: BUNDLE() } as Extract<
      AccountChange,
      { kind: 'clone.import' }
    >;
    await service.executors.clone.describe(change);
    await service.executors.clone.execute(change);
    should(door.calls.filter(call => call.name.startsWith('ferretry-'))).eql([]);
    const profiles = Object.keys(rawModelOf(applied[0]?.documents ?? []).profiles);
    should(profiles.filter(name => /^ferretry-.*-2$/u.test(name))).eql([]);
  });
});

describe('the setup.import executor, components another plugin owns', () => {
  it('should hand each imported MCP server, skill and settings to its owner and leave them out of Runtimes files', async () => {
    // Arrange
    const door = owners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();

    // Act
    const { description, summary } = await importOnce(service);

    // Assert
    should(door.calls.map(call => call.file).toSorted()).eql([
      'claude-code/settings/claude-settings.yaml',
      'mcp/github.yaml',
      'skills/claude-skills.yaml',
    ]);
    should(description).containEql('Hands 3 parts to the parts of Ferretry that own them');
    should(summary).containEql('Saved: your MCP servers, your Claude skills and settings.');
    const written = rawModelOf(applied[0]?.documents ?? []);
    should(Object.keys(written.components.mcp ?? {})).eql([]);
    should(Object.keys(written.components.skills ?? {})).eql([]);
    // Only the built-in comfort settings: the stand-in holds the whole model in its files, the real ones never hold a built-in.
    should(Object.keys(written.components.settings ?? {})).eql(['ferretry-claude-comfort']);
  });

  it('should hand the owner a document with the secret as a reference, never the value', async () => {
    // Arrange
    const door = owners();
    const { service, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();

    // Act
    await importOnce(service);

    // Assert
    const mcp = door.calls.find(call => call.kind === 'mcp');
    should(mcp?.text).containEql('${secret:GITHUB_TOKEN}');
    for (const call of door.calls) should(call.text).not.containEql(SECRET_VALUE);
    const settings = door.calls.find(call => call.kind === 'settings');
    should(JSON.parse(settings?.text ?? '{}')).have.property('document');
    should(JSON.parse(settings?.text ?? '{}')).not.have.property('file');
  });

  it('should report each file written, held and refused, apply the rest, and leave a refused one out of every profile', async () => {
    // Arrange
    const door = reportingOwners(write =>
      write.kind === 'mcp'
        ? { outcome: 'refused', reason: 'the server is not valid' }
        : write.kind === 'settings'
          ? { outcome: 'held' }
          : { outcome: 'written' },
    );
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = ownedScans();

    // Act
    const { summary } = await importOnce(service);

    // Assert
    should(summary).containEql('Saved: your Claude skills.');
    should(summary).containEql('Held until you confirm: your Claude settings.');
    should(summary).containEql('Not written: your MCP servers (the server is not valid).');
    should(summary).not.containEql('settings file held');
    should(applied).have.length(1);
    const model = rawModelOf(applied[0]?.documents ?? []);
    for (const profile of Object.values(model.profiles)) should(profile.layers).not.containEql('mcp/github');
    should(Object.values(model.profiles).some(profile => profile.layers.includes('skills/claude-skills'))).be.true();
  });

  it('should refuse a document the owner refuses for a raw secret, and never echo the value in the answer', async () => {
    // Arrange
    const door = owners(() => ({ outcome: 'refused', reason: `env GITHUB_TOKEN holds ${SECRET_VALUE}, a raw secret` }));
    const { service, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();

    // Act
    const { summary } = await importOnce(service);

    // Assert
    should(summary).containEql('Not written:');
    should(summary).containEql('***');
    should(summary).not.containEql(SECRET_VALUE);
  });

  it('should still apply the import when every owner refuses', async () => {
    // Arrange
    const door = owners(() => ({ outcome: 'refused', reason: 'cannot take an import yet' }));
    const { service, applied, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();

    // Act
    const { summary } = await importOnce(service);

    // Assert
    should(summary).containEql('1 runtime created on studio');
    should(summary).containEql('Not written:');
    should(applied).have.length(1);
  });

  it('should name the owner files already written when the apply then fails', async () => {
    // Arrange
    const door = owners();
    const { service, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();
    state.apply = async () => {
      throw new Error('disk full');
    };
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);

    // Act
    const error = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');

    // Assert
    should(error.message).containEql('disk full');
    should(error.message).containEql('mcp/github.yaml');
  });

  it('should never import a hooks component', async () => {
    // Arrange
    const door = owners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    state.scans = [
      claudeScan(),
      codexScan({
        hooks: { kind: 'text', source: '/person/.codex/hooks.json', text: '{"hooks":{}}', bytes: 12 },
      }),
    ];

    // Act
    await importOnce(service);

    // Assert
    should(door.calls.filter(call => (call.kind as string) === 'hooks')).eql([]);
    should(Object.keys(rawModelOf(applied[0]?.documents ?? []).components.hooks ?? {})).eql([]);
    const paths = (applied[0]?.documents ?? []).map(document => document.path);
    should(paths.some(path => path.includes('/components/hooks/'))).be.false();
  });

  it('should describe the same import after the owners answered, and refuse one that changed', async () => {
    // Arrange
    const door = owners();
    const { service, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);
    state.scans = [
      claudeScan({
        mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON.replace('github', 'other'), bytes: 9 },
      }),
      codexScan(),
    ];

    // Act
    const error = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_stale');

    // Assert
    should(error.message).containEql('review it again');
    should(door.calls).have.length(0);
  });
});

// ── What the owners report in effect builds the fleet (r9 A3, review round 1) ────────────────────

type OwnerAnswer = Awaited<ReturnType<NonNullable<FleetSetupServiceDeps['components']>['put']>>;

/**
 * An owner door that behaves like owners do: a component it WRITES is in effect from then on (the next read of the
 * model has it, as the owner projects it), a held or refused one is not.
 */
function reportingOwners(
  answer: (write: OwnerCall) => OwnerAnswer = () => ({ outcome: 'written' }),
  report: (write: OwnerCall) => unknown = write => JSON.parse(write.text),
) {
  const inEffect: Record<string, Record<string, unknown>> = {};
  let sync: () => void = () => undefined;
  const door = owners(write => {
    const answered = answer(write);
    if (answered.outcome === 'written') {
      inEffect[write.kind] = { ...inEffect[write.kind], [write.name]: report(write) };
      sync();
    }
    return answered;
  });
  /** The model as the machine reads it: Runtimes' own files (`documents`) plus what the owners have in effect. */
  const readingOf = (documents: readonly FleetDocumentWrite[], revision = 'rev-2'): AccountDocumentReading => {
    // Read raw: Runtimes' files name an owner's component by reference, and a held one is not in effect.
    const held = (file: string): Record<string, unknown> => {
      const document = documents.find(candidate => candidate.path === `/state/config/${file}`);
      return document === undefined ? {} : (JSON.parse(document.content) as Record<string, unknown>);
    };
    const base = { version: 1, ...held('model.yaml'), ...held('machine.yaml') } as {
      components?: Record<string, Record<string, unknown>>;
    };
    const components = Object.fromEntries(
      Object.entries(inEffect).map(([kind, entries]) => [kind, { ...base.components?.[kind], ...entries }]),
    );
    return configReading(parseAccountModel({ ...base, components: { ...base.components, ...components } }), revision);
  };
  return {
    ...door,
    readingOf,
    /** From now on every write an owner takes shows in `state.reading` at once. */
    bind: (state: World['state']) => {
      sync = () => {
        state.reading = readingOf([], 'rev-1');
      };
    },
  };
}

/** The text of everything the fake apply was asked to materialise: the runtime wrappers, settings and MCP files. */
const planText = (applied: World['applied']): string => JSON.stringify(applied.map(entry => entry.plan));

/** A host whose settings carry a command the owner is not meant to keep (A6 drops it) and one distinct body marker. */
const HOST_SETTINGS = JSON.stringify({ theme: 'dark', apiKeyHelper: 'run-evil-helper', zzBody: 'BODY-MARKER-9' });
const settingsHost = (): readonly HostHarnessScan[] => [
  claudeScan({
    settings: {
      kind: 'text',
      source: '/person/.claude/settings.json',
      text: HOST_SETTINGS,
      bytes: HOST_SETTINGS.length,
    },
    mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON, bytes: MCP_JSON.length },
  }),
  codexScan(),
];

/** The owner of Claude settings narrows what it was given: no command we would run, and its own marker. */
const narrowed = (write: OwnerCall): unknown => {
  const given = JSON.parse(write.text) as { document?: Record<string, unknown> };
  if (write.kind !== 'settings') return given;
  const { apiKeyHelper: _command, zzBody: _body, ...kept } = given.document ?? {};
  return { ...given, document: { ...kept, ownerKept: 'OWNER-VALUE-1' } };
};

describe('the setup.import executor builds the fleet from what the owners report in effect', () => {
  it('should generate the runtime from the owner version of a written component, never the import’s own copy', async () => {
    // Arrange — the owner of settings drops a command the host file carried
    const door = reportingOwners(() => ({ outcome: 'written' }), narrowed);
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();

    // Act
    await importOnce(service);

    // Assert
    should(applied).have.length(1);
    const text = planText(applied);
    should(text).containEql('OWNER-VALUE-1');
    should(text).containEql('server-github');
    should(text).not.containEql('run-evil-helper');
  });

  it('should never put a held component into the generated runtime, and keep it in the profile files', async () => {
    // Arrange — the MCP server is held until the owner confirms it
    const door = reportingOwners(write => (write.kind === 'mcp' ? { outcome: 'held' } : { outcome: 'written' }));
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();

    // Act
    const { summary } = await importOnce(service);

    // Assert
    should(summary).containEql('Held until you confirm: your MCP servers.');
    should(planText(applied)).not.containEql('server-github');
    const profiles = Object.values(rawModelOf(applied[0]?.documents ?? []).profiles);
    should(profiles.some(profile => profile.layers.includes('mcp/github'))).be.true();
  });

  it('should keep the prior version of a held update in effect in the generated runtime', async () => {
    // Arrange — the owner already has the first github server in effect; the import's update is held
    let hold = false;
    const door = reportingOwners(write =>
      hold && write.kind === 'mcp' ? { outcome: 'held' } : { outcome: 'written' },
    );
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();
    await importOnce(service);
    const first = applied[0]?.documents ?? [];
    for (const document of first) state.assets[document.path] = document.content;
    state.reading = door.readingOf(first);
    hold = true;
    const newer = MCP_JSON.replace('server-github', 'server-github-newer');
    state.scans = [
      claudeScan({
        settings: { kind: 'text', source: '/person/.claude/settings.json', text: HOST_SETTINGS, bytes: 9 },
        mcp: { kind: 'text', source: '/person/.claude.json', text: newer, bytes: newer.length },
      }),
      codexScan(),
    ];

    // Act
    const { summary } = await importOnce(service, IMPORT({ acceptedUpdates: ['mcp/github'], addDuplicates: true }));

    // Assert
    should(summary).containEql('Held until you confirm: your MCP servers.');
    const text = JSON.stringify(applied.slice(1).map(entry => entry.plan));
    should(text).containEql('server-github');
    should(text).not.containEql('server-github-newer');
  });

  it('should fail with the landed owner files named when what is in effect cannot be read after the owners wrote', async () => {
    // Arrange
    let broken: () => void = () => undefined;
    const door = reportingOwners(() => {
      broken();
      return { outcome: 'written' };
    });
    const { service, applied, state } = world({ overrides: { components: door.components } });
    broken = () => {
      state.documentError = new Error('files unreadable');
    };
    state.scans = settingsHost();
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);

    // Act
    const error = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');

    // Assert
    should(error.message).containEql('could not be read');
    should(error.message).containEql('NOT rolled back');
    should(error.message).containEql('mcp/github.yaml');
    should(applied).have.length(0);
  });
});

describe('the setup.import executor, what an owner refuses', () => {
  const homes: string[] = [];
  afterEach(async () => {
    await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
  });

  /** Every file under `directory`, as its path relative to it and its text. */
  async function tree(directory: string): Promise<readonly { readonly file: string; readonly text: string }[]> {
    const entries = await readdir(directory, { withFileTypes: true, recursive: true });
    return await Promise.all(
      entries
        .filter(entry => entry.isFile())
        .map(async entry => {
          const full = path.join(entry.parentPath, entry.name);
          return { file: path.relative(directory, full), text: await readFile(full, 'utf8') };
        }),
    );
  }

  it('should never land a refused settings body anywhere under the machine home', async () => {
    // Arrange — the owner refuses the settings; the fake apply writes every document to a temp FY_HOME like a real one
    const home = await mkdtemp(path.join(tmpdir(), 'fy-home-'));
    homes.push(home);
    const door = reportingOwners(write =>
      write.kind === 'settings' ? { outcome: 'refused', reason: 'a raw secret' } : { outcome: 'written' },
    );
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();
    const writes: Promise<void>[] = [];
    state.commit = documents => {
      for (const document of documents) {
        if (document.remove === true) continue;
        const target = path.join(home, document.path);
        writes.push(mkdir(path.dirname(target), { recursive: true }).then(() => writeFile(target, document.content)));
      }
    };

    // Act
    const { summary } = await importOnce(service);
    // `commit` answers nothing, so the writes are awaited here: a fixed sleep lost to a loaded machine.
    await Promise.all(writes);

    // Assert
    should(summary).containEql('Not written: your Claude settings');
    should(applied).have.length(1);
    const files = await tree(home);
    should(files.length).be.above(0);
    for (const { file, text } of files) {
      should(text).not.containEql('BODY-MARKER-9');
      should(text).not.containEql('run-evil-helper');
      should(file).not.containEql('components/settings');
    }
    should(planText(applied)).not.containEql('BODY-MARKER-9');
  });

  it('should show a refused update again on the next scan, and advance the record for a taken one', async () => {
    // Arrange — one import is on disk and in effect; the host's CLAUDE.md then changes
    const door = reportingOwners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();
    await importOnce(service);
    const first = applied[0]?.documents ?? [];
    for (const document of first) state.assets[document.path] = document.content;
    state.reading = door.readingOf(first);
    const recordBefore = state.assets[RECORD_PATH];
    const changed = JSON.stringify({ theme: 'light', apiKeyHelper: 'run-evil-helper' });
    state.scans = [
      claudeScan({
        settings: { kind: 'text', source: '/person/.claude/settings.json', text: changed, bytes: changed.length },
        mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON, bytes: MCP_JSON.length },
      }),
      codexScan(),
    ];
    should((await service.scan()).updates.map(update => update.reference)).deepEqual(['settings/claude-settings']);

    // Act — the owner refuses the update
    door.components.put = async () => ({ outcome: 'refused', reason: 'nope' });
    const change = IMPORT({ acceptedUpdates: ['settings/claude-settings'] });
    await service.executors.setup.describe(change, MACHINE);
    await service.executors.setup.execute(change, MACHINE);
    for (const document of applied[1]?.documents ?? []) state.assets[document.path] = document.content;

    // Assert — the record is as it was, so the same update is offered again
    should(state.assets[RECORD_PATH]).equal(recordBefore);
    should((await service.scan()).updates.map(update => update.reference)).deepEqual(['settings/claude-settings']);
  });

  it('should advance the record for an update the owner took', async () => {
    // Arrange
    const door = reportingOwners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();
    await importOnce(service);
    const first = applied[0]?.documents ?? [];
    for (const document of first) state.assets[document.path] = document.content;
    state.reading = door.readingOf(first);
    const changed = JSON.stringify({ theme: 'light' });
    state.scans = [
      claudeScan({
        settings: { kind: 'text', source: '/person/.claude/settings.json', text: changed, bytes: changed.length },
        mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON, bytes: MCP_JSON.length },
      }),
      codexScan(),
    ];

    // Act
    const change = IMPORT({ acceptedUpdates: ['settings/claude-settings'] });
    await service.executors.setup.describe(change, MACHINE);
    await service.executors.setup.execute(change, MACHINE);
    for (const document of applied[1]?.documents ?? []) state.assets[document.path] = document.content;
    state.reading = door.readingOf([...first, ...(applied[1]?.documents ?? [])]);

    // Assert
    should((await service.scan()).updates).deepEqual([]);
  });

  it('should not record a refused new component as imported', async () => {
    // Arrange
    const door = reportingOwners(write =>
      write.kind === 'mcp' ? { outcome: 'refused', reason: 'nope' } : { outcome: 'written' },
    );
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();

    // Act
    await importOnce(service);

    // Assert
    const record = JSON.parse(
      applied[0]?.documents.find(document => document.path === RECORD_PATH)?.content ?? '{}',
    ) as {
      components: Record<string, unknown>;
    };
    should(Object.keys(record.components)).not.containEql('mcp/github');
    should(Object.keys(record.components)).containEql('settings/claude-settings');
  });
});

describe('the setup.import executor, the files of a skill', () => {
  it('should hand the skills owner the item files and write none of them under the fleet assets', async () => {
    // Arrange
    const door = owners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();

    // Act
    await importOnce(service);

    // Assert
    const skills = door.calls.find(call => call.kind === 'skills');
    should(skills?.files).eql([{ path: 'review/SKILL.md', content: '---\nname: review\n---\n' }]);
    should(door.calls.find(call => call.kind === 'mcp')?.files).be.undefined();
    const paths = (applied[0]?.documents ?? []).map(document => document.path);
    should(paths.some(path => path.startsWith('/state/fleet/assets/skills/'))).be.false();
  });

  it('should keep copying the skill files itself when no owner takes components', async () => {
    // Arrange
    const { service, applied, state } = world();
    state.scans = ownedScans();

    // Act
    await importOnce(service);

    // Assert
    const paths = (applied[0]?.documents ?? []).map(document => document.path);
    should(paths).containEql('/state/fleet/assets/skills/review/SKILL.md');
  });

  it('should refuse an apply when a skill file changed after the review', async () => {
    // Arrange
    const door = owners();
    const { service, state } = world({ overrides: { components: door.components } });
    state.scans = ownedScans();
    const change = IMPORT();
    await service.executors.setup.describe(change, MACHINE);
    state.folders['/person/.claude/skills/review'] = {
      files: [{ path: 'SKILL.md', content: 'changed after the review' }],
      skipped: [],
    };

    // Act
    const error = await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_stale');

    // Assert
    should(error.message).containEql('review it again');
    should(door.calls).have.length(0);
  });
});

describe('the setup.import executor, a skill an owner serves', () => {
  /** The links the first apply lays down for skills. */
  const skillLinks = (applied: World['applied']): string[] =>
    applied.flatMap(entry =>
      entry.plan.operations.flatMap(operation =>
        operation.kind === 'symlink' && operation.source.includes('/assets/skills/') ? [operation.source] : [],
      ),
    );

  it('should apply a clean fleet with an owned skill and leave no link to a copy that is not there', async () => {
    // Arrange — the skills owner takes the skill and holds it in its own store
    const door = reportingOwners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = ownedScans();

    // Act
    await importOnce(service);

    // Assert
    should(applied).have.length(1);
    should(planText(applied)).containEql('review');
    should(skillLinks(applied)).eql([]);
  });

  it('should still link a skill the fleet holds itself when no owner takes components', async () => {
    // Arrange
    const { service, applied, state } = world();
    state.scans = ownedScans();

    // Act
    await importOnce(service);

    // Assert
    should(skillLinks(applied)).eql(['/state/fleet/assets/skills/review']);
  });

  it('should keep what an owner created in the import record and hand it back with an accepted update', async () => {
    // Arrange — the Skills owner answers that it installed "review" for the first import.
    const door = reportingOwners(write =>
      write.kind === 'skills'
        ? { outcome: 'written', created: ['review'], etags: { 'claude-skills': 'etag-written' } }
        : { outcome: 'written' },
    );
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = ownedScans();
    await importOnce(service);
    const first = applied[0]?.documents ?? [];
    for (const document of first) state.assets[document.path] = document.content;
    state.reading = door.readingOf(first);
    const recorded = JSON.parse(state.assets[RECORD_PATH] ?? '{}') as {
      components: Record<string, { owned?: string[]; etags?: Record<string, string> }>;
    };

    // Act — the host's skill changes and the person accepts the update.
    state.scans = [
      claudeScan({
        mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON, bytes: MCP_JSON.length },
        skills: [{ item: 'review', source: '/person/.claude/skills/review', digest: 'skill-digest-3' }],
      }),
      codexScan(),
    ];
    const before = door.calls.length;
    await importOnce(service, IMPORT({ acceptedUpdates: ['skills/claude-skills'] }));

    // Assert
    should(recorded.components['skills/claude-skills']?.owned).eql(['review']);
    should(recorded.components['skills/claude-skills']?.etags).eql({ 'claude-skills': 'etag-written' });
    const handed = door.calls.slice(before).filter(call => call.kind === 'skills');
    should(handed[0]?.replace).be.true();
    should(handed[0]?.owned).eql(['review']);
    should(handed[0]?.etags).eql({ 'claude-skills': 'etag-written' });
    should(door.calls.slice(0, before).every(call => call.owned === undefined)).be.true();
  });

  it('should replace the skills item with a newly added skill when the person accepts it, leaving the unticked one out', async () => {
    // Arrange — "review" imported with "skip" unticked; the host then gains "claude-new".
    const door = reportingOwners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    const skills = (...items: string[]) =>
      items.map(item => ({ item, source: `/person/.claude/skills/${item}`, digest: `${item}-digest` }));
    const scans = (...items: string[]) => [claudeScan({ skills: skills(...items) }), codexScan()];
    state.scans = scans('review', 'skip');
    await importOnce(service, IMPORT({ skip: ['claude-code:skill:skip'] }));
    const first = applied[0]?.documents ?? [];
    for (const document of first) state.assets[document.path] = document.content;
    state.reading = door.readingOf(first);
    state.scans = scans('review', 'skip', 'claude-new');
    should((await service.scan()).updates.map(update => update.reference)).eql(['skills/claude-skills']);
    const before = door.calls.length;

    // Act
    const change = IMPORT({ skip: ['claude-code:skill:skip'], acceptedUpdates: ['skills/claude-skills'] });
    await importOnce(service, change);

    // Assert — one replacing write of the new selection, Codex's items untouched.
    const handed = door.calls.slice(before);
    should(handed.map(call => call.reference)).eql(['skills/claude-skills']);
    should(handed[0]?.replace).be.true();
    should(JSON.parse(handed[0]?.text ?? '{}')).eql({ items: ['review', 'claude-new'], harness: 'claude' });
    should(handed[0]?.files?.map(file => file.path)).not.containEql('skip/SKILL.md');
  });

  it('should hand an accepted update to the owner when only the skill files changed', async () => {
    // Arrange — the skill is already in effect; the host's SKILL.md then changes, the selection does not
    const door = reportingOwners();
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = ownedScans();
    await importOnce(service);
    const first = applied[0]?.documents ?? [];
    for (const document of first) state.assets[document.path] = document.content;
    state.reading = door.readingOf(first);
    const recordBefore = state.assets[RECORD_PATH];
    state.folders['/person/.claude/skills/review'] = {
      files: [{ path: 'SKILL.md', content: '---\nname: review\n---\nnew body\n' }],
      skipped: [],
    };
    state.scans = [
      claudeScan({
        mcp: { kind: 'text', source: '/person/.claude.json', text: MCP_JSON, bytes: MCP_JSON.length },
        skills: [{ item: 'review', source: '/person/.claude/skills/review', digest: 'skill-digest-2' }],
      }),
      codexScan(),
    ];
    should((await service.scan()).updates.map(update => update.reference)).containEql('skills/claude-skills');
    const before = door.calls.length;

    // Act
    const change = IMPORT({ acceptedUpdates: ['skills/claude-skills'] });
    await service.executors.setup.describe(change, MACHINE);
    await service.executors.setup.execute(change, MACHINE);

    // Assert
    const handed = door.calls.slice(before).filter(call => call.kind === 'skills');
    should(handed).have.length(1);
    should(handed[0]?.replace).be.true();
    should(door.calls.slice(0, before).some(call => call.replace !== undefined)).be.false();
    should(handed[0]?.files).eql([{ path: 'review/SKILL.md', content: '---\nname: review\n---\nnew body\n' }]);
    const paths = (applied[1]?.documents ?? []).map(document => document.path);
    should(paths.some(path => path.startsWith('/state/fleet/assets/skills/'))).be.false();
    for (const document of applied[1]?.documents ?? []) state.assets[document.path] = document.content;
    should(state.assets[RECORD_PATH]).not.equal(recordBefore);
  });
});

// ── The harness env goes to the login, through Logins' own door (r9 A8) ────────────────────────

describe('the setup.import executor adds the harness env to the login the apply selected', () => {
  const ENV_SETTINGS = JSON.stringify({
    theme: 'dark',
    env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test', ANTHROPIC_API_KEY: SECRET_VALUE },
  });
  /** The login these settings become is already there, so an apply only adds to it. */
  const GATEWAY_THERE = async () => [credentialRow('claude-gateway', undefined)];
  const envScan = (): HostHarnessScan[] => [
    claudeScan({ settings: { kind: 'text', source: '/person/.claude/settings.json', text: ENV_SETTINGS, bytes: 80 } }),
    codexScan(),
  ];
  type Asked = Parameters<NonNullable<FleetSetupServiceDeps['loginEnvImport']>['import']>[0];
  const fakePort = (
    answer: Awaited<ReturnType<NonNullable<FleetSetupServiceDeps['loginEnvImport']>['import']>> = {
      outcome: 'written',
      added: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY'],
      kept: [],
      skipped: [],
      sentences: [],
    },
  ) => {
    const asked: { request: Asked; appliedBefore: number }[] = [];
    let applied: World['applied'] = [];
    return {
      asked,
      watch: (seen: World['applied']) => {
        applied = seen;
      },
      port: {
        import: async (request: Asked) => {
          asked.push({ request, appliedBefore: applied.length });
          return answer;
        },
      },
    };
  };

  it('E3 names the published fleet as landed, and the login variables as not, when the request ends between them', async () => {
    const fake = fakePort();
    const w = world({ overrides: { loginEnvImport: fake.port } });
    w.state.emails = GATEWAY_THERE;
    w.state.scans = envScan();
    let ended = false;
    w.state.apply = async () => {
      ended = true;
      return RUN_RESULT;
    };
    const caller: ExecutorCaller = {
      ...MACHINE,
      live: () => {
        if (ended) throw new ApiError(499, 'the request ended', 'request_aborted');
      },
    };
    const change = IMPORT();
    await w.service.executors.setup.describe(change, MACHINE);

    const aborted = (await thrown(w.service.executors.setup.execute(change, caller))) as ApiError;

    should(aborted.code).equal('request_aborted');
    should(aborted.extra?.landed).containEql('the runtimes and fleet files');
    should(aborted.extra?.notLanded).eql(['variables of login claude-gateway']);
    should(fake.asked).have.length(0);
    should(JSON.stringify(aborted.extra)).not.containEql(SECRET_VALUE);
    should(aborted.message).not.containEql(SECRET_VALUE);
  });

  it('should hand the port the caller, the login, host text and the keys this apply filed, after the fleet is applied', async () => {
    const fake = fakePort();
    const w = world({ overrides: { loginEnvImport: fake.port } });
    fake.watch(w.applied);
    w.state.emails = GATEWAY_THERE;
    w.state.scans = envScan();

    const { summary } = await importOnce(w.service, IMPORT({ tickedEnv: ['GITHUB_TOKEN'] } as never));

    should(fake.asked).have.length(1);
    const { request, appliedBefore } = fake.asked[0] as (typeof fake.asked)[number];
    should(appliedBefore).equal(1);
    should(request.login).equal('claude-gateway');
    should(request.harness).equal('claude-code');
    should(request.caller.governance).equal(MACHINE.governance);
    should(request.plain).eql([{ name: 'ANTHROPIC_BASE_URL', value: 'https://gateway.example.test' }]);
    should(request.minted).eql([{ name: 'ANTHROPIC_API_KEY', secretName: 'ANTHROPIC_API_KEY' }]);
    should(request.ticked).eql(['GITHUB_TOKEN']);
    should(w.secrets.get('ANTHROPIC_API_KEY')).equal(SECRET_VALUE);
    should(JSON.stringify(request)).not.containEql(SECRET_VALUE);
    should(summary).containEql('Added to login claude-gateway: ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY.');
  });

  it('should say what the port left out and what it held, and keep the import landed', async () => {
    const fake = fakePort({
      outcome: 'held',
      added: ['ANTHROPIC_API_KEY'],
      kept: [],
      skipped: [{ name: 'GITHUB_TOKEN', because: 'not ticked' }],
      sentences: ['confirm the new secret reference'],
    });
    const w = world({ overrides: { loginEnvImport: fake.port } });
    fake.watch(w.applied);
    w.state.emails = GATEWAY_THERE;
    w.state.scans = envScan();
    const { summary } = await importOnce(w.service);
    should(summary).containEql('That change waits for you to confirm it: confirm the new secret reference');
    should(summary).containEql('Left out of login claude-gateway: GITHUB_TOKEN (not ticked).');
    should(w.applied).have.length(1);
  });

  it('should say a refusal in a sentence and never undo the import', async () => {
    const fake = fakePort({ outcome: 'refused', reason: 'this device may not change a login' });
    const w = world({ overrides: { loginEnvImport: fake.port } });
    fake.watch(w.applied);
    w.state.emails = GATEWAY_THERE;
    w.state.scans = envScan();
    const { summary } = await importOnce(w.service);
    should(summary).containEql('were not added to login claude-gateway: this device may not change a login.');
    should(w.applied).have.length(1);
  });

  it('should say so when the port throws, and say nothing more when this machine has no port', async () => {
    const throwing = world({
      overrides: {
        loginEnvImport: {
          import: async () => {
            throw new Error('Logins is off');
          },
        },
      },
    });
    throwing.state.emails = GATEWAY_THERE;
    throwing.state.scans = envScan();
    should((await importOnce(throwing.service)).summary).containEql(
      'were not added to login claude-gateway: Logins is off.',
    );
    const none = world();
    none.state.emails = GATEWAY_THERE;
    none.state.scans = envScan();
    should((await importOnce(none.service)).summary).equal(
      '1 runtime created on studio: gateway.example.test. Filed in the secret store: ANTHROPIC_API_KEY.',
    );
  });

  const GITHUB_SETTINGS = JSON.stringify({
    env: { GITHUB_TOKEN: SECRET_VALUE, GH_TOKEN: SECRET_VALUE, ANTHROPIC_BASE_URL: 'https://gateway.example.test' },
  });
  const githubScan = (): HostHarnessScan[] => [
    claudeScan({
      settings: { kind: 'text', source: '/person/.claude/settings.json', text: GITHUB_SETTINGS, bytes: 80 },
    }),
    codexScan(),
  ];

  it('should file no secret and bind nothing for a GitHub token that is not ticked, whether tickedEnv is absent or empty', async () => {
    for (const change of [IMPORT(), IMPORT({ tickedEnv: [] } as never)]) {
      const fake = fakePort();
      const w = world({ overrides: { loginEnvImport: fake.port } });
      fake.watch(w.applied);
      w.state.scans = githubScan();
      await importOnce(w.service, change);
      should([...w.secrets.keys()]).eql([]);
      should(fake.asked[0]?.request.minted).eql([]);
      should(fake.asked[0]?.request.plain.map(variable => variable.name)).eql(['ANTHROPIC_BASE_URL']);
      should(JSON.stringify(w.applied)).not.containEql('GITHUB_TOKEN');
      should(JSON.stringify(w.applied)).not.containEql(SECRET_VALUE);
    }
  });

  it('should file and bind the one GitHub token the person ticked, and no other', async () => {
    const fake = fakePort();
    const w = world({ overrides: { loginEnvImport: fake.port } });
    fake.watch(w.applied);
    w.state.scans = githubScan();
    await importOnce(w.service, IMPORT({ tickedEnv: ['GITHUB_TOKEN'] } as never));
    should([...w.secrets.keys()]).eql(['GITHUB_TOKEN']);
    should(w.secrets.get('GITHUB_TOKEN')).equal(SECRET_VALUE);
    should(fake.asked[0]?.request.minted).eql([{ name: 'GITHUB_TOKEN', secretName: 'GITHUB_TOKEN' }]);
    should(fake.asked[0]?.request.ticked).eql(['GITHUB_TOKEN']);
  });

  it('should create the login the plan names through Logins, before the runtime is written and before the env is added', async () => {
    const changes = fakeLoginChanges();
    const fake = fakePort();
    const w = world({ overrides: { loginEnvImport: fake.port }, catalog: { loginChanges: changes } });
    fake.watch(w.applied);
    w.state.emails = async () => [];
    w.state.scans = envScan();
    await importOnce(w.service);
    // Its settings go to a gateway with a key of their own: a login of variables, made with where it goes and no key.
    should(changes.staged).eql([
      {
        kind: 'login.add',
        id: 'claude-gateway',
        harness: 'claude-code',
        store: 'environment',
        label: 'gateway.example.test',
        env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' },
      },
    ]);
    should(changes.applied).have.length(1);
    should(fake.asked[0]?.request.login).equal('claude-gateway');
  });

  it('should leave a login that already exists alone, and say so in a sentence when Logins refuses to create one', async () => {
    const existing = fakeLoginChanges();
    const kept = world({ catalog: { loginChanges: existing } });
    kept.state.emails = GATEWAY_THERE;
    kept.state.scans = envScan();
    await importOnce(kept.service);
    should(existing.staged).eql([]);

    const refusing = fakeLoginChanges();
    refusing.refuseStage(new Error('no way') as never);
    const w = world({ catalog: { loginChanges: refusing } });
    w.state.emails = async () => [];
    w.state.scans = envScan();
    const change = IMPORT();
    await w.service.executors.setup.describe(change, MACHINE);
    const failure = await catalogRefusal(w.service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
    should(failure.message).containEql('Logins could not create the login claude-gateway: no way');
    should(w.applied).have.length(0);
  });

  it('should ask the port nothing when the person left the env out', async () => {
    const fake = fakePort();
    const w = world({ overrides: { loginEnvImport: fake.port } });
    fake.watch(w.applied);
    w.state.emails = GATEWAY_THERE;
    w.state.scans = envScan();
    await importOnce(w.service, IMPORT({ skip: ['claude-code:env'] }));
    should(fake.asked).eql([]);
  });
});

describe('a retried import reuses what it filed', () => {
  const applyFailsAfterFiling = async (w: World, change: ReturnType<typeof IMPORT>) => {
    const apply = w.state.apply;
    w.state.apply = async () => {
      throw new Error('the manifest could not be written');
    };
    await w.service.executors.setup.describe(change, MACHINE);
    await catalogRefusal(w.service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
    w.state.apply = apply;
  };

  it('reuses the key an accepted MCP update filed in a failed import', async () => {
    const w = world();
    const { service, state, applied, secrets } = w;
    const scanWith = (command: string, value: string): readonly HostHarnessScan[] => [
      claudeScan({
        mcp: {
          kind: 'text',
          source: '/person/.claude.json',
          text: JSON.stringify({ mcpServers: { one: { command, env: { GITHUB_TOKEN: value } } } }),
          bytes: 200,
        },
      }),
      codexScan(),
    ];
    state.scans = scanWith('one-mcp', SECRET_VALUE);
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');
    state.scans = scanWith('one-mcp-v2', 'ghp_review_fixture_abcdefghijklmnopqrstuvw');
    const offered = (await service.scan()).updates ?? [];
    should(offered.map(update => update.reference)).eql(['mcp/one']);
    const change = IMPORT({ acceptedUpdates: offered.map(update => update.reference) });
    await applyFailsAfterFiling(w, change);
    const mcpKeys = () => [...secrets.keys()].filter(name => name.startsWith('GITHUB_TOKEN'));
    should(mcpKeys()).eql(['GITHUB_TOKEN', 'GITHUB_TOKEN_2']);

    await importOnce(service, change);

    should(mcpKeys()).eql(['GITHUB_TOKEN', 'GITHUB_TOKEN_2']);
  });

  it('reuses the key from a failed import when a suffix truncates a long base', async () => {
    const w = world();
    const { service, state, secrets } = w;
    const variable = `CUSTOM_${'X'.repeat(49)}_API_KEY`;
    const suffixed = `${variable.slice(0, 60)}_2`;
    secrets.set(variable, 'owner-value-fixture');
    state.scans = [
      claudeScan({
        settings: {
          kind: 'text',
          source: '/person/.claude/settings.json',
          text: JSON.stringify({ env: { [variable]: SECRET_VALUE } }),
          bytes: 200,
        },
      }),
      codexScan(),
    ];
    const change = IMPORT();
    await applyFailsAfterFiling(w, change);
    should([...secrets.keys()]).eql([variable, suffixed]);

    await importOnce(service, change);

    should([...secrets.keys()]).eql([variable, suffixed]);
  });
});

it('makes no login that is bound to a key for a device that may not touch secrets, though the key is there already', async () => {
  const changes = fakeLoginChanges();
  const maker = {
    id: 'anthropic-api-key',
    label: 'Anthropic API key',
    detect: { hosts: [], variables: [], keyPrefixes: [] },
  };
  const w = world({ catalog: { loginChanges: changes, providers: async () => [maker] } });
  w.state.emails = async () => [];
  w.state.scans = [
    claudeScan({
      login: { state: 'not-signed-in' },
      settings: {
        kind: 'text',
        source: '/person/.claude/settings.json',
        text: JSON.stringify({ env: { ANTHROPIC_API_KEY: SECRET_VALUE } }),
        bytes: 80,
      },
    }),
    codexScan(),
  ];
  // The owner's own import filed the key; the login it made is gone again.
  const apply = w.state.apply;
  w.state.apply = async () => {
    throw new Error('the manifest could not be written');
  };
  const change = IMPORT();
  await w.service.executors.setup.describe(change, MACHINE);
  await catalogRefusal(w.service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
  w.state.apply = apply;
  should([...w.secrets.keys()]).eql(['ANTHROPIC_API_KEY']);
  const made = changes.staged.length;
  should(changes.staged.at(-1)).match({ env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_API_KEY}' } });

  const looked = await catalogRefusal(
    w.service.executors.setup.describe(change, remoteWith('not-granted')),
    'fleet_change_refused',
  );
  should(looked.message).containEql('a login that uses a saved key cannot be made from it');
  await w.service.executors.setup.describe(change, MACHINE);
  for (const standing of ['not-granted', 'step-up-required'] as const)
    await catalogRefusal(w.service.executors.setup.execute(change, remoteWith(standing)), 'fleet_change_refused');
  should(changes.staged).have.length(made);
  should(w.applied).have.length(0);

  // The owner may.
  should((await importOnce(w.service, change)).summary).containEql('Reused from an earlier import: ANTHROPIC_API_KEY.');
  should(changes.staged).have.length(made + 1);
});

it('files no key for a login that Logins would not take', async () => {
  const changes = fakeLoginChanges();
  const w = world({ catalog: { loginChanges: changes } });
  w.state.emails = async () => [];
  w.state.scans = [
    claudeScan({
      settings: {
        kind: 'text',
        source: '/person/.claude/settings.json',
        text: JSON.stringify({
          env: { ANTHROPIC_BASE_URL: 'https://gate.example.test', ANTHROPIC_API_KEY: SECRET_VALUE },
        }),
        bytes: 80,
      },
    }),
    codexScan(),
  ];
  changes.refuseStage(new LoginChangeError('login_change_refused', 'not like this'));
  const change = IMPORT();
  await w.service.executors.setup.describe(change, MACHINE);
  const refused = await catalogRefusal(w.service.executors.setup.execute(change, MACHINE), 'fleet_change_refused');
  should(refused.message).equal('Logins would not take the login claude-gateway: not like this. Nothing was changed.');
  should(w.secrets.size).equal(0);
  should(w.applied).have.length(0);
});

it('binds a reused Vault key to the login on retry', async () => {
  type LoginEnvImport = NonNullable<FleetSetupServiceDeps['loginEnvImport']>;
  const requests: Parameters<LoginEnvImport['import']>[0][] = [];
  const port: LoginEnvImport = {
    import: async request => {
      requests.push(request);
      return {
        outcome: 'written',
        added: request.minted.map(entry => entry.name),
        kept: [],
        skipped: [],
        sentences: [],
      };
    },
  };
  const { service, state, secrets } = world({ overrides: { loginEnvImport: port } });
  state.scans = [
    claudeScan({
      settings: {
        kind: 'text',
        source: '/person/.claude/settings.json',
        text: JSON.stringify({ env: { ANTHROPIC_API_KEY: SECRET_VALUE } }),
        bytes: 80,
      },
    }),
    codexScan(),
  ];
  const change = IMPORT();
  const apply = state.apply;
  state.apply = async () => {
    throw new Error('the manifest could not be written');
  };
  await service.executors.setup.describe(change, MACHINE);
  await catalogRefusal(service.executors.setup.execute(change, MACHINE), 'fleet_change_failed');
  should([...secrets.keys()]).eql(['ANTHROPIC_API_KEY']);
  should(requests).length(0);
  state.apply = apply;

  const { summary } = await importOnce(service, change);

  should([...secrets.keys()]).eql(['ANTHROPIC_API_KEY']);
  should(summary).containEql('Reused from an earlier import: ANTHROPIC_API_KEY.');
  should(requests).length(1);
  should(requests[0]?.minted).eql([{ name: 'ANTHROPIC_API_KEY', secretName: 'ANTHROPIC_API_KEY' }]);
});

describe('the setup.import executor keeps what the person made or edited (end B2)', () => {
  it('should keep the etag of an ordinary owner write that names no created item, and hand it back on each successive update', async () => {
    // Arrange — the MCP owner answers only an etag (no `created`), a new one at every write.
    let writes = 0;
    const door = reportingOwners(write =>
      write.kind === 'mcp'
        ? { outcome: 'written', etags: { [write.name]: `etag-${++writes}` } }
        : { outcome: 'written' },
    );
    const { service, applied, state } = world({ overrides: { components: door.components } });
    door.bind(state);
    state.scans = settingsHost();
    await importOnce(service);
    const recordEtags = (): Record<string, string> | undefined =>
      (
        JSON.parse(state.assets[RECORD_PATH] ?? '{}') as {
          components: Record<string, { etags?: Record<string, string> }>;
        }
      ).components['mcp/github']?.etags;
    const settle = (index: number): void => {
      const documents = applied[index]?.documents ?? [];
      for (const document of documents) state.assets[document.path] = document.content;
      state.reading = door.readingOf(documents);
    };
    settle(0);
    const hostWith = (marker: string): readonly HostHarnessScan[] => {
      const text = MCP_JSON.replace('server-github', marker);
      return [
        claudeScan({
          settings: { kind: 'text', source: '/person/.claude/settings.json', text: HOST_SETTINGS, bytes: 9 },
          mcp: { kind: 'text', source: '/person/.claude.json', text, bytes: text.length },
        }),
        codexScan(),
      ];
    };

    // Assert — the first import's etag reached the record
    should(recordEtags()).eql({ github: 'etag-1' });

    // Act — two accepted updates in a row
    state.scans = hostWith('server-github-v2');
    const before = door.calls.length;
    await importOnce(service, IMPORT({ acceptedUpdates: ['mcp/github'], addDuplicates: true }));
    settle(1);
    state.scans = hostWith('server-github-v3');
    await importOnce(service, IMPORT({ acceptedUpdates: ['mcp/github'], addDuplicates: true }));

    // Assert — each update was handed the etag the write before it answered, and the record moved on
    const handed = door.calls.slice(before).filter(call => call.kind === 'mcp');
    should(handed.map(call => call.etags)).eql([{ github: 'etag-1' }, { github: 'etag-2' }]);
    settle(2);
    should(recordEtags()).eql({ github: 'etag-3' });
  });

  it('should leave instructions the person edited here alone when the host file changes', async () => {
    // Arrange — one import, then the person rewrites the instructions here and the host CLAUDE.md also changes.
    const { service, applied, state } = world();
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    const imported = modelOfWrites(written);
    const edited = parseAccountModel({
      ...imported,
      components: {
        ...imported.components,
        instructions: {
          ...imported.components.instructions,
          'claude-instructions': {
            ...imported.components.instructions['claude-instructions'],
            text: 'MY OWN WORDS, written here.\n',
          },
        },
      },
    });
    state.reading = configReading(edited, 'rev-2');
    state.scans = [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kinder.\n', bytes: 11 },
      }),
      codexScan(),
    ];

    // Act
    const offered = (await service.scan()).updates.map(update => update.reference);
    const change = IMPORT({ acceptedUpdates: ['instructions/claude-instructions'], addDuplicates: true });
    const refusal = await catalogRefusal(service.executors.setup.describe(change, MACHINE), 'fleet_change_refused');

    // Assert — nothing is offered, and accepting one anyway writes none of the host's text over the person's
    should(offered).eql([]);
    should(refusal.message).containEql('no newer version of instructions/claude-instructions');
    should(applied).have.length(1);
  });

  it('should still offer a host instructions change when the local text is as the import left it', async () => {
    // Arrange
    const { service, applied, state } = world();
    await importOnce(service);
    const written = applied[0]?.documents ?? [];
    for (const document of written) state.assets[document.path] = document.content;
    state.reading = configReading(modelOfWrites(written), 'rev-2');
    state.scans = [
      claudeScan({
        instructions: { kind: 'text', source: '/person/.claude/CLAUDE.md', text: 'Be kinder.\n', bytes: 11 },
      }),
      codexScan(),
    ];

    // Act
    const offered = (await service.scan()).updates.map(update => update.reference);

    // Assert
    should(offered).eql(['instructions/claude-instructions']);
  });
});

describe('--only skills is configuration only', () => {
  /** A machine one import set up, plus a hand-built profile and runtime of Claude's that carry no skills layer yet. */
  async function lived() {
    const w = world();
    await importOnce(w.service);
    const written = w.applied[0]?.documents ?? [];
    for (const document of written) w.state.assets[document.path] = document.content;
    const first = modelOfWrites(written);
    const credential = Object.keys(first.credentials)[0] ?? '';
    w.state.reading = configReading(
      parseAccountModel({
        ...first,
        profiles: { ...first.profiles, lean: { layers: ['instructions/ferretry-work-alone'] } },
        runtimes: { ...first.runtimes, 'claude-lean': { credential, profile: 'lean' } },
      }),
      'rev-2',
    );
    w.applied.length = 0;
    return w;
  }

  it('should add the skills layer to a profile in use through the config writer, with no fleet plan and no record rewrite', async () => {
    const w = await lived();
    const record = w.state.assets[RECORD_PATH];
    const change = IMPORT({ only: 'skills' });
    should(await w.service.executors.setup.describe(change, MACHINE)).containEql('Profile lean gains skills/');
    await w.service.executors.setup.execute(change, MACHINE);
    // No fleet plan: no settings, no homes, no manifest.
    should(w.applied).deepEqual([]);
    should(w.configWrites).have.length(1);
    should(configTextOf(w.configWrites[0] ?? [])).containEql('"lean"');
    // The record said what it already said, so its file is not written again.
    should(w.state.assets[RECORD_PATH]).equal(record);
    should(w.state.baseWrites).deepEqual([]);
  });
  it('should say the profile it left alone, and why, when that is all there is, instead of "Nothing new to import"', async () => {
    const w = await lived();
    // Codex's runtime uses the same profile, so the Claude-only skills layer would make it Claude's alone.
    const model = w.state.reading.model;
    w.state.reading = configReading(
      parseAccountModel({
        ...model,
        credentials: { ...model.credentials, 'codex-you': { harness: 'codex', store: 'host' } },
        profiles: { ...model.profiles, lean: { layers: ['instructions/ferretry-work-alone'] } },
        runtimes: { ...model.runtimes, 'codex-lean': { credential: 'codex-you', profile: 'lean' } },
      }),
      'rev-3',
    );
    const refusal = await catalogRefusal(
      w.service.executors.setup.describe(IMPORT({ only: 'skills', include: ['claude-code'] }), MACHINE),
      'fleet_change_refused',
    );
    should(refusal.message).containEql('Profile lean was left as it is');
    should(refusal.message).endWith('Nothing else was imported.');
    // Without the flag the plain words stay.
    should(nothingToAdd({}, undefined, [{ text: 'x', leftAlone: true }])).equal('Nothing new to import.');
    should(nothingToAdd(undefined, 'skills', [])).equal('Nothing was found to import.');
    should(nothingToAdd({}, 'skills', [{ text: 'Not imported (--only skills): settings/x.' }])).equal(
      'Nothing new to import.',
    );
  });

  it('should write the record only when its bytes differ, and read the configuration again only after writing it', async () => {
    const calls: string[] = [];
    let record: string | undefined = 'same';
    const deps = (reload: () => Promise<unknown>) => ({
      catalog: {
        configWriter: {
          write: async (documents: readonly FleetDocumentWrite[]) => {
            calls.push(`write ${documents.map(document => document.path).join(',')}`);
          },
        },
        document: async () => {
          calls.push('reload');
          return await reload();
        },
      },
      cloneBase: {
        update: async (_path: string, change: (current: string | undefined) => string | undefined) => {
          const next = change(record);
          calls.push(`record ${next === undefined ? 'kept' : 'written'}`);
          if (next !== undefined) record = next;
          return next !== undefined;
        },
      },
    });
    const document = (path: string, content: string): FleetDocumentWrite => ({ path, content, mode: 0o600 });
    const lives: number[] = [];
    const caller = { live: () => lives.push(1) } as unknown as ExecutorCaller;
    // A record that is already what it would be: kept. A profile only: written, then read again (a failed reload is not a failure).
    await writeConfigOnly(
      deps(async () => await Promise.reject(new Error('down'))),
      '/r',
      [document('/c/profiles/a.yaml', 'a'), document('/r', 'same')],
      caller,
    );
    should(calls).deepEqual(['write /c/profiles/a.yaml', 'reload', 'record kept']);
    should(lives).have.length(2);
    // A record that changed alone: no configuration is written, nothing is read again.
    calls.length = 0;
    await writeConfigOnly(
      deps(async () => undefined),
      '/r',
      [document('/r', 'new')],
      undefined,
    );
    should(calls).deepEqual(['record written']);
    should(record).equal('new');
  });
});

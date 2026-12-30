import { describe, it } from 'bun:test';
import { codexLoginProvider } from '@ferretry/plugin-logins/contract';
import should from 'should';
import { AGENT_BASE_INSTRUCTION, tomlString } from '../../../daemon/lib/account/fixed-layer.ts';
import { EMPTY_RUNTIME_IDS, type RuntimeIds } from '../../../daemon/lib/account/ids.ts';
import {
  FIXED_SETTINGS_FILE,
  FleetMaterialiseError,
  MATERIALISED_RECORD_FILE,
  type MaterialiseInput,
  materialiseFleet,
  RUNTIME_STATE_DIRECTORY,
} from '../../../daemon/lib/account/materialise.ts';
import { type AccountModel, type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { launchModelEnvironment } from '../../../daemon/lib/launch-model.ts';
import { starterModelsOf } from '../../../daemon/lib/models/catalog.ts';
import { builtInModelCatalogs, builtInPresets } from './fixtures/built-ins.ts';
import type { FleetLayout, FleetModelApplyPlan, FleetWriteOperation } from '../../../daemon/lib/provisioning.ts';
import { MANAGED_MARKER, shellQuote } from '../../../daemon/lib/wrappers.ts';
import { REAL_KITS, realKitsAt } from '../../support/real-kits.ts';

const LAYOUT: FleetLayout = {
  stateHome: '/fy',
  userHome: '/home/person',
  fleetDirectory: '/fy/fleet',
  binDirectory: '/fy/fleet/bin',
  homesDirectory: '/fy/fleet/homes',
  assetsDirectory: '/fy/fleet/assets',
  manifestPath: '/fy/fleet/manifest.json',
  defaultHomeDirectories: ['/home/person/.claude', '/home/person/.codex'],
};

const ID_A = '00000000-0000-4000-8000-00000000000a';
const ID_B = '00000000-0000-4000-8000-00000000000b';
const ID_C = '00000000-0000-4000-8000-00000000000c';
const HOME_A = `/fy/fleet/homes/${ID_A}`;
const HOME_B = `/fy/fleet/homes/${ID_B}`;

/** Where Logins keeps the Ferretry-kept logins these models name (`LoginsApi.launchStores`): never under the fleet directory. */
const LOGIN_STORES: NonNullable<MaterialiseInput['loginStores']> = [
  { id: 'claude-you', variables: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/fy/state/logins/credentials/claude-you' } },
  { id: 'codex-work', variables: {}, signInFile: '/fy/state/logins/credentials/codex-work/auth.json' },
];

const COMPONENTS = {
  instructions: { main: { file: 'components/instructions/main.md' } },
  mcp: { github: { command: 'npx', args: ['server-github'], env: { GITHUB_TOKEN: '${secret:GH_TOKEN}' } } },
  skills: { mine: { items: ['review'] } },
  modelSets: {
    claude: { models: ['claude-opus-5-5', 'claude-sonnet-5-5'], default: 'claude-opus-5-5' },
    codex: { models: ['gpt-6'], default: 'gpt-6' },
  },
} satisfies AccountModelDocument['components'];

const DEFAULT_LAYERS = ['instructions/main', 'mcp/github', 'skills/mine', 'modelSets/claude', 'modelSets/codex'];

/** A two-runtime machine: Claude on the person's own login, Codex on a login Ferretry keeps. */
const modelOf = (overrides: Partial<AccountModelDocument> = {}): AccountModel =>
  parseAccountModel({
    version: 1,
    credentials: {
      'claude-you': { harness: 'claude', store: 'host' },
      'codex-work': { harness: 'codex', store: 'ferretry' },
    },
    components: COMPONENTS,
    profiles: { default: { layers: DEFAULT_LAYERS } },
    runtimes: {
      'claude-default': { credential: 'claude-you', profile: 'default' },
      'codex-default': { credential: 'codex-work', profile: 'default' },
    },
    ...overrides,
  });

/** Mints ids in order, so a test knows which runtime gets which. */
const minter = (...ids: string[]) => {
  const queue = [...ids];
  return () => queue.shift() ?? 'exhausted';
};

const plan = (model: AccountModel, overrides: Partial<MaterialiseInput> = {}): FleetModelApplyPlan =>
  materialiseFleet({
    model,
    layout: LAYOUT,
    ids: EMPTY_RUNTIME_IDS,
    mint: minter(ID_A, ID_B, ID_C),
    generatedAt: '2026-10-13T08:00:00.000Z',
    claudeStatusline: own => (own === undefined ? "'fy' statusline" : `'fy' statusline --then '${own}'`),
    fyCommand: '/opt/ferretry/bin/fy',
    hostCodexHome: '/home/person/.codex',
    acceptsAutoPermissionMode: true,
    loginStores: LOGIN_STORES,
    kits: REAL_KITS,
    ...overrides,
  });

const at = (result: FleetModelApplyPlan, path: string): FleetWriteOperation[] =>
  result.operations.filter(operation => operation.path === path);

const only = (result: FleetModelApplyPlan, path: string): FleetWriteOperation => {
  const found = at(result, path);
  should(found).have.length(1);
  return found[0] as FleetWriteOperation;
};

const wrapperOf = (result: FleetModelApplyPlan, name: string): string => {
  const operation = only(result, `/fy/fleet/bin/${name}`);
  if (operation.kind !== 'file') throw new Error(`${name} is not a file`);
  return operation.content;
};

/** The block a wrapper runs only for a ferret started in auto mode (`FY_SESSION_MODE=auto`), or `''` when it has none. */
const AUTO_BLOCK = /\n# A ferret started in auto mode[\s\S]*?\nfi\n/u;
const autoBlockOf = (wrapper: string): string => AUTO_BLOCK.exec(wrapper)?.[0] ?? '';
/** What the person's own run, and an interactive ferret, gets: the wrapper without its auto block. */
const interactivePart = (wrapper: string): string => wrapper.replace(AUTO_BLOCK, '');
/** The auto block's own `exec …` line, as the old agent wrapper ended: from `exec` to the end of the line. */
const autoExec = (wrapper: string): string =>
  autoBlockOf(wrapper)
    .replace(/^[\s\S]*\n {2}exec /u, 'exec ')
    .replace(/\nfi\n$/u, '\n');

const failure = (run: () => unknown): FleetMaterialiseError => {
  try {
    run();
  } catch (error) {
    if (error instanceof FleetMaterialiseError) return error;
    throw error;
  }
  throw new Error('expected the plan to be refused');
};

describe('materialiseFleet', () => {
  it('should give the autonomous layer to a ferret started in auto mode and NOTHING of it to the interactive launch', () => {
    // Arrange / Act
    const result = plan(modelOf());

    // Assert — a runtime has no agent flag: the launch mode decides.
    for (const name of ['claude-default', 'codex-default']) {
      const wrapper = wrapperOf(result, name);
      should(/permission|sandbox_mode/.test(autoBlockOf(wrapper))).be.true();
      should(autoBlockOf(wrapper)).containEql('$_fy_sections').and.containEql('FY_SESSION_MODE');
      // The person's own run and an interactive ferret: the harness's own permissions, no seeding, no trust, no sections.
      const interactive = interactivePart(wrapper);
      for (const word of [
        'permission',
        'sandbox_mode',
        '_fy_sections',
        'trust_level',
        'hasTrustDialogAccepted',
        'FY_SEED',
      ])
        should(interactive).not.containEql(word);
    }
  });

  it('should write an interactive launch and settings byte-identical to what a runtime with no fixed layer got', () => {
    // Arrange / Act
    const result = plan(modelOf());

    // Assert — the shared home's settings carry the profile only; the fixed layer lives in the auto block and its overlay file.
    const settings = result.operations.filter(
      operation => operation.kind === 'settings' && operation.path === `${HOME_A}/settings.json`,
    );
    should(JSON.stringify(settings)).not.containEql('bypassPermissions');
    should(JSON.stringify(settings)).not.containEql('skipDangerousModePermissionPrompt');
    should(interactivePart(wrapperOf(result, 'claude-default'))).endWith(
      `exec claude '--model' 'claude-opus-5-5' "$@"\n`,
    );
  });

  it('should mint an id per runtime and write ids.json inside the same plan', () => {
    // Arrange / Act
    const result = plan(modelOf());

    // Assert
    should(result.ids.runtimes).eql({
      'claude-default': { id: ID_A, formerNames: [] },
      'codex-default': { id: ID_B, formerNames: [] },
    });
    const ids = only(result, '/fy/fleet/ids.json');
    should(ids).match({ kind: 'file', mode: 0o600 });
    should(JSON.parse((ids as { content: string }).content).runtimes['claude-default'].id).equal(ID_A);
  });

  it('should keep an existing id and put a migrated runtime in the config directory it already has', () => {
    // Arrange
    const ids: RuntimeIds = {
      version: 1,
      runtimes: { 'claude-default': { id: ID_C, formerNames: ['claude-old'], home: 'claude-default' } },
    };

    // Act
    const result = plan(modelOf(), { ids });

    // Assert
    should(result.ids.runtimes['claude-default']).eql({
      id: ID_C,
      formerNames: ['claude-old'],
      home: 'claude-default',
    });
    should(at(result, '/fy/fleet/homes/claude-default')).not.be.empty();
    should(result.manifest.runtimes?.[0]).match({ id: ID_C, name: 'claude-default' });
  });

  it('should refuse two runtimes recorded with one config directory', () => {
    // Arrange
    const ids: RuntimeIds = {
      version: 1,
      runtimes: {
        'claude-default': { id: ID_A, formerNames: [], home: 'shared' },
        'codex-default': { id: ID_B, formerNames: [], home: 'shared' },
      },
    };

    // Act
    const error = failure(() => plan(modelOf(), { ids }));

    // Assert
    should(error.problems).eql([
      {
        runtime: 'codex-default',
        message: `its config directory /fy/fleet/homes/shared is already runtime "claude-default"'s`,
      },
    ]);
    should(error.message).startWith('the fleet cannot be applied: codex-default: its config directory');
  });

  it('should create the fleet directories and the Codex SQLite pool, and no directory for a Ferretry-kept login (Logins keeps its own)', () => {
    // Act
    const result = plan(modelOf());

    // Assert
    should(result.operations.slice(0, 3)).eql([
      { kind: 'directory', path: '/fy/fleet', mode: 0o700 },
      { kind: 'directory', path: '/fy/fleet/bin', mode: 0o700 },
      { kind: 'directory', path: '/fy/fleet/homes', mode: 0o700 },
    ]);
    should(at(result, '/fy/fleet/credentials/codex-work')).be.empty();
    should(at(result, '/fy/state/logins/credentials/codex-work')).be.empty();
    should(at(result, '/fy/fleet/credentials/claude-you')).be.empty();
    should(only(result, '/fy/fleet/shared/codex/sqlite')).match({ kind: 'directory', mode: 0o700 });
  });

  it('should leave the Codex SQLite pool alone on a machine with no Codex runtime', () => {
    // Arrange
    const model = modelOf({ runtimes: { 'claude-default': { credential: 'claude-you', profile: 'default' } } });

    // Act / Assert
    should(at(plan(model), '/fy/fleet/shared/codex/sqlite')).be.empty();
  });

  it('should materialise a Claude config directory with links, the narrowed sweep and the record last', () => {
    // Act
    const result = plan(modelOf());
    const inHome = result.operations.filter(operation => operation.path.startsWith(HOME_A));

    // Assert
    should(inHome.map(operation => [operation.kind, operation.path.slice(HOME_A.length)])).eql([
      ['directory', ''],
      ['directory', '/.fy'],
      ['prune-directory', '/.fy'],
      ['prune-directory', ''],
      ['symlink', '/CLAUDE.md'],
      ['directory', '/skills'],
      ['symlink', '/skills/review'],
      ['prune-directory', '/skills'],
      ['settings', '/settings.json'],
      ['settings', '/.claude.json'],
      ['file', '/.fy/fixed.json'],
      ['file', '/.fy/materialised.json'],
    ]);
    should(inHome[3]).eql({
      kind: 'prune-directory',
      path: HOME_A,
      keep: [],
      only: ['hooks'],
      record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
      ownLinksUnder: '/fy/fleet/assets',
    });
    should(inHome[2]).eql({
      kind: 'prune-directory',
      path: `${HOME_A}/.fy`,
      keep: ['materialised.json', 'fixed.json'],
      record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
      recordedAs: RUNTIME_STATE_DIRECTORY,
    });
    should(inHome[4]).eql({
      kind: 'symlink',
      source: '/fy/fleet/assets/components/instructions/main.md',
      path: `${HOME_A}/CLAUDE.md`,
      unlessUnrecorded: {
        record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
        key: 'CLAUDE.md',
        ownLinksUnder: '/fy/fleet/assets',
      },
    });
    should(inHome[6]).eql({
      kind: 'symlink',
      source: '/fy/fleet/assets/skills/review',
      path: `${HOME_A}/skills/review`,
      unlessUnrecorded: {
        record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
        key: 'skills/review',
        ownLinksUnder: '/fy/fleet/assets',
      },
    });
    should(inHome[7]).eql({
      kind: 'prune-directory',
      path: `${HOME_A}/skills`,
      keep: ['review'],
      record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
      recordedAs: 'skills',
      ownLinksUnder: '/fy/fleet/assets/skills',
    });
    should(inHome[8]).eql({
      kind: 'settings',
      path: `${HOME_A}/settings.json`,
      format: 'json',
      layers: [{ from: 'inline', settings: { statusLine: { type: 'command', command: "'fy' statusline" } } }],
      mode: 0o600,
      preserveExisting: true,
      onePair: {
        harness: 'claude',
        home: HOME_A,
        wrapper: '/fy/fleet/bin/claude-default',
        place: 'signed-in',
        flags: [],
      },
      record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
    });
    should(inHome[9]).eql({
      kind: 'settings',
      path: `${HOME_A}/.claude.json`,
      format: 'json',
      layers: [
        {
          from: 'inline',
          settings: {
            mcpServers: {
              github: {
                type: 'stdio',
                command: 'npx',
                args: ['server-github'],
                env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' },
              },
            },
          },
        },
      ],
      mode: 0o600,
      preserveExisting: true,
      replaceKeys: ['mcpServers'],
      record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
      priorMembers: { mcpServers: {} },
    });
    should(inHome[10]).match({ kind: 'file', path: `${HOME_A}/.fy/fixed.json` });
    should(inHome[11]).eql({
      kind: 'file',
      path: `${HOME_A}/.fy/materialised.json`,
      content: '{"version":1,"entries":[".fy/fixed.json","CLAUDE.md","skills/review"]}\n',
      mode: 0o600,
      recordsMaterialised: true,
    });
  });

  it("should leave a Ferretry-kept Codex login's config directory with no link (Logins' file is the kernel's to link) and never sweep .system", () => {
    // Act
    const result = plan(modelOf());

    // Assert
    should(at(result, `${HOME_B}/auth.json`)).be.empty();
    should(at(result, `${HOME_B}/skills`)[0]).eql({ kind: 'directory', path: `${HOME_B}/skills`, mode: 0o700 });
    const sweeps = result.operations.filter(
      operation => operation.kind === 'prune-directory' && operation.path === `${HOME_B}/skills`,
    );
    should(sweeps).eql([
      {
        kind: 'prune-directory',
        path: `${HOME_B}/skills`,
        keep: ['review', '.system'],
        record: `${HOME_B}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
        recordedAs: 'skills',
        ownLinksUnder: '/fy/fleet/assets/skills',
      },
    ]);
    should(only(result, `${HOME_B}/config.toml`)).match({
      kind: 'settings',
      format: 'toml',
      preserveExisting: true,
      layers: [
        {
          from: 'inline',
          settings: {
            mcp_servers: { github: { command: 'npx', args: ['server-github'], env_vars: ['GITHUB_TOKEN'] } },
            cli_auth_credentials_store: 'file',
            sqlite_home: '/fy/fleet/shared/codex/sqlite',
          },
        },
      ],
    });
    should(JSON.parse((only(result, `${HOME_B}/.fy/materialised.json`) as { content: string }).content)).eql({
      version: 1,
      entries: ['AGENTS.md', 'rules/ferretry.rules', 'skills/review'],
    });
  });

  it("should sign a host Codex wrapper in through the person's own auth.json, and publish no link to it", () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'host' },
        'codex-work': { harness: 'codex', store: 'host' },
      },
    });

    // Act
    const result = plan(model);

    // Assert
    should(wrapperOf(result, 'codex-default')).containEql("_fy_auth_target='/home/person/.codex/auth.json'");
    should(at(result, `${HOME_B}/auth.json`)).be.empty();
    should(at(result, '/fy/fleet/credentials/codex-work')).be.empty();
  });

  it('should make a host Codex runtime unlaunchable, not the fleet, when the Codex home cannot be named', () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'host' },
        'codex-work': { harness: 'codex', store: 'host' },
      },
    });

    // Act
    const result = plan(model, { hostCodexHome: undefined });

    // Assert
    const reason =
      'its login "codex-work" cannot be reached: your own Codex home could not be named, because CODEX_HOME is set to a relative path';
    should(wrapperOf(result, 'codex-default')).containEql(
      `echo 'ferretry: codex-default cannot start: ${reason}' >&2\nexit 1`,
    );
    should(wrapperOf(result, 'codex-default')).not.containEql('exec codex');
    should(result.manifest.accounts[1]).match({ available: false, unavailableReason: reason });
    should(at(result, `${HOME_B}/auth.json`)).be.empty();
  });

  it('should write a wrapper that exports the config directory, the credential store and the FY variables', () => {
    // Act
    const wrapper = wrapperOf(plan(modelOf()), 'claude-default');

    // Assert
    should(wrapper.startsWith(`#!/bin/sh\n${MANAGED_MARKER}\n# runtime claude-default ${ID_A} (claude)\n`)).be.true();
    should(wrapper).containEql(`export CLAUDE_CONFIG_DIR='${HOME_A}'`);
    should(wrapper).containEql("export CLAUDE_SECURESTORAGE_CONFIG_DIR=''");
    should(wrapper).containEql("export FY_CREDENTIAL='claude-you'");
    should(wrapper).containEql("export FY_RUNTIME='claude-default'");
    should(wrapper).containEql("export FY_HOME='/fy'");
    should(wrapper).containEql('[ -z "${GITHUB_TOKEN:-}" ]').and.containEql('ferretry: GITHUB_TOKEN is not set');
    should(wrapper).not.match(/export HOME=/);
    should(wrapper).containEql("'/opt/ferretry/bin/fy' history claim --harness claude --pid $$ --from-arguments");
    // The person's own run behaves like their own CLI: no mode, no seeding (the auto block holds those).
    should(interactivePart(wrapper)).not.containEql('--permission-mode');
    should(interactivePart(wrapper)).not.containEql('FY_SEED_FIRST_RUN');
    should(interactivePart(wrapper)).endWith(`exec claude '--model' 'claude-opus-5-5' "$@"\n`);
  });

  it("should export a Ferretry-kept Claude login's own store and the Codex SQLite pool", () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'ferretry' },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
    });

    // Act
    const result = plan(model);

    // Assert
    should(wrapperOf(result, 'claude-default')).containEql(
      "export CLAUDE_SECURESTORAGE_CONFIG_DIR='/fy/state/logins/credentials/claude-you'",
    );
    should(at(result, '/fy/fleet/credentials/claude-you')).be.empty();
    should(wrapperOf(result, 'codex-default')).containEql("export CODEX_SQLITE_HOME='/fy/fleet/shared/codex/sqlite'");
    should(interactivePart(wrapperOf(result, 'codex-default'))).containEql(`exec codex '-c' 'model="gpt-6"' "$@"`);
  });

  it("should export an environment credential's variables and publish only the secret references", () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'environment', env: { ANTHROPIC_API_KEY: '${secret:WORK_KEY}' } },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
      advanced: { secretsFile: '~/.secrets' },
    });

    // Act
    const result = plan(model);

    // Assert
    const wrapper = wrapperOf(result, 'claude-default');
    should(wrapper).containEql('if [ -r "$HOME/.secrets" ]; then');
    should(wrapper)
      .containEql('[ -z "${ANTHROPIC_API_KEY:-}" ]')
      .and.containEql('ferretry: ANTHROPIC_API_KEY is not set');
    should(wrapper).not.containEql('CLAUDE_SECURESTORAGE_CONFIG_DIR');
    should(result.manifest.accounts[0]?.secretEnv).eql({
      ANTHROPIC_API_KEY: '${secret:WORK_KEY}',
      GITHUB_TOKEN: '${secret:GH_TOKEN}',
    });
  });

  it("should launch an environment login on its profile's later third-party model set, not the Claude set before it", () => {
    // Arrange — the `kimi` profile: claude-default's set, then kimi-models, on a hand-made login (no catalog)
    const model = modelOf({
      credentials: {
        'claude-you': {
          harness: 'claude',
          store: 'environment',
          env: { ANTHROPIC_BASE_URL: 'https://loge.example/anthropic', ANTHROPIC_AUTH_TOKEN: 'loge-internal' },
        },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
      components: {
        ...COMPONENTS,
        modelSets: { ...COMPONENTS.modelSets, 'kimi-models': { models: ['kimi-k3'], default: 'kimi-k3' } },
      },
      profiles: { kimi: { layers: ['modelSets/claude', 'modelSets/kimi-models'] } },
      runtimes: { 'claude-kimi': { credential: 'claude-you', profile: 'kimi' } },
    });

    // Act
    const result = plan(model);

    // Assert
    const account = result.manifest.accounts[0];
    should(account?.defaultModel).equal('kimi-k3');
    should(account?.models.map(entry => entry.id)).eql(['kimi-k3']);
    should(wrapperOf(result, 'claude-kimi')).match(/exec claude '--model' 'kimi-k3' /u);
  });

  it("should start a Codex environment login on its model provider, before the profile's own flags", () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'host' },
        'codex-work': {
          harness: 'codex',
          store: 'environment',
          env: { KIMI_API_KEY: '${secret:MOONSHOT_API_KEY}' },
          codexProvider: {
            id: 'kimi',
            name: 'Kimi',
            baseUrl: 'https://api.moonshot.ai/v1',
            keyVariable: 'KIMI_API_KEY',
            model: 'kimi-k3',
          },
        },
      },
      profiles: { default: { layers: DEFAULT_LAYERS }, bare: { layers: ['instructions/main'] } },
      runtimes: {
        'claude-default': { credential: 'claude-you', profile: 'default' },
        'codex-default': { credential: 'codex-work', profile: 'default' },
        'codex-bare': { credential: 'codex-work', profile: 'bare' },
      },
    });

    // Act
    const result = plan(model);

    // Assert — a profile that names a model keeps it; one that names none starts on the provider's
    const named = wrapperOf(result, 'codex-default');
    should(named).containEql(
      `'-c' 'model_providers.kimi.base_url="https://api.moonshot.ai/v1"' '-c' 'model_providers.kimi.env_key="KIMI_API_KEY"'`,
    );
    should(named).containEql(`'model="gpt-6"'`);
    should(named).not.containEql('kimi-k3');
    should(wrapperOf(result, 'codex-bare')).containEql(`'-c' 'model_provider="kimi"' '-c' 'model="kimi-k3"'`);
    should(result.manifest.accounts.find(account => account.displayName === 'codex-default')?.secretEnv).eql({
      GITHUB_TOKEN: '${secret:GH_TOKEN}',
      KIMI_API_KEY: '${secret:MOONSHOT_API_KEY}',
    });
  });

  it('should start the wrapper on exactly the flags a ferret’s start takes from the login’s template (one builder)', () => {
    // Arrange — one login (made up), seen two ways: as the model the wrapper is planned from, and as the template Logins publishes
    const codexProvider = {
      id: 'kimi',
      name: 'Kimi',
      baseUrl: 'https://api.moonshot.ai/v1',
      keyVariable: 'KIMI_API_KEY',
    };
    const env = { KIMI_API_KEY: '${secret:MOONSHOT_API_KEY}' };
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'host' },
        'codex-work': { harness: 'codex', store: 'environment', env, codexProvider },
      },
    });

    // Act
    const wrapper = wrapperOf(plan(model), 'codex-default');
    const ferret = codexLoginProvider({ kind: 'templates', id: 'codex-work', harness: 'codex', env, codexProvider });

    // Assert — flag for flag, in the same order, and never the key
    should(ferret?.kind).eql('provider');
    const words = (ferret?.kind === 'provider' ? ferret.args : []).map(word => `'${word}'`).join(' ');
    should(wrapper).containEql(words);
    should(words).not.containEql('MOONSHOT');
  });

  it('should keep a runtime from launching when its Codex provider cannot be put together, and say why', () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'host' },
        'codex-work': {
          harness: 'codex',
          store: 'environment',
          env: { RESOURCE: 'not a host', AZURE_OPENAI_API_KEY: '${secret:AZURE_OPENAI_API_KEY}' },
          codexProvider: {
            id: 'azure-openai',
            name: 'Azure OpenAI',
            baseUrl: 'https://{RESOURCE}.openai.azure.com/openai/v1',
            keyVariable: 'AZURE_OPENAI_API_KEY',
          },
        },
      },
    });

    // Act
    const result = plan(model);

    // Assert
    const row = result.manifest.accounts.find(account => account.kind === 'codex');
    should(row?.available).be.false();
    should(row?.unavailableReason).match(/its login "codex-work" cannot launch: .*RESOURCE/u);
  });

  it('should hand a cloud credential reference over by name, never a copy', () => {
    // Arrange
    const model = modelOf({
      credentials: {
        'claude-you': {
          harness: 'claude',
          store: 'environment',
          env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' },
          cloudCredential: 'aws-profile:acme',
        },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
    });

    // Act
    const wrapper = wrapperOf(plan(model), 'claude-default');

    // Assert
    should(wrapper).containEql(`export AWS_PROFILE='acme'`);
  });

  it('should publish each runtime and a version-1 account row beside it', () => {
    // Act
    const result = plan(modelOf({ runtimes: { 'claude-default': { credential: 'claude-you', profile: 'default' } } }));

    // Assert
    should(result.manifest.runtimes).eql([
      {
        id: ID_A,
        name: 'claude-default',
        harness: 'claude',
        credential: 'claude-you',
        profile: 'default',
        wrapper: '/fy/fleet/bin/claude-default',
        models: [
          { id: 'claude-opus-5-5', available: true },
          { id: 'claude-sonnet-5-5', available: true },
        ],
        defaultModel: 'claude-opus-5-5',
      },
    ]);
    should(result.manifest.accounts).eql([
      {
        id: ID_A,
        kind: 'claude',
        mode: 'auto',
        wrapper: '/fy/fleet/bin/claude-default',
        home: HOME_A,
        displayName: 'claude-default',
        defaultModel: 'claude-opus-5-5',
        models: [
          { id: 'claude-opus-5-5', available: true },
          { id: 'claude-sonnet-5-5', available: true },
        ],
        available: true,
        unavailableReason: null,
        secretEnv: { GITHUB_TOKEN: '${secret:GH_TOKEN}' },
        beside: { place: 'signed-in', leftOut: [] },
      },
    ]);
    should(result.manifestPath).equal('/fy/fleet/manifest.json');
  });

  it('should launch on a third-party model set that follows the Claude set in the profile (B191)', () => {
    // Arrange — an environment login with no catalog, profile = claude set, then a kimi set
    const model = modelOf({
      credentials: {
        'claude-you': {
          harness: 'claude',
          store: 'environment',
          env: { ANTHROPIC_BASE_URL: 'https://loge.example/anthropic', ANTHROPIC_AUTH_TOKEN: 'loge-internal' },
        },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
      components: {
        ...COMPONENTS,
        modelSets: { ...COMPONENTS.modelSets, kimi: { models: ['kimi-k3'], default: 'kimi-k3' } },
      },
      profiles: { default: { layers: [...DEFAULT_LAYERS.slice(0, 3), 'modelSets/claude', 'modelSets/kimi'] } },
    });

    // Act
    const result = plan(model);

    // Assert
    const account = result.manifest.accounts[0];
    should(account?.defaultModel).equal('kimi-k3');
    should(account?.models.map(m => m.id)).eql(['kimi-k3']);
    should(wrapperOf(result, 'claude-default')).containEql("'--model' 'kimi-k3'");
  });

  it('should publish a runtime’s compaction default: its own, else its profile’s, else nothing', () => {
    // Arrange
    const model = modelOf({
      profiles: {
        default: { layers: DEFAULT_LAYERS },
        lead: { layers: DEFAULT_LAYERS, compactAt: 250_000 },
      },
      runtimes: {
        'claude-plain': { credential: 'claude-you', profile: 'default' },
        'claude-lead': { credential: 'claude-you', profile: 'lead' },
        'claude-own': { credential: 'claude-you', profile: 'lead', compactAt: 400_000 },
        'codex-auto': { credential: 'codex-work', profile: 'lead', compactAt: 'auto' },
      },
    });

    // Act
    const result = plan(model, { mint: minter(ID_A, ID_B, ID_C, '00000000-0000-4000-8000-00000000000d') });

    // Assert
    const byName = (name: string) => result.manifest.runtimes?.find(runtime => runtime.name === name);
    should(byName('claude-plain')?.compactAt).be.undefined();
    should(byName('claude-lead')?.compactAt).equal(250_000);
    should(byName('claude-own')?.compactAt).equal(400_000);
    should(byName('codex-auto')?.compactAt).equal('auto');
    should(result.manifest.accounts?.find(account => account.displayName === 'claude-lead')?.compactAt).equal(250_000);
  });

  it('should strike out a model the credential cannot use and fall back to one it can (E23)', () => {
    // Act
    const result = plan(modelOf(), { availableModels: { 'claude-you': ['claude-sonnet-5-5'] } });

    // Assert
    should(result.manifest.runtimes?.[0]).match({
      models: [
        { id: 'claude-opus-5-5', available: false, unavailableReason: 'Not available on this login' },
        { id: 'claude-sonnet-5-5', available: true },
      ],
      defaultModel: 'claude-sonnet-5-5',
    });
    should(wrapperOf(result, 'claude-default')).containEql("'--model' 'claude-sonnet-5-5'");
  });

  it('should publish a runtime with no model set as one the old account surface cannot start', () => {
    // Arrange
    const model = modelOf({ profiles: { default: { layers: ['instructions/main'] } } });

    // Act
    const result = plan(model);

    // Assert
    should(result.manifest.runtimes?.[0]).match({ models: [], defaultModel: null });
    should(result.manifest.accounts[0]).match({
      available: false,
      unavailableReason: 'profile "default" names no model it can use',
    });
    should(interactivePart(wrapperOf(result, 'claude-default'))).endWith('exec claude "$@"\n');
  });

  it('should publish a derived runtime that is refused as unavailable with the refusal, and its wrapper says why', () => {
    // Arrange: a pinned model no catalog offers any more (or pins nobody could read) is a refusal on the runtime.
    const reason = 'provider-old is no longer offered for claude-you; pick a model or use Update now';
    const base = modelOf();
    const model = {
      ...base,
      runtimes: { ...base.runtimes, 'claude-default': { ...base.runtimes['claude-default'], refused: reason } },
    } as AccountModel;

    // Act
    const result = plan(model);

    // Assert: refused, with the sentence; the runtime that is not refused still launches.
    should(result.manifest.accounts[0]).match({ available: false, unavailableReason: reason });
    should(result.manifest.accounts[1]).match({ available: true, unavailableReason: null });
    should(wrapperOf(result, 'claude-default')).containEql(reason);
  });

  it('should refuse, never fall back to a plain command, for the harness whose tool could not be looked for', () => {
    // Act
    const result = plan(modelOf(), { notLookedFor: ['claude'] });

    // Assert: the sentence in the row and in the wrapper; the other harness still launches.
    const reason = 'Ferretry could not look for Claude Code on this machine; it looks again by itself';
    should(result.manifest.accounts[0]).match({ available: false, unavailableReason: reason });
    should(result.manifest.accounts[1]).match({ available: true, unavailableReason: null });
    should(wrapperOf(result, 'claude-default'))
      .containEql(`echo 'ferretry: claude-default cannot start: ${reason}' >&2\nexit 1`)
      .and.not.containEql('exec claude');
  });

  it('should have each wrapper exec the harness path the caller resolved, per harness', () => {
    // Arrange
    const model = modelOf();

    // Act
    const located = plan(model, { harnessCommands: { claude: '/opt/h/claude' } });
    const unlocated = plan(model);

    // Assert
    should(wrapperOf(located, 'claude-default')).containEql(`exec '/opt/h/claude' `);
    should(wrapperOf(located, 'codex-default')).containEql('exec codex ');
    should(wrapperOf(unlocated, 'claude-default')).containEql('exec claude ');
  });

  it('should pool every harness, every runtime of it included', () => {
    // Act / Assert
    should(plan(modelOf()).sharedHistoryRequests).eql([
      { kind: 'claude', poolRoot: '/fy/fleet/shared', homes: [{ account: ID_A, path: HOME_A }] },
      { kind: 'codex', poolRoot: '/fy/fleet/shared', homes: [{ account: ID_B, path: HOME_B }] },
    ]);
  });

  it('should sweep stale wrappers from the bin directory, keeping every runtime and command', () => {
    // Arrange
    const model = modelOf({
      advanced: {
        commands: [{ wrapper: 'review', runtime: 'claude-default', flags: ['--agent', 'reviewer'] }],
        aliases: {
          fast: { claude: '--model  haiku', codex: ['-m', 'gpt-6-mini'] },
          deep: { codex: ['-c', 'effort=high'] },
        },
      },
    });

    // Act
    const result = plan(model);

    // Assert
    should(result.operations.at(-1)).eql({
      kind: 'prune',
      path: '/fy/fleet/bin',
      marker: MANAGED_MARKER,
      keep: [
        'claude-default',
        'codex-default',
        'review',
        'deep-codex-default',
        'fast-claude-default',
        'fast-codex-default',
      ],
    });
    should(wrapperOf(result, 'review')).containEql(`exec '/fy/fleet/bin/claude-default' '--agent' 'reviewer' "$@"`);
    should(wrapperOf(result, 'fast-claude-default')).containEql(
      `exec '/fy/fleet/bin/claude-default' '--model' 'haiku' "$@"`,
    );
    should(wrapperOf(result, 'fast-codex-default')).containEql(`'-m' 'gpt-6-mini'`);
    should(at(result, '/fy/fleet/bin/deep-claude-default')).be.empty();
  });

  it('should refuse a command and an alias that would be one executable', () => {
    // Arrange
    const model = modelOf({
      runtimes: {
        'claude-default': { credential: 'claude-you', profile: 'default' },
        'x-claude-default': { credential: 'claude-you', profile: 'default' },
      },
      advanced: { aliases: { x: { claude: '--verbose' } } },
    });

    // Act
    const error = failure(() => plan(model));

    // Assert
    should(error.problems).eql([
      {
        runtime: 'x-claude-default',
        message: 'alias x and runtime x-claude-default would both be the executable "x-claude-default"',
      },
    ]);
  });

  describe('agent runtimes', () => {
    const agents = (): AccountModel =>
      modelOf({
        runtimes: {
          'claude-agent': { credential: 'claude-you', profile: 'default' },
          'codex-agent': { credential: 'codex-work', profile: 'default' },
        },
      });

    it('should launch a Claude agent with an explicit Auto mode and re-assert trust and onboarding', () => {
      // Act
      const result = plan(agents(), { kits: realKitsAt('auto') });
      const wrapper = wrapperOf(result, 'claude-agent');

      // Assert — the overlay names the mode too, so no one-shot dialog offers to change it.
      const overlay = `${HOME_A}/.fy/${FIXED_SETTINGS_FILE}`;
      should(wrapper).containEql('FY_SEED_FIRST_RUN');
      should(wrapper).containEql('hasSeenAutoDefaultNudge');
      should(autoExec(wrapper)).endWith(
        `exec claude '--model' 'claude-opus-5-5' '--permission-mode' 'auto' '--mcp-config={"mcpServers":{"ferretry":{"type":"stdio","command":"/opt/ferretry/bin/fy","args":["mcp","serve"],"env":{"FY_TOKEN":""}}}}' ${shellQuote(`--append-system-prompt=${AGENT_BASE_INSTRUCTION('fy')}`)}"$_fy_sections" '--settings' '${overlay}' "$@"\n`,
      );
      should(JSON.parse((only(result, overlay) as { content: string }).content)).eql({
        permissions: { defaultMode: 'auto', deny: ['Bash(pkill:*)', 'Bash(killall:*)'] },
        remoteControlAtStartup: false,
        skipAutoPermissionPrompt: true,
      });
      // The shared home's settings are the profile's alone: the mode is the auto launch's (flag and overlay).
      should(JSON.stringify(only(result, `${HOME_A}/settings.json`))).not.containEql('defaultMode');
    });

    it('should give a Claude agent on Skip the settings overlay and keep the placeholder folder out of every file', () => {
      // Act
      const result = plan(agents(), { kits: realKitsAt('skip') });
      const wrapper = wrapperOf(result, 'claude-agent');

      // Assert
      const overlay = `${HOME_A}/.fy/fixed.json`;
      should(autoExec(wrapper)).endWith(
        `exec claude '--model' 'claude-opus-5-5' '--permission-mode' 'bypassPermissions' '--mcp-config={"mcpServers":{"ferretry":{"type":"stdio","command":"/opt/ferretry/bin/fy","args":["mcp","serve"],"env":{"FY_TOKEN":""}}}}' ${shellQuote(`--append-system-prompt=${AGENT_BASE_INSTRUCTION('fy')}`)}"$_fy_sections" '--settings' '${overlay}' "$@"\n`,
      );
      should(only(result, overlay)).eql({
        kind: 'file',
        path: overlay,
        content: `${JSON.stringify(
          {
            permissions: { defaultMode: 'bypassPermissions', deny: ['Bash(pkill:*)', 'Bash(killall:*)'] },
            remoteControlAtStartup: false,
            skipDangerousModePermissionPrompt: true,
          },
          null,
          2,
        )}\n`,
        mode: 0o600,
        unlessUnrecorded: {
          record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
          key: '.fy/fixed.json',
          byName: true,
        },
      });
      should(
        result.operations.find(operation => operation.path === `${HOME_A}/.fy` && operation.kind === 'prune-directory'),
      ).eql({
        kind: 'prune-directory',
        path: `${HOME_A}/.fy`,
        keep: ['materialised.json', 'fixed.json'],
        record: `${HOME_A}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
        recordedAs: RUNTIME_STATE_DIRECTORY,
      });
      should(JSON.stringify(result.operations)).not.containEql('ferretry-launch-folder');
    });

    it('should launch a Codex agent with its approval and sandbox, trusting the real folder at launch', () => {
      // Act
      const result = plan(agents(), { kits: realKitsAt('auto') });
      const wrapper = wrapperOf(result, 'codex-agent');

      // Assert
      should(autoExec(wrapper)).endWith(
        `exec codex '-c' 'model="gpt-6"' '-c' 'approval_policy="on-request"' '-c' 'sandbox_mode="workspace-write"' '--no-alt-screen' '-c' 'notice={hide_full_access_warning=true,hide_world_writable_warning=true,hide_rate_limit_model_nudge=true,hide_gpt5_1_migration_prompt=true,"hide_gpt-5.1-codex-max_migration_prompt"=true}' '-c' 'mcp_servers.ferretry.command="/opt/ferretry/bin/fy"' '-c' 'mcp_servers.ferretry.args=["mcp","serve"]' '-c' 'mcp_servers.ferretry.env_vars=["FY_HOME","FY_URL","FY_SESSION_ID","FY_SESSION_TOKEN","FY_SESSION_BOARD_CAPABILITY"]' '-c' ${shellQuote(`developer_instructions=${tomlString(AGENT_BASE_INSTRUCTION('fy')).slice(0, -1)}`)}"$_fy_sections"'"' "$@"\n`,
      );
      should(autoBlockOf(wrapper))
        .containEql('set -- -c "projects={$_fy_projects}" "$@"')
        .and.containEql('_fy_level="trusted"');
      should(interactivePart(wrapper)).not.containEql('trust_level');
      should(wrapper).not.containEql('ferretry-launch-folder');
      // The shared home's config.toml is the profile's alone: approval and sandbox are the auto launch's (`-c` flags).
      should(JSON.stringify(only(result, `${HOME_B}/config.toml`))).not.containEql('approval_policy');
      should(JSON.stringify(only(result, `${HOME_B}/config.toml`))).not.containEql('projects');
    });

    it('should default a machine that names no agent permissions to Skip, and materialise bypass wrappers for it', () => {
      // Arrange — a fresh machine: no harness file names a permissionMode
      const model = modelOf({
        runtimes: {
          'claude-agent': { credential: 'claude-you', profile: 'default' },
          'codex-agent': { credential: 'codex-work', profile: 'default' },
        },
      });

      // Act
      const result = plan(model);

      // Assert — a file that says nothing means what ferrets really run: Skip, never Auto
      should(wrapperOf(result, 'claude-agent')).containEql(`'--permission-mode' 'bypassPermissions'`);
      should(wrapperOf(result, 'claude-agent')).not.containEql(`'--permission-mode' 'auto'`);
      should(wrapperOf(result, 'codex-agent')).containEql(`'-c' 'approval_policy="never"'`);
      should(wrapperOf(result, 'codex-agent')).containEql(`'-c' 'sandbox_mode="danger-full-access"'`);
    });

    it('should refuse to launch a Claude agent in Auto mode on a Claude that does not accept it (O4)', () => {
      // Act
      const result = plan(agents(), { kits: realKitsAt('auto'), acceptsAutoPermissionMode: false });

      // Assert
      const wrapper = wrapperOf(result, 'claude-agent');
      // Only the AUTO launch is refused (inside its block); the person's own run and an interactive ferret still start.
      should(autoBlockOf(wrapper)).containEql(
        'ferretry: claude-agent cannot start an auto ferret: Claude Code on this machine does not accept Auto mode',
      );
      should(autoBlockOf(wrapper)).containEql('exit 1').and.not.containEql('exec claude');
      should(interactivePart(wrapper)).containEql('exec claude').and.not.containEql('cannot start');
      // E-245: the runtime stays available for every other mode; only the auto launch carries the refusal.
      should(result.manifest.accounts[0]).match({
        available: true,
        unavailableReason: null,
      });
      should(result.manifest.accounts[0]?.autoRefusal).startWith(
        'Claude Code on this machine does not accept Auto mode',
      );
      should(result.manifest.accounts[1]?.autoRefusal).be.undefined();
      // Codex is unaffected by what Claude accepts.
      should(wrapperOf(result, 'codex-agent')).containEql('exec codex');
    });

    it('should follow the harness files: a Claude that cannot do Auto is no refusal at all while the files say skip', () => {
      // Act — the same Claude, the files say skip
      const result = plan(agents(), { kits: realKitsAt('skip'), acceptsAutoPermissionMode: false });

      // Assert
      should(result.manifest.accounts[0]?.autoRefusal).be.undefined();
      should(autoBlockOf(wrapperOf(result, 'claude-agent'))).not.containEql('cannot start an auto ferret');
    });
  });

  // E-276 PR 2 (addendum 12): a Claude runtime whose plugin gives no kit is unavailable as a WHOLE, not only for auto launches.
  it('should make an environment-backed Claude runtime unavailable, and no Claude wrapper launchable, when only the Codex kit is present', () => {
    // Arrange — an environment login, not the host's own (a host login can be refused for an unrelated credential-store reason).
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'environment', env: { ANTHROPIC_API_KEY: '${secret:WORK_KEY}' } },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
    });
    const codexOnly = new Map([...REAL_KITS].filter(([harness]) => harness === 'codex'));

    // Act
    const result = plan(model, { kits: codexOnly });

    // Assert — Claude is refused by name and never launches; Codex still publishes healthy.
    const reason = 'claude-code is not supported here';
    should(result.manifest.accounts[0]).match({ available: false, unavailableReason: reason });
    should(result.manifest.accounts[0]?.autoRefusal).be.undefined();
    const wrapper = wrapperOf(result, 'claude-default');
    should(wrapper).containEql(`ferretry: claude-default cannot start: ${reason}`).and.containEql('exit 1');
    should(wrapper).not.containEql('exec claude');
    should(result.manifest.accounts[1]).match({ available: true, unavailableReason: null });
    should(wrapperOf(result, 'codex-default')).containEql('exec codex');
  });

  // E-276 PR 3 (addendum 12): the same typed, runtime-wide refusal for a Codex runtime whose plugin gives no kit.
  it('should make an environment-backed Codex runtime unavailable, once and by name, and no Codex wrapper launchable, when only the Claude kit is present', () => {
    // Arrange — an environment login, not the host's own (a host login has its own refusal that would hide this).
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'ferretry' },
        'codex-work': { harness: 'codex', store: 'environment', env: { OPENAI_API_KEY: '${secret:WORK_KEY}' } },
      },
    });
    const claudeOnly = new Map([...REAL_KITS].filter(([harness]) => harness === 'claude'));

    // Act
    const result = plan(model, { kits: claudeOnly });

    // Assert — Codex is refused by name, once, never as an auto refusal, and writes nothing; Claude still publishes healthy.
    const reason = 'codex is not supported here';
    const codex = result.manifest.accounts.find(account => account.displayName === 'codex-default');
    should(codex).match({ available: false, unavailableReason: reason });
    should(codex?.autoRefusal).be.undefined();
    should(codex?.unavailableReason?.split(reason).length).equal(2);
    const wrapper = wrapperOf(result, 'codex-default');
    should(wrapper).containEql(`ferretry: codex-default cannot start: ${reason}`).and.containEql('exit 1');
    should(wrapper).not.containEql('exec codex');
    const claude = result.manifest.accounts.find(account => account.displayName === 'claude-default');
    should(claude).match({ available: true, unavailableReason: null });
    should(wrapperOf(result, 'claude-default')).containEql('exec claude');
  });

  // A project's own `.claude` settings win over a login's environment (v4 before 4.291.9; owner, ^A500). Claude Code ranks
  // a folder's `env` above the process environment and a `--settings` file above the folder, so the ONLY way a login's value
  // could beat a repo's is by being written into a `--settings` file. It never is: the login's variables are the process
  // environment the wrapper exports, and nothing else.
  describe('a login’s environment is not pinned: a project’s .claude env wins (owner, ^A500)', () => {
    const OVERLAY = `${HOME_A}/.fy/${FIXED_SETTINGS_FILE}`;
    const SECRET_VALUE = 'FIXTURE-LOGIN-TOKEN-4471';

    const login = (
      _agent: boolean,
      env: Record<string, string>,
      claudeEnv: Record<string, string> = {},
    ): AccountModel =>
      modelOf({
        credentials: {
          loge: {
            harness: 'claude',
            store: 'environment',
            env,
            ...(Object.keys(claudeEnv).length === 0 ? {} : { claude: { env: claudeEnv } }),
          },
        },
        runtimes: { 'claude-loge': { credential: 'loge', profile: 'default' } },
      });

    const wrapperExports = (wrapper: string): Record<string, string> =>
      Object.fromEntries(
        [...wrapper.matchAll(/^export ([A-Z0-9_]+)='([^']*)'$/gm)].map(match => [match[1], match[2]] as const),
      );

    /** The text of fixed.json when the plan writes one. */
    const fixedText = (result: FleetModelApplyPlan): string | undefined => {
      const found = at(result, OVERLAY);
      const operation = found[0];
      return operation?.kind === 'file' ? operation.content : undefined;
    };

    describe.each([['a runtime', true]] as const)('%s', (_label, agent) => {
      it('should leave a login’s plain env (FOO=1) in the process environment only, with no env in fixed.json', () => {
        // Act
        const result = plan(login(agent, { FOO: '1', ANTHROPIC_AUTH_TOKEN: SECRET_VALUE }));

        // Assert — the wrapper exports it; no fixed.json entry names it; no argument names it.
        const wrapper = wrapperOf(result, 'claude-loge');
        should(wrapperExports(wrapper)).containEql({ FOO: '1' });
        const text = fixedText(result);
        if (agent) should(JSON.parse(text as string)).not.have.property('env');
        else should(text).be.undefined();
        should(text ?? '').not.containEql(SECRET_VALUE);
        should(text ?? '').not.containEql('FOO');
        should(wrapper.slice(wrapper.indexOf('exec claude'))).not.containEql(SECRET_VALUE);
      });

      it('should leave a login’s claude.env literal (BAR) the same: nothing pinned', () => {
        // Act
        const result = plan(login(agent, { ANTHROPIC_AUTH_TOKEN: SECRET_VALUE }, { BAR: 'lit' }));

        // Assert
        should(wrapperExports(wrapperOf(result, 'claude-loge'))).containEql({ BAR: 'lit' });
        const text = fixedText(result);
        if (agent) should(JSON.parse(text as string)).not.have.property('env');
        else should(text).be.undefined();
        should(text ?? '').not.containEql('BAR');
        should(text ?? '').not.containEql('lit');
      });

      it('should give a hand-made login with another address and an opus value a fable slot of the same model', () => {
        const exported = (env: Record<string, string>, claudeEnv: Record<string, string>) =>
          wrapperExports(
            wrapperOf(plan(login(agent, { ANTHROPIC_AUTH_TOKEN: SECRET_VALUE, ...env }, claudeEnv)), 'claude-loge'),
          );
        const maker = { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' };
        // another address + opus value: fable follows it
        should(exported(maker, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4' })).containEql({
          ANTHROPIC_DEFAULT_FABLE_MODEL: 'glm-5.4',
        });
        // another address, no opus value: as today
        should(exported(maker, {})).not.have.property('ANTHROPIC_DEFAULT_FABLE_MODEL');
        // the person’s own fable stays
        should(
          exported(maker, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4', ANTHROPIC_DEFAULT_FABLE_MODEL: 'mine' }),
        ).containEql({
          ANTHROPIC_DEFAULT_FABLE_MODEL: 'mine',
        });
        // an opus value that is itself a Claude name: that proxy serves Claude and may serve the real Fable, so nothing is written
        for (const name of ['claude-opus-5-6', 'anthropic/claude-opus-5-6'])
          should(exported(maker, { ANTHROPIC_DEFAULT_OPUS_MODEL: name })).not.have.property(
            'ANTHROPIC_DEFAULT_FABLE_MODEL',
          );
        // Claude’s own address, and no address: as today
        should(
          exported(
            { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' },
            { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-6' },
          ),
        ).not.have.property('ANTHROPIC_DEFAULT_FABLE_MODEL');
        should(exported({}, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'kimi-k3' })).not.have.property(
          'ANTHROPIC_DEFAULT_FABLE_MODEL',
        );
        // a cloud (Foundry: no address, the person’s own deployments): as today
        should(
          exported({ CLAUDE_CODE_USE_FOUNDRY: '1' }, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'my-deployment' }),
        ).not.have.property('ANTHROPIC_DEFAULT_FABLE_MODEL');
        should(
          exported({ ...maker, CLAUDE_CODE_USE_FOUNDRY: '1' }, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'my-deployment' }),
        ).not.have.property('ANTHROPIC_DEFAULT_FABLE_MODEL');
      });

      it('should leave the catalog’s tier slots (model pins) in the process environment only', () => {
        // Act
        const result = plan(
          login(agent, { ANTHROPIC_AUTH_TOKEN: SECRET_VALUE }, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'kimi-k3' }),
        );

        // Assert
        should(wrapperExports(wrapperOf(result, 'claude-loge'))).containEql({
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'kimi-k3',
        });
        should(fixedText(result) ?? '').not.containEql('kimi-k3');
        should(fixedText(result) ?? '').not.containEql('ANTHROPIC_DEFAULT_OPUS_MODEL');
      });

      it('should apply, never refuse, a login with a ${secret:…} key, and publish no names of variables to refuse a folder over', () => {
        // Act — a store-held key a project's own settings may also set
        const result = plan(login(agent, { ANTHROPIC_API_KEY: '${secret:WORK_KEY}', OTHER: '$HOST_VALUE' }));

        // Assert
        should(result.manifest.accounts[0]?.secretEnv).containEql({ ANTHROPIC_API_KEY: '${secret:WORK_KEY}' });
        should(result.manifest.accounts[0]).not.have.property('referencedEnv');
        should(fixedText(result) ?? '').not.containEql('secret');
        should(fixedText(result) ?? '').not.containEql('HOST_VALUE');
      });
    });

    it('should leave an agent runtime’s fixed.json to the fixed layer alone (no env, whatever the login holds)', () => {
      // Act
      const result = plan(login(true, { ANTHROPIC_BASE_URL: 'https://loge.example/anthropic', FOO: '1' }));

      // Assert
      const document = JSON.parse(fixedText(result) as string) as Record<string, unknown>;
      should(document).not.have.property('env');
      should(Object.keys(document).length).be.above(0);
    });
  });

  describe('profiles a runtime cannot use', () => {
    it('should make a runtime whose profile has nothing for its harness unlaunchable (P5)', () => {
      // Arrange
      const model = modelOf({
        components: { ...COMPONENTS, settings: { codex: { harness: 'codex', flags: ['--search'] } } },
        profiles: {
          default: { layers: DEFAULT_LAYERS },
          codexOnly: { layers: ['settings/codex'] },
          empty: { layers: [] },
        },
        runtimes: {
          'claude-default': { credential: 'claude-you', profile: 'codexOnly' },
          'codex-default': { credential: 'codex-work', profile: 'empty' },
        },
      });

      // Act
      const result = plan(model);

      // Assert
      should(result.manifest.accounts[0]?.unavailableReason).equal(
        'nothing in profile "codexOnly" applies to Claude Code',
      );
      should(result.manifest.accounts[1]?.unavailableReason).equal('profile "empty" has no layers');
    });

    it('should pass a settings component’s flags and environment to the launch', () => {
      // Arrange
      const model = modelOf({
        components: {
          ...COMPONENTS,
          settings: {
            claude: { harness: 'claude', flags: ['--verbose'], env: { LOG_LEVEL: 'debug' }, file: 'claude.json' },
          },
        },
        profiles: { default: { layers: [...DEFAULT_LAYERS, 'settings/claude'] } },
      });

      // Act
      const result = plan(model, { bodies: { settings: { claude: { theme: 'dark' } } } });

      // Assert
      const wrapper = wrapperOf(result, 'claude-default');
      should(wrapper).containEql("export LOG_LEVEL='debug'");
      should(wrapper).containEql("'--model' 'claude-opus-5-5'").and.containEql("'--verbose'");
      should(only(result, `${HOME_A}/settings.json`)).match({ layers: [{ settings: { theme: 'dark' } }] });
    });

    it('should generate one instructions document from several, and copy one from outside the asset tree', () => {
      // Arrange
      const model = modelOf({
        components: {
          ...COMPONENTS,
          instructions: {
            main: { file: 'components/instructions/main.md' },
            extra: { file: 'components/instructions/extra.md', harness: 'claude' },
            mine: { file: '/home/person/AGENTS.md', harness: 'codex' },
          },
        },
        profiles: {
          default: { layers: [...DEFAULT_LAYERS, 'instructions/extra'] },
          codex: { layers: ['instructions/mine'] },
        },
        runtimes: {
          'claude-default': { credential: 'claude-you', profile: 'default' },
          'codex-default': { credential: 'codex-work', profile: 'codex' },
        },
      });

      // Act
      const result = plan(model, { bodies: { instructions: { main: 'Main.', extra: 'Extra.' } } });

      // Assert
      should(only(result, `${HOME_A}/CLAUDE.md`)).match({ kind: 'file', mode: 0o600 });
      should((only(result, `${HOME_A}/CLAUDE.md`) as { content: string }).content).containEql('Main.\n\nExtra.');
      should(only(result, `${HOME_B}/AGENTS.md`)).eql({
        kind: 'copy',
        source: '/home/person/AGENTS.md',
        path: `${HOME_B}/AGENTS.md`,
        unlessUnrecorded: {
          record: `${HOME_B}/${RUNTIME_STATE_DIRECTORY}/${MATERIALISED_RECORD_FILE}`,
          key: 'AGENTS.md',
          ownLinksUnder: '/fy/fleet/assets',
        },
      });
    });

    it('should refuse, naming every problem, what no apply can write', () => {
      // Arrange
      const model = modelOf({
        components: {
          ...COMPONENTS,
          instructions: { main: { file: 'a.md' }, extra: { file: 'b.md' } },
          settings: {
            claude: { harness: 'claude', file: 'claude.json', env: { HOME: '/elsewhere' } },
            codex: { harness: 'codex', env: { FY_RUNTIME: 'other' } },
          },
        },
        profiles: {
          default: {
            layers: [
              'instructions/main',
              'instructions/extra',
              'settings/claude',
              'settings/codex',
              'modelSets/claude',
            ],
          },
        },
      });

      // Act
      const error = failure(() => plan(model));

      // Assert
      should(error.problems).eql([
        { runtime: 'claude-default', message: 'settings "claude" could not be read' },
        {
          runtime: 'claude-default',
          message: 'instructions "main" could not be read, so CLAUDE.md cannot be put together',
        },
        {
          runtime: 'claude-default',
          message: 'instructions "extra" could not be read, so CLAUDE.md cannot be put together',
        },
        {
          runtime: 'claude-default',
          message:
            'it may not set HOME: a runtime keeps your real home, because that is where your own login and keychain are found; its config directory is what keeps it separate',
        },
        {
          runtime: 'codex-default',
          message: 'instructions "main" could not be read, so AGENTS.md cannot be put together',
        },
        {
          runtime: 'codex-default',
          message: 'instructions "extra" could not be read, so AGENTS.md cannot be put together',
        },
        { runtime: 'codex-default', message: "it may not set FY_RUNTIME: Ferretry sets it to the runtime's own name" },
      ]);
    });

    it('should run one Claude and one Codex runtime off one dual login, each on its own half', () => {
      // Arrange — docs/provider-presets.md § One login, both CLIs: one secret, two runtimes
      const model = modelOf({
        credentials: {
          glm: {
            harness: 'claude',
            store: 'environment',
            claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:S}' } },
            codex: {
              env: { OPENROUTER_API_KEY: '${secret:S}' },
              codexProvider: {
                id: 'openrouter',
                name: 'OpenRouter',
                keyVariable: 'OPENROUTER_API_KEY',
                baseUrl: 'https://openrouter.ai/api/v1',
              },
            },
          },
        },
        runtimes: {
          'claude-default': { credential: 'glm', profile: 'default', harness: 'claude' },
          'codex-default': { credential: 'glm', profile: 'default', harness: 'codex' },
        },
      });

      // Act
      const result = plan(model);

      // Assert — each runtime's wrapper and home carry only its own half
      const claudeWrapper = wrapperOf(result, 'claude-default');
      should(claudeWrapper)
        .containEql('[ -z "${ANTHROPIC_AUTH_TOKEN:-}" ]')
        .and.containEql('ferretry: ANTHROPIC_AUTH_TOKEN is not set');
      should(claudeWrapper).not.containEql('OPENROUTER_API_KEY');
      should(claudeWrapper).containEql("'--model' 'claude-opus-5-5'").and.endWith('"$@"\n');

      const codexWrapper = wrapperOf(result, 'codex-default');
      should(codexWrapper)
        .containEql('[ -z "${OPENROUTER_API_KEY:-}" ]')
        .and.containEql('ferretry: OPENROUTER_API_KEY is not set');
      should(codexWrapper).not.containEql('ANTHROPIC_AUTH_TOKEN');
      should(codexWrapper).containEql('model_provider="openrouter"');

      should(result.manifest.accounts.map(account => account.kind)).deepEqual(['claude', 'codex']);
      should(result.manifest.accounts.every(account => account.available)).be.true();
    });

    it('should refuse a hand-built model whose runtime names a profile that does not exist', () => {
      // Arrange: the schema refuses this, so only a model built without parsing can get here.
      const model = {
        ...modelOf(),
        runtimes: { 'claude-default': { credential: 'claude-you', profile: 'gone' } },
      };

      // Act
      const error = failure(() => plan(model));

      // Assert
      should(error.problems).have.length(1);
      should(error.problems[0]).match({ runtime: 'claude-default', message: /^profile "gone" cannot be read: / });
    });
  });

  describe('with model catalogs (docs/model-catalog.md)', () => {
    const sources = { catalogs: builtInModelCatalogs(), presets: builtInPresets() };
    const glmModel = (env: Record<string, string>) =>
      modelOf({
        credentials: {
          'claude-you': {
            harness: 'claude',
            store: 'environment',
            preset: 'zai-glm',
            env: {
              ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
              ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}',
              ...env,
            },
          },
          'codex-work': { harness: 'codex', store: 'ferretry' },
        },
      });

    // TWO PLACES THAT MUST AGREE: the launcher script and the launch that reads the published row. Each login kind, with a Claude opus
    // and with a maker's: a Claude name writes no fable in either (unless the maker's list holds a Fable of its own, as OpenRouter's
    // does); a maker's model is written by at least one, and the same by both.
    const OPENROUTER_FABLE = '~anthropic/claude-fable-latest[1m]';
    describe.each([
      ['a login made by hand', undefined],
      ['a custom gateway', 'custom-gateway'],
      ['LiteLLM', 'litellm'],
      ['GLM', 'zai-glm'],
      ['OpenRouter', 'openrouter'],
    ] as const)('the script and the launch agree on fable: %s', (_label, preset) => {
      const wrapperExports = (wrapper: string): Record<string, string> =>
        Object.fromEntries(
          [...wrapper.matchAll(/^export ([A-Z0-9_]+)='([^']*)'$/gm)].map(match => [match[1], match[2]] as const),
        );
      const run = (opus: string) => {
        const result = plan(
          modelOf({
            credentials: {
              loge: {
                harness: 'claude',
                store: 'environment',
                ...(preset === undefined ? {} : { preset }),
                env: {
                  ANTHROPIC_BASE_URL: 'https://gateway.example.test/anthropic',
                  ANTHROPIC_AUTH_TOKEN: '${secret:GATEWAY_KEY}',
                  ANTHROPIC_DEFAULT_OPUS_MODEL: opus,
                },
              },
            },
            runtimes: { 'claude-loge': { credential: 'loge', profile: 'default' } },
          }),
          { modelCatalogs: sources },
        );
        const exported = wrapperExports(wrapperOf(result, 'claude-loge'));
        const account = result.manifest.accounts[0] as NonNullable<(typeof result.manifest.accounts)[number]>;
        return {
          script: exported.ANTHROPIC_DEFAULT_FABLE_MODEL,
          launch: launchModelEnvironment(account)?.ANTHROPIC_DEFAULT_FABLE_MODEL,
          opus: exported.ANTHROPIC_DEFAULT_OPUS_MODEL,
        };
      };
      it('a Claude opus value writes no fable in either place, unless the maker’s own list pins it', () => {
        const { script, launch, opus } = run('claude-opus-5-6');
        if (preset === 'openrouter') {
          // OpenRouter's list holds a Fable of its own and pins `fable` to it, whatever opus the person wrote.
          should(script).equal(OPENROUTER_FABLE);
          if (launch !== undefined) should(launch).equal(script);
        } else if (preset === 'zai-glm') {
          // The list pins the slots itself and lays them over the person's value: fable is the list's opus, in both places.
          should(script).equal(opus);
          if (launch !== undefined) should(launch).equal(script);
        } else {
          should(script).be.undefined();
          should(launch).be.undefined();
        }
      });
      it('a maker’s opus value gives fable that model, and where both write it they write the same', () => {
        const { script, launch, opus } = run('glm-5.4');
        const effective = launch ?? script;
        should(effective).not.be.undefined();
        if (script !== undefined && launch !== undefined) should(launch).equal(script);
        should(effective).equal(preset === 'openrouter' ? OPENROUTER_FABLE : opus);
      });
    });

    it('should keep a fable model the person wrote on the login to the letter', () => {
      const wrapper = wrapperOf(
        plan(glmModel({ ANTHROPIC_DEFAULT_FABLE_MODEL: 'my-fable' }), { modelCatalogs: sources }),
        'claude-default',
      );
      should(wrapper).containEql("export ANTHROPIC_DEFAULT_FABLE_MODEL='my-fable'");
      should(wrapper).not.containEql("ANTHROPIC_DEFAULT_FABLE_MODEL='glm-5.3'");
    });

    it("should offer the login's catalog, launch on its default and pin the tier slots over a stale copy", () => {
      // Act — the login file still holds the tier pin an older preset copied into it
      const result = plan(glmModel({ ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.6' }), { modelCatalogs: sources });

      // Assert
      const wrapper = wrapperOf(result, 'claude-default');
      should(wrapper).containEql("export ANTHROPIC_DEFAULT_OPUS_MODEL='glm-5.3'");
      should(wrapper).containEql("export ANTHROPIC_DEFAULT_HAIKU_MODEL='glm-5.3-flash'");
      // `fable` follows `opus`, so it never leaves for this login under Claude's own name.
      should(wrapper).containEql("export ANTHROPIC_DEFAULT_FABLE_MODEL='glm-5.3'");
      should(wrapper).not.containEql('glm-4.6');
      should(wrapper).containEql("'--model' 'glm-5.3'");
      const account = result.manifest.accounts[0];
      should(account?.modelCatalog).eql({ id: 'zai', label: 'GLM / Z.ai', customIds: false });
      should(account?.defaultModel).equal('glm-5.3');
      should(account?.models[0]).match({
        id: 'glm-5.3',
        displayName: 'GLM-5.3',
        tier: 'best',
        efforts: ['low', 'high', 'max'],
      });
      // A sign-in Codex login reads OpenAI's catalog.
      should(result.manifest.accounts[1]?.modelCatalog?.id).equal('openai');
      should(result.manifest.accounts[1]?.defaultModel).equal('gpt-6.1-sol');
    });

    it('should mark a catalog model the login cannot use, as it marks a model set’s', () => {
      // Act
      const result = plan(glmModel({}), {
        modelCatalogs: sources,
        availableModels: { 'claude-you': ['glm-5.3-flash'] },
      });

      // Assert
      should(result.manifest.accounts[0]?.models[0]).match({ id: 'glm-5.3', available: false });
      should(result.manifest.accounts[0]?.defaultModel).equal('glm-5.3-flash');
    });

    it('should publish the model the person’s Claude settings name, when they chose no model set', () => {
      const own = (layers: readonly string[]) =>
        plan(
          modelOf({
            components: { ...COMPONENTS, settings: { own: { harness: 'claude', file: 'own.json' } } },
            profiles: { default: { layers: [...layers] } },
          }),
          { modelCatalogs: sources, bodies: { settings: { own: { model: 'haiku[1m]' } } } },
        ).manifest.accounts[0];

      const settings = own([...DEFAULT_LAYERS.filter(layer => layer !== 'modelSets/claude'), 'settings/own']);
      should(settings?.defaultModel).equal('claude-haiku-5-5');
      // The published default says it all: no variable beside it, which a check of an MCP server would wrongly run with.
      should(settings?.launchEnv ?? {}).not.have.property('ANTHROPIC_MODEL');

      // A model set they chose for this runtime is closer than their general settings.
      const chosen = own([...DEFAULT_LAYERS, 'settings/own']);
      should(chosen?.defaultModel).equal('claude-opus-5-5');
      should(chosen?.launchEnv ?? {}).not.have.property('ANTHROPIC_MODEL');
    });

    /** Where something Ferretry cannot read decides the model, the answer is the one it always gave: these three pass on the old rule too. */
    describe('a model decided by what cannot be read', () => {
      const LISTED = sources.catalogs.anthropic?.claude?.models ?? [];
      const SHIPPED = LISTED.find(model => model.default)?.id;
      const withoutSet = DEFAULT_LAYERS.filter(layer => layer !== 'modelSets/claude');
      const key = (more: Record<string, unknown>) => ({
        'claude-you': { harness: 'claude', store: 'environment', ...more },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      });
      const published = (credentials: unknown, own: Record<string, unknown>, layers: readonly string[]) =>
        plan(
          modelOf({
            ...(credentials === undefined ? {} : { credentials: credentials as never }),
            components: { ...COMPONENTS, settings: { own: { harness: 'claude', file: 'own.json', ...own } } } as never,
            profiles: { default: { layers: [...layers, 'settings/own'] } },
          }),
          { modelCatalogs: sources, bodies: { settings: { own: { model: 'haiku' } } } },
        ).manifest.accounts[0];

      it('should keep the shipped default where the model is a secret, and publish the secret by name only', () => {
        const env = { ANTHROPIC_API_KEY: '${secret:KEY}', ANTHROPIC_MODEL: '${secret:MODEL}' };
        const account = published(key({ preset: 'anthropic-api-key', env }), {}, withoutSet);
        should(account?.defaultModel).equal(SHIPPED);
        should(account?.models.map(model => model.id)).eql(LISTED.map(model => model.id));
        should(account?.secretEnv).have.property('ANTHROPIC_MODEL');
      });

      it('should keep the model set of a key with no preset, which has no list and so names no model for a start', () => {
        const account = published(key({ env: { ANTHROPIC_API_KEY: '${secret:KEY}' } }), {}, DEFAULT_LAYERS);
        should(account?.defaultModel).equal('claude-opus-5-5');
        should(account?.models.map(model => model.id)).eql(['claude-opus-5-5', 'claude-sonnet-5-5']);
        should(account).not.have.property('modelCatalog');
      });

      it('should keep the shipped default where a flag leaves the person’s own settings out', () => {
        const account = published(undefined, { flags: ['--setting-sources=project'] }, withoutSet);
        should(account?.defaultModel).equal(SHIPPED);
        should(account?.models.map(model => model.id)).eql(LISTED.map(model => model.id));
      });
    });

    it('should keep a pinned model of the last row that this release does not know, only while the login can use it', () => {
      // Arrange — the row was published with glm-5.3; the release that starts now knows glm-5.3-flash alone
      const { zai } = sources.catalogs;
      if (zai?.claude === undefined) throw new Error('the fixture has no zai catalog');
      const flash = zai.claude.models.filter(model => model.id === 'glm-5.3-flash');
      const release = {
        ...sources,
        catalogs: {
          ...sources.catalogs,
          zai: {
            ...zai,
            claude: { ...zai.claude, tiers: undefined, models: flash.map(m => ({ ...m, default: true })) },
          },
        },
      };
      const last = plan(glmModel({}), { modelCatalogs: sources }).manifest;
      const refused = 'glm-5.3 is no longer offered for claude-you; pick a model or use Update now';
      const base = glmModel({});
      const model = {
        ...base,
        runtimes: { ...base.runtimes, 'claude-default': { ...base.runtimes['claude-default'], refused } },
      } as AccountModel;

      // Act
      const kept = plan(model, { modelCatalogs: release, last });
      const gone = plan(model, {
        modelCatalogs: release,
        last,
        availableModels: { 'claude-you': ['glm-5.3-flash'] },
      });

      // Assert
      should(kept.manifest.accounts[0]).match({ available: true, defaultModel: 'glm-5.3' });
      should(wrapperOf(kept, 'claude-default')).not.containEql('no longer offered');
      should(gone.manifest.accounts[0]).match({ available: false, defaultModel: 'glm-5.3-flash' });
      should(wrapperOf(gone, 'claude-default')).containEql('no longer offered');
    });

    it('should publish a runtime that can start where the login’s own list cannot be used, also right after an update', () => {
      // Arrange — a profile that names no model, on a login whose region or address the shipped names are not for
      const own = 'eu.anthropic.claude-opus-5-5';
      const logins = [
        [
          'amazon-bedrock',
          { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'eu-west-1', ANTHROPIC_DEFAULT_OPUS_MODEL: own },
        ],
        ['amazon-bedrock', { CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'acme' }],
        [
          'vercel-ai-gateway',
          { ANTHROPIC_BASE_URL: 'https://ai-gateway.vercel.sh', ANTHROPIC_AUTH_TOKEN: '${secret:V}' },
        ],
      ] as const;
      const on = (preset: string, env: Record<string, string>) =>
        modelOf({
          credentials: { 'claude-you': { harness: 'claude', store: 'environment', preset, env } },
          components: { ...COMPONENTS, instructions: { mine: { text: 'Be kind.' } } } as never,
          profiles: { default: { layers: ['instructions/mine'] } },
          runtimes: { 'claude-default': { credential: 'claude-you', profile: 'default' } },
        });
      for (const [preset, env] of logins) {
        // The row an older version published: the shipped list, with its names pinned.
        const { AWS_REGION: _region, ANTHROPIC_BASE_URL: _address, ...rest } = env as Record<string, string>;
        const there = preset === 'amazon-bedrock' ? { ...rest, AWS_REGION: 'us-east-1' } : rest;
        const last = plan(on(preset, there), { modelCatalogs: sources }).manifest;
        should(last.accounts[0]?.defaultModel).match(/^(?:us\.|claude-code\/)/u);
        for (const before of [undefined, last]) {
          // Act
          const now = plan(on(preset, env), {
            modelCatalogs: sources,
            ...(before === undefined ? {} : { last: before }),
          });

          // Assert
          const row = now.manifest.accounts[0];
          should(row).match({ available: true, unavailableReason: null, defaultModel: 'opus' });
          should(wrapperOf(now, 'claude-default')).containEql("'--model' 'opus'");
          should(wrapperOf(now, 'claude-default')).not.match(/us\.anthropic|claude-code\/anthropic/u);
          should(row?.launchEnv?.ANTHROPIC_DEFAULT_OPUS_MODEL).equal(
            'ANTHROPIC_DEFAULT_OPUS_MODEL' in env ? own : undefined,
          );
        }
      }
    });

    it('should judge the shipped set by the login’s own list, not by the model the last row ran on', () => {
      // Arrange — the profile holds the set Ferretry ships (one model: the default of Claude’s list) and the person’s settings name Haiku
      const starter = starterModelsOf(sources).claude as string;
      const model = modelOf({
        components: {
          ...COMPONENTS,
          modelSets: { ...COMPONENTS.modelSets, 'ferretry-claude': { models: [starter], default: starter } },
          settings: { own: { harness: 'claude', file: 'own.json' } },
        } as never,
        profiles: { default: { layers: ['modelSets/ferretry-claude', 'settings/own'] } },
      });
      const bodies = { settings: { own: { model: 'haiku' } } };

      // Act — the publish that made the row, then the one in the first moment after a restart: the built-in list and that row
      const first = plan(model, { modelCatalogs: sources, bodies }).manifest;
      const after = plan(model, { modelCatalogs: sources, bodies, last: first }).manifest;

      // Assert — the settings still come before the shipped set, so a new ferret is not started on another model than the page shows
      should(first.accounts[0]?.defaultModel).equal('claude-haiku-5-5');
      should(after.accounts[0]?.defaultModel).equal('claude-haiku-5-5');
    });

    describe("a Codex runtime's own picker", () => {
      const deepseekModel = (settings?: Record<string, unknown>) =>
        modelOf({
          credentials: {
            'claude-you': { harness: 'claude', store: 'host' },
            'codex-work': {
              harness: 'codex',
              store: 'environment',
              preset: 'deepseek',
              env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
              codexProvider: {
                id: 'deepseek',
                name: 'DeepSeek',
                baseUrl: 'https://api.deepseek.com/',
                keyVariable: 'DEEPSEEK_API_KEY',
                model: 'deepseek-flash',
              },
            },
          },
          ...(settings === undefined
            ? {}
            : {
                components: { ...COMPONENTS, settings: { own: { harness: 'codex', file: 'own.toml' } } },
                profiles: { default: { layers: [...DEFAULT_LAYERS, 'settings/own'] } },
              }),
        });
      const CATALOG_FILE = `${HOME_B}/.fy/codex-model-catalog.json`;

      it("should be given the login's catalog models as the list it offers, from a file Ferretry owns", () => {
        // Act
        const result = plan(deepseekModel(), { modelCatalogs: sources });

        // Assert — the file lists the catalog's models and nothing of OpenAI's
        const file = only(result, CATALOG_FILE);
        should(file).match({ kind: 'file', mode: 0o600 });
        const catalog = JSON.parse((file as { content: string }).content) as {
          models: { slug: string; display_name: string; priority: number }[];
        };
        // the model the runtime launches with comes first: Codex calls its first model the default
        should(catalog.models.map(model => [model.slug, model.display_name, model.priority])).eql([
          ['deepseek-flash', 'DeepSeek Flash', 1],
          ['deepseek-v4-pro', 'DeepSeek V4 Pro', 2],
        ]);
        should(wrapperOf(result, 'codex-default')).containEql(`'-c' 'model_catalog_json="${CATALOG_FILE}"'`);
        // The manifest says the runtime has one, so a machine that has none republishes.
        should(result.manifest.accounts.find(account => account.displayName === 'codex-default')?.codexCatalog).equal(
          1,
        );
        should(
          result.manifest.accounts.find(account => account.displayName === 'claude-default')?.codexCatalog,
        ).be.undefined();
        // The sweep of Ferretry's corner keeps it.
        should(
          result.operations.find(
            operation => operation.kind === 'prune-directory' && operation.path === `${HOME_B}/.fy`,
          ),
        ).match({ keep: [MATERIALISED_RECORD_FILE, 'codex-model-catalog.json'] });
      });

      it("should leave Codex's own list alone for a catalog of models Codex ships, and for a sign-in", () => {
        // Act — a sign-in Codex login reads OpenAI's catalog
        const result = plan(modelOf(), { modelCatalogs: sources });

        // Assert
        should(at(result, CATALOG_FILE)).be.empty();
        should(wrapperOf(result, 'codex-default')).not.containEql('model_catalog_json');
        should(result.manifest.accounts.find(account => account.displayName === 'codex-default')).not.have.property(
          'codexCatalog',
        );
      });

      it('should write no catalog on a machine that reads none, nor for a Claude runtime', () => {
        // Act
        const result = plan(deepseekModel());

        // Assert
        should(at(result, CATALOG_FILE)).be.empty();
        should(wrapperOf(result, 'codex-default')).not.containEql('model_catalog_json');
        should(wrapperOf(result, 'claude-default')).not.containEql('model_catalog_json');
      });

      it('should leave a catalog the person set in their own Codex settings as it is', () => {
        // Act
        const result = plan(deepseekModel({}), {
          modelCatalogs: sources,
          bodies: { settings: { own: { model_catalog_json: '/home/person/models.json' } } },
        });

        // Assert
        should(at(result, CATALOG_FILE)).be.empty();
        should(wrapperOf(result, 'codex-default')).not.containEql('model_catalog_json');
        should(only(result, `${HOME_B}/config.toml`)).match({
          layers: [{ settings: { model_catalog_json: '/home/person/models.json' } }],
        });
      });
    });
  });
});

describe('the variables a runtime publishes for a check to fill from', () => {
  it('should publish the plain variables its login sets, and none that name a secret or look like a credential', () => {
    // Arrange — one plain variable, one that names a stored secret, one literal that is a credential by name
    const model = modelOf({
      credentials: {
        'claude-you': {
          harness: 'claude',
          store: 'environment',
          env: {
            ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic',
            ANTHROPIC_API_KEY: '${secret:WORK_KEY}',
            ANTHROPIC_AUTH_TOKEN: 'loge-internal',
          },
        },
        'codex-work': { harness: 'codex', store: 'ferretry' },
      },
    });

    // Act
    const result = plan(model);

    // Assert
    const account = result.manifest.accounts[0];
    should(account?.launchEnv).containEql({ ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic' });
    should(Object.keys(account?.launchEnv ?? {})).not.containEql('ANTHROPIC_API_KEY');
    should(Object.keys(account?.launchEnv ?? {})).not.containEql('ANTHROPIC_AUTH_TOKEN');
    should(JSON.stringify(result.manifest)).not.containEql('loge-internal');
    should(account?.secretEnv).containEql({ ANTHROPIC_API_KEY: '${secret:WORK_KEY}' });
  });
});

// E-276 PR 5 (addendum 12): a harness whose plugin gives no kit is unavailable as a WHOLE, in every credential store.
describe('a runtime whose harness has no kit', () => {
  it('should make every Codex runtime unavailable as unsupported, in both credential stores, while Claude publishes, when only the Claude kit is present', () => {
    // Arrange — Codex on an environment login and on the person's own login; only Claude has a kit.
    const model = modelOf({
      credentials: {
        'claude-you': { harness: 'claude', store: 'host' },
        'codex-env': { harness: 'codex', store: 'environment', env: { OPENAI_API_KEY: '${secret:WORK_KEY}' } },
        'codex-host': { harness: 'codex', store: 'host' },
      },
      runtimes: {
        'claude-default': { credential: 'claude-you', profile: 'default' },
        'codex-env': { credential: 'codex-env', profile: 'default' },
        'codex-host': { credential: 'codex-host', profile: 'default' },
      },
    });
    const claudeOnly = new Map([...REAL_KITS].filter(([harness]) => harness === 'claude'));

    // Act
    const result = plan(model, { kits: claudeOnly });

    // Assert — each Codex runtime is refused by name, with no Codex launch; Claude is untouched.
    const reason = 'codex is not supported here';
    const accountOf = (name: string) => result.manifest.accounts.find(account => account.displayName === name);
    for (const name of ['codex-env', 'codex-host']) {
      should(accountOf(name)).match({ available: false, unavailableReason: reason });
      should(wrapperOf(result, name))
        .containEql(`ferretry: ${name} cannot start: ${reason}`)
        .and.not.containEql('exec codex');
    }
    should(accountOf('claude-default')).match({ available: true, unavailableReason: null });
    should(wrapperOf(result, 'claude-default')).containEql('exec claude');
  });
});

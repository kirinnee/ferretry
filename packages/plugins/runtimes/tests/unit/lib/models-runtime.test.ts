import { describe, it } from 'bun:test';
import { type LocalModels, ModelCatalogFileSchema } from '@ferretry/plugin-logins/contract';
import should from 'should';
import { type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { resolveProfile } from '../../../daemon/lib/account/layering.ts';
import type { Instant } from '@ferretry/std';
import { loginModelCatalog } from '../../../daemon/lib/models/catalog.ts';
import { launchModelsOf, noModelReason, ownModelsOf, runtimeModels } from '../../../daemon/lib/models/runtime.ts';
import type { ModelCatalog } from '../../../daemon/lib/models/schema.ts';
import { builtInModelCatalogs, builtInPresets } from './fixtures/built-ins.ts';

const CATALOGS = builtInModelCatalogs();
const PRESETS = builtInPresets();

const model = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id, tier: 'best', ...extra });
const catalogOf = (file: Record<string, unknown>, id = 'acme'): ModelCatalog => ({
  ...ModelCatalogFileSchema.parse({
    label: 'Acme',
    docs: 'https://acme.example/docs',
    verified: '2026-10-18',
    ...file,
  }),
  id,
  origin: 'file',
});

describe('runtimeModels', () => {
  const zai = CATALOGS.zai as ModelCatalog;
  const modelSet = (declaredDefault: string) =>
    ({
      source: 'model-set',
      layer: {
        reference: 'modelSets/claude',
        componentKind: 'modelSets',
        name: 'claude',
        origin: 'modelSets/claude',
        via: [],
      },
      models: [{ id: declaredDefault, available: true }],
      declaredDefault,
      default: declaredDefault,
      fellBack: false,
      noneAvailable: false,
    }) as const;

  it("should offer the profile's model set when the login has no catalog", () => {
    should(runtimeModels({ harness: 'claude', modelSet: modelSet('claude-opus-5') })).eql({
      models: [{ id: 'claude-opus-5', label: 'claude-opus-5', efforts: [], available: true }],
      default: 'claude-opus-5',
      env: {},
    });
    should(runtimeModels({ harness: 'claude', modelSet: { source: 'harness-default' } })).eql({
      models: [],
      default: undefined,
      env: {},
    });
    should(runtimeModels({ harness: 'codex', modelSet: undefined, catalog: zai }).models).be.empty();
  });

  it('should carry the owner’s own window as the model’s window and mark it, and the list’s as the list’s', () => {
    const owned = catalogOf({
      claude: {
        models: [
          model('big', { context: 500_000, ownContext: 300_000, default: true }),
          model('plain', { context: 128_000 }),
          model('bare'),
        ],
        tiers: { opus: 'big', sonnet: 'big', haiku: 'bare' },
      },
    });

    const derived = runtimeModels({ harness: 'claude', modelSet: undefined, catalog: owned });

    should(derived.models[0]).match({ id: 'big', context: 300_000, contextOwn: true });
    should(derived.models[1]).match({ id: 'plain', context: 128_000 });
    should(derived.models[1]).not.have.property('contextOwn');
    should(derived.models[2]).not.have.property('context');
  });

  it("should offer exactly the catalog, launch on its default, and pin Claude Code's tier slots", () => {
    // Act
    const derived = runtimeModels({ harness: 'claude', modelSet: modelSet('claude-opus-5'), catalog: zai });

    // Assert
    should(derived.models.map(entry => entry.id)).eql(['glm-5.3', 'glm-5.3-flash']);
    should(derived.models[0]).match({
      label: 'GLM-5.3',
      tier: 'best',
      efforts: ['low', 'high', 'max'],
      reasoning: true,
    });
    should(derived.models[1]).match({ reasoning: true, efforts: [] });
    should(derived.default).equal('glm-5.3');
    should(derived.env).eql({
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash',
    });
    should(derived.catalog).match({ id: 'zai', customIds: false, origin: 'built-in' });
  });

  it("should keep the profile's default when it names a catalog model, by id or tier alias", () => {
    should(runtimeModels({ harness: 'claude', modelSet: modelSet('haiku'), catalog: zai }).default).equal(
      'glm-5.3-flash',
    );
    should(
      runtimeModels({ harness: 'claude', modelSet: modelSet('deepseek-v4-pro'), catalog: CATALOGS.deepseek }).default,
    ).equal('deepseek-v4-pro[1m]');
  });

  describe('which default wins on Claude’s own models', () => {
    const anthropic = CATALOGS.anthropic as ModelCatalog;
    /** Whatever the shipped list calls Opus today, so a new version never turns this red. */
    const OPUS = runtimeModels({ harness: 'claude', modelSet: modelSet('opus'), catalog: anthropic }).default as string;
    const shipped = (declaredDefault: string) => {
      const set = modelSet(declaredDefault);
      return { ...set, layer: { ...set.layer, name: 'ferretry-claude' } } as const;
    };
    const of = (more: Partial<Parameters<typeof runtimeModels>[0]>) =>
      runtimeModels({ harness: 'claude', modelSet: undefined, catalog: anthropic, ...more });

    it('should take the model set the person chose, then their settings, then the shipped one', () => {
      const chosen = { modelSet: modelSet('claude-haiku-5-5'), settingsModel: 'opus' };
      should(of(chosen).default).equal('claude-haiku-5-5');
      should(of({ modelSet: shipped(OPUS), settingsModel: 'claude-sonnet-5-5' }).default).equal('claude-sonnet-5-5');
      should(of({ settingsModel: 'haiku' }).default).equal('claude-haiku-5-5');
      should(of({ modelSet: shipped(OPUS) }).default).equal(OPUS);
    });

    it('should name a model that holds a million tokens by itself without the mark the person wrote: same window, no switch', () => {
      const plain = of({});
      should(plain.models.find(entry => entry.id === OPUS)?.context).equal(1_000_000);
      should(of({ modelSet: shipped(OPUS), settingsModel: 'opus[1m]' })).eql(plain);
      should(of({ modelSet: modelSet('opus[1m]') })).eql(plain);
    });

    it('should show a fixed model exactly as written, over every choice: what a nickname means there is Claude Code’s to say', () => {
      const chosen = { modelSet: modelSet('claude-haiku-5-5'), settingsModel: 'haiku' };
      should(of({ ...chosen, fixedModel: 'claude-sonnet-5-5' })).match({ default: 'claude-sonnet-5-5' });
      should(of({ ...chosen, fixedModel: 'claude-sonnet-5-5' }).models).eql(of({}).models);
      const nickname = of({ ...chosen, fixedModel: 'opus[1m]' });
      should(nickname.default).equal('opus[1m]');
      should(nickname.models).eql([
        ...of({}).models,
        { id: 'opus[1m]', label: 'opus[1m]', efforts: [], available: true },
      ]);
    });

    it('should put a marked name beside the plain row of a model whose window is smaller, or not stated', () => {
      const claude = {
        models: [
          model('big', { context: 1_000_000, default: true }),
          model('small', { context: 200_000 }),
          model('bare'),
        ],
        tiers: { opus: 'big', sonnet: 'small', haiku: 'bare' },
      };
      const catalog = catalogOf({ claude }, 'anthropic');
      const small = of({ catalog, settingsModel: 'sonnet[1m]' });
      should(small.default).equal('small[1m]');
      // The plain row stays: the Warden, a move and a switch ask for it by its exact name.
      should(small.models.map(entry => [entry.id, entry.label])).eql([
        ['big', 'big'],
        ['small', 'small'],
        ['bare', 'bare'],
        ['small[1m]', 'small [1m]'],
      ]);
      should(of({ catalog, settingsModel: 'haiku[1m]' }).default).equal('bare[1m]');
      should(of({ catalog, settingsModel: 'opus[1m]' }).default).equal('big');
    });

    it('should add no second row for a model whose own list name carries the mark', () => {
      const claude = {
        models: [model('big', { context: 1_000_000, default: true }), model('long', { suffix: '[1m]' })],
      };
      const derived = of({ catalog: catalogOf({ claude }, 'anthropic'), settingsModel: 'long[1m]' });
      should(derived.default).equal('long[1m]');
      should(derived.models.map(entry => entry.id)).eql(['big', 'long[1m]']);
    });

    it('should take the shipped set by its name AND its model: a file of that name with another model is the person’s choice', () => {
      should(of({ modelSet: shipped(OPUS), settingsModel: 'haiku' }).default).equal('claude-haiku-5-5');
      should(of({ modelSet: shipped('claude-sonnet-5-5'), settingsModel: 'haiku' }).default).equal('claude-sonnet-5-5');
    });

    it('should hear the person’s settings on an own list that names no tier slots', () => {
      const claude = { models: [model('big', { context: 1_000_000, default: true }), model('small')] };
      const catalog = catalogOf({ claude }, 'anthropic');
      should(of({ catalog, settingsModel: 'small' }).default).equal('small');
    });

    it('should make no row of a model set’s default that no command line takes', () => {
      should(of({ modelSet: modelSet('two words; rm'), settingsModel: 'haiku' }).default).equal('claude-haiku-5-5');
      should(of({ modelSet: modelSet('two words; rm') }).models).eql(of({}).models);
    });

    it('should list a model the catalog does not know and start on it, never on another in its place', () => {
      const derived = of({ settingsModel: 'claude-next' });
      should(derived.default).equal('claude-next');
      should(derived.models.at(-1)).eql({ id: 'claude-next', label: 'claude-next', efforts: [], available: true });
      should(derived.models).have.length(of({}).models.length + 1);
    });

    it('should leave another company’s login alone: a Claude name in the settings means nothing there', () => {
      const plain = of({ catalog: zai });
      should(plain.default).equal('glm-5.3');
      should(of({ catalog: zai, modelSet: modelSet('claude-opus-5'), settingsModel: 'opus[1m]' })).eql(plain);
      should(of({ catalog: zai, settingsModel: 'haiku', fixedModel: 'claude-next' })).eql(plain);
    });

    it('should leave Codex alone, whatever its settings name', () => {
      const openai = CATALOGS.openai as ModelCatalog;
      const plain = runtimeModels({ harness: 'codex', modelSet: undefined, catalog: openai });
      should(runtimeModels({ harness: 'codex', modelSet: undefined, catalog: openai, settingsModel: 'gpt-9' })).eql(
        plain,
      );
    });
  });

  describe('ownModelsOf', () => {
    interface Item {
      readonly document?: Record<string, unknown>;
      readonly env?: Record<string, string>;
      readonly flags?: readonly string[];
    }
    /** A profile over these settings items, layered in the order given and really resolved. */
    const profileOf = (items: Readonly<Record<string, Item>>) => {
      const parts = Object.entries(items).map(
        ([name, { document = {}, ...rest }]) => [name, { harness: 'claude', document, ...rest }] as const,
      );
      const model = parseAccountModel({
        version: 1,
        credentials: { me: { harness: 'claude', store: 'host' } },
        components: { settings: Object.fromEntries(parts) },
        profiles: { p: { layers: Object.keys(items).map(name => `settings/${name}`) } },
        runtimes: { a: { credential: 'me', profile: 'p' } },
      } as unknown as AccountModelDocument);
      const settingsBodies = Object.fromEntries(parts.map(([name, { document }]) => [name, document])) as never;
      const answer = resolveProfile({ model, profile: 'p', harness: 'claude', settingsBodies });
      if (!answer.ok) throw new Error('the profile did not resolve');
      return { profile: answer.resolved, bodies: settingsBodies };
    };
    const resolved = (document: Record<string, unknown>, env?: Record<string, string>, flags: readonly string[] = []) =>
      profileOf({
        own: { document, ...(env === undefined ? {} : { env }), ...(flags.length === 0 ? {} : { flags }) },
      });
    const login = (env?: Record<string, string>) =>
      ({
        harness: 'claude',
        store: env === undefined ? 'host' : 'environment',
        ...(env === undefined ? {} : { env }),
      }) as never;
    const read = ({ profile, bodies }: ReturnType<typeof profileOf>, credential?: ReturnType<typeof login>) =>
      ownModelsOf(profile, bodies, credential);
    const M = 'ANTHROPIC_MODEL';

    it('should read the settings’ model, and the fixed one from where the launch obeys it first', () => {
      should(read(resolved({ model: 'opus[1m]' }), login())).eql({ settingsModel: 'opus[1m]' });
      const env = login({ [M]: 'of-login' });
      should(read(resolved({}), env)).eql({ fixedModel: 'of-login' });
      should(read(resolved({}, { [M]: 'of-profile' }), env)).eql({ fixedModel: 'of-profile' });
      const inSettings = { env: { [M]: 'of-settings' } };
      should(read(resolved(inSettings, { [M]: 'of-profile' }), env)).eql({ fixedModel: 'of-settings' });
      for (const flags of [
        ['--model', 'of-flag'],
        ['--model=of-flag'],
        ['--model=first', '--verbose', '--model', 'of-flag'],
      ])
        should(read(resolved(inSettings, undefined, flags), env)).eql({ fixedModel: 'of-flag' });
    });

    it('should read a flag only from a word of its own', () => {
      for (const flags of [
        ['--fallback-model', 'haiku'],
        ['--append-system-prompt', 'use --model opus'],
        ['--model'],
        ['--model', '--verbose'],
      ])
        should(read(resolved({}, undefined, flags))).eql({});
    });

    it('should let the item later in the alphabet win, as the launch does, whatever order the profile layers them in', () => {
      const flag = (name: string) => ({ flags: ['--model', name] });
      const says = (name: string) => ({ document: { model: name, env: { [M]: `env-${name}` } } });
      for (const items of [
        { 'z-last': flag('haiku'), 'a-first': flag('opus') },
        { 'a-first': flag('opus'), 'z-last': flag('haiku') },
      ])
        should(read(profileOf(items))).eql({ fixedModel: 'haiku' });
      for (const items of [
        { 'z-last': says('haiku'), 'm-mid': says('sonnet'), 'a-first': says('opus') },
        { 'a-first': says('opus'), 'z-last': says('haiku'), 'm-mid': says('sonnet') },
      ])
        should(read(profileOf(items))).eql({ fixedModel: 'env-haiku', settingsModel: 'haiku' });
      // Two that agree and a third between them: the profile's own record of who overrode whom forgets the first.
      const agree = { 'z-last': says('opus'), 'a-first': says('opus'), 'm-mid': says('haiku') };
      should(read(profileOf(agree))).eql({ fixedModel: 'env-opus', settingsModel: 'opus' });
    });

    it('should say that a model is fixed which it cannot read: a secret, or a value that is no model name', () => {
      should(ownModelsOf(undefined, undefined, login())).eql({});
      should(read(resolved({ model: 'default' }), login({ [M]: '${secret:M}' }))).eql({ fixedModel: null });
      should(read(resolved({ model: 'haiku' }, { [M]: '${secret:M}' }))).eql({
        fixedModel: null,
        settingsModel: 'haiku',
      });
      should(read(resolved({ env: { [M]: '' } }), login({ [M]: 'of-login' }))).eql({});
      for (const name of ['', 'two words', 7]) should(read(resolved({ model: name }), login())).eql({});
    });

    it('should not weigh the settings where a flag makes Claude Code read none of the person’s own', () => {
      for (const flags of [['--setting-sources=project'], ['--setting-sources', 'project,local']])
        should(read(resolved({ model: 'haiku' }, undefined, flags))).eql({ fixedModel: null, settingsModel: 'haiku' });
      // Their settings' own variable is left out with them; a flag or a variable of the login still counts.
      const theirs = { env: { [M]: 'haiku' } };
      const out = '--setting-sources=project';
      should(read(resolved(theirs, undefined, [out]))).eql({ fixedModel: null });
      should(read(resolved(theirs, undefined, [out]), login({ [M]: 'of-login' }))).eql({ fixedModel: 'of-login' });
      should(read(resolved(theirs, undefined, [out, '--model=of-flag']))).eql({ fixedModel: 'of-flag' });
      for (const flags of [['--setting-sources=user,project'], ['--setting-sources', 'user']])
        should(read(resolved({ model: 'haiku' }, undefined, flags))).eql({ settingsModel: 'haiku' });
    });
  });

  it("should never pin a variable the preset leaves to the person, and mark what the login can't use", () => {
    // Act
    const derived = runtimeModels({
      harness: 'claude',
      modelSet: undefined,
      catalog: zai,
      personOwned: new Set(['ANTHROPIC_DEFAULT_OPUS_MODEL']),
      availableModels: ['glm-5.3-flash'],
    });
    const none = runtimeModels({ harness: 'claude', modelSet: undefined, catalog: zai, availableModels: [] });

    // Assert
    should(derived.env).not.have.property('ANTHROPIC_DEFAULT_OPUS_MODEL');
    // `fable` follows `opus`: where the person owns the opus slot, the fable one is left as it is today.
    should(derived.env).not.have.property('ANTHROPIC_DEFAULT_FABLE_MODEL');
    should(derived.models.map(entry => entry.available)).eql([false, true]);
    should(derived.default).equal('glm-5.3-flash');
    should(none.default).be.undefined();
  });

  it('should describe a model with a note, and a model the catalog says nothing about reasoning for', () => {
    // Arrange
    const catalog = catalogOf({
      detect: 'ollama',
      codex: { docs: 'https://acme.example/codex', models: [model('a', { default: true, note: 'Local.' })] },
    });

    // Act
    const derived = runtimeModels({ harness: 'codex', modelSet: undefined, catalog });

    // Assert
    should(derived.models[0]).eql({ id: 'a', label: 'a', tier: 'best', efforts: [], note: 'Local.', available: true });
    should(derived.catalog).match({ docs: 'https://acme.example/codex', detect: 'ollama' });
  });

  describe('with the models a local server has installed', () => {
    const ollama = CATALOGS.ollama as ModelCatalog;
    const installed = (state: LocalModels['state'], ids: readonly string[]): LocalModels => ({
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      state,
      models: ids.map(id => ({ id, label: id })),
      checkedAt: '2026-10-19T00:00:00.000Z' as Instant,
      message: 'Ollama says so.',
      pullCommand: 'ollama pull gpt-oss:20b',
    });

    it('should offer only what is installed, keep the catalog’s words for a model it knows, and mark each local', () => {
      // Arrange / Act
      const derived = runtimeModels({
        harness: 'codex',
        modelSet: undefined,
        catalog: ollama,
        local: installed('found', ['llama3.2:latest', 'gpt-oss:120b']),
      });

      // Assert
      should(derived.models.map(entry => [entry.id, entry.label, entry.local, entry.available])).eql([
        ['gpt-oss:120b', 'gpt-oss 120B', true, true],
        ['llama3.2:latest', 'llama3.2:latest', true, true],
      ]);
      should(derived.models[0]).match({ tier: 'best', context: 128000, efforts: ['low', 'medium', 'high'] });
      should(derived.models[1]).eql({
        id: 'llama3.2:latest',
        label: 'llama3.2:latest',
        efforts: [],
        available: true,
        local: true,
      });
      should(derived.default).equal('gpt-oss:120b');
      should(derived.local?.state).equal('found');
    });

    it('should launch with the catalog’s default when it is installed', () => {
      // Arrange / Act
      const derived = runtimeModels({
        harness: 'codex',
        modelSet: undefined,
        catalog: ollama,
        local: installed('found', ['llama3.2:latest', 'gpt-oss:20b']),
      });

      // Assert
      should(derived.default).equal('gpt-oss:20b');
    });

    it('should keep the catalog’s suggestions, and say what was found, when no model is installed', () => {
      // Arrange / Act
      const states = (['none-pulled', 'not-running', 'unreadable', 'refused', 'disabled'] as const).map(state =>
        runtimeModels({ harness: 'codex', modelSet: undefined, catalog: ollama, local: installed(state, []) }),
      );

      // Assert
      for (const derived of states) {
        should(derived.models.map(entry => [entry.id, entry.local])).eql([
          ['gpt-oss:20b', undefined],
          ['gpt-oss:120b', undefined],
        ]);
        should(derived.local).not.be.undefined();
      }
    });

    it('should hand a login the snapshot only when its catalog detects that server', () => {
      // Arrange
      const local = installed('found', ['gpt-oss:20b']);
      const sources = { catalogs: CATALOGS, presets: PRESETS, local: { ollama: local } };

      // Act
      const ollamaLogin = loginModelCatalog({ store: 'environment', preset: 'ollama-codex' }, 'codex', sources);
      const zaiLogin = loginModelCatalog({ store: 'environment', preset: 'zai-glm' }, 'claude', sources);
      const unread = loginModelCatalog({ store: 'environment', preset: 'ollama-codex' }, 'codex', {
        catalogs: CATALOGS,
        presets: PRESETS,
      });

      // Assert
      should(ollamaLogin.local).equal(local);
      should(zaiLogin.local).be.undefined();
      should(unread.local).be.undefined();
    });
  });
});

describe('a list whose names carry a geography', () => {
  const american = (id: string) => ({
    id,
    origin: 'built-in' as const,
    label: 'Amazon Bedrock',
    docs: 'https://docs.example.test',
    customIds: true,
    claude: {
      models: [{ id: 'us.anthropic.claude-opus-5-6', label: 'Opus', tier: 'best', efforts: [], default: true }],
    },
  });
  const sources = (catalog: object) =>
    ({ catalogs: { bedrock: catalog }, presets: [{ id: 'amazon-bedrock', catalog: 'bedrock', halves: {} }] }) as never;
  const read = (env: Record<string, string> | undefined, catalog: object = american('bedrock')) =>
    loginModelCatalog(
      { store: 'environment', preset: 'amazon-bedrock', ...(env === undefined ? {} : { env }) },
      'claude',
      sources(catalog),
    ).catalog;

  it('should be read by a login that says an American region; any other gets the family names Claude Code knows itself', () => {
    for (const region of ['us-east-1', 'us-west-2']) should(read({ AWS_REGION: region })?.id).equal('bedrock');
    // Another region, the government's own, one kept in the secret store, or the profile's own that nobody read.
    const others: readonly (Record<string, string> | undefined)[] = [
      { AWS_REGION: 'eu-west-1' },
      { AWS_REGION: 'us-gov-west-1' },
      { AWS_REGION: '${secret:REGION}' },
      { AWS_PROFILE: 'acme' },
      undefined,
    ];
    for (const env of others) {
      const list = read(env);
      should(list?.byFamily).equal(true);
      should(list?.claude?.models.map(model => [model.id, model.default])).eql([
        ['opus', true],
        ['sonnet', false],
        ['haiku', false],
      ]);
      should(JSON.stringify(list)).not.containEql('us.anthropic');
    }
  });

  it('should start on the family of the list’s own first model, and give a tool without families none', () => {
    const sonnet = american('bedrock');
    sonnet.claude.models[0] = { ...sonnet.claude.models[0], id: 'us.anthropic.claude-sonnet-5-5' } as never;
    const other = american('bedrock');
    other.claude.models[0] = { ...other.claude.models[0], id: 'us.maker.one' } as never;
    const first = (catalog: object) => read({}, catalog)?.claude?.models.find(model => model.default)?.id;
    should(first(sonnet)).equal('sonnet');
    should(first(other)).equal('opus');
    const { claude, ...rest } = american('bedrock');
    should(read({}, { ...rest, codex: { models: claude.models } })).equal(undefined);
  });

  describe('a login it is no use to still starts', () => {
    const SOURCES = { catalogs: CATALOGS, presets: PRESETS };
    const BEDROCK = { store: 'environment', harness: 'claude', preset: 'amazon-bedrock' } as const;
    const OWN_OPUS = 'eu.anthropic.claude-opus-5-5';
    const LOGINS = {
      'Bedrock elsewhere, with a model of the person’s own': {
        ...BEDROCK,
        env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'eu-west-1', ANTHROPIC_DEFAULT_OPUS_MODEL: OWN_OPUS },
      },
      'Bedrock with a profile and no region': {
        ...BEDROCK,
        env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'acme' },
      },
      'Vercel at its plain address': {
        store: 'environment',
        harness: 'claude',
        preset: 'vercel-ai-gateway',
        env: { ANTHROPIC_BASE_URL: 'https://ai-gateway.vercel.sh', ANTHROPIC_AUTH_TOKEN: '${secret:VERCEL}' },
      },
    } as const;
    const set = (id: string, name = 'claude') =>
      ({
        source: 'model-set',
        layer: {
          reference: `modelSets/${name}`,
          componentKind: 'modelSets',
          name,
          origin: `modelSets/${name}`,
          via: [],
        },
        models: [{ id, available: true }],
        declaredDefault: id,
        default: id,
        fellBack: false,
        noneAvailable: false,
      }) as const;

    for (const [what, login] of Object.entries(LOGINS))
      it(`${what}: whatever its profile says of a model, and with no name of the list pinned`, () => {
        const list = loginModelCatalog(login, 'claude', SOURCES);
        for (const modelSet of [undefined, { source: 'harness-default' } as const, set('claude-opus-5-6')]) {
          should(noModelReason(modelSet, 'claude', login, SOURCES)).equal(undefined);
          const now = runtimeModels({ harness: 'claude', modelSet, ...list });
          should(now.default).equal('opus');
          should(now.env).eql({});
        }
      });

    it('on the model the person names: in their settings, in a set of their own, in a variable', () => {
      const login = LOGINS['Bedrock with a profile and no region'];
      const list = loginModelCatalog(login, 'claude', SOURCES);
      const start = (more: Partial<Parameters<typeof runtimeModels>[0]>) =>
        runtimeModels({ harness: 'claude', modelSet: undefined, ...list, ...more }).default;
      should(start({ settingsModel: 'sonnet' })).equal('sonnet');
      // The set Ferretry ships is nobody's choice.
      should(start({ settingsModel: 'haiku', modelSet: set('claude-opus-5-6', 'ferretry-claude') })).equal('haiku');
      should(start({ modelSet: set(OWN_OPUS, 'mine') })).equal(OWN_OPUS);
      should(start({ modelSet: set('claude-sonnet-5-5', 'mine') })).equal('sonnet');
      should(start({ settingsModel: 'haiku', fixedModel: OWN_OPUS })).equal(OWN_OPUS);
      // Something fixes it that cannot be read here.
      should(start({ settingsModel: 'haiku', fixedModel: null })).equal('opus');
    });

    it('and no model it was pinned to before is called gone', () => {
      const launch = launchModelsOf(
        LOGINS['Bedrock with a profile and no region'],
        'claude',
        SOURCES,
        'claude-opus-5-6',
      );
      should(launch).eql({ model: 'opus', offered: undefined });
    });
  });

  it('should be read at the address whose names it holds, and at no other of that gateway', () => {
    const vercel = american('vercel');
    vercel.claude.models[0] = { ...vercel.claude.models[0], id: 'claude-code/anthropic/claude-opus-5.6' } as never;
    for (const at of ['https://ai-gateway.example/claude-code', 'https://ai-gateway.example/claude-code/'])
      should(read({ ANTHROPIC_BASE_URL: at }, vercel)?.id).equal('vercel');
    should(read({}, vercel)?.id).equal('vercel');
    should(read({ ANTHROPIC_BASE_URL: 'https://ai-gateway.example' }, vercel)?.byFamily).equal(true);
    // Any other list is read wherever its login goes.
    const other = american('other');
    other.claude.models[0] = { ...other.claude.models[0], id: 'glm-5' } as never;
    should(read({ ANTHROPIC_BASE_URL: 'https://elsewhere.example' }, other)?.id).equal('other');
  });

  it('should be read everywhere once its names are the owner’s own', () => {
    const european = american('bedrock');
    european.claude.models[0] = { ...european.claude.models[0], id: 'eu.anthropic.claude-opus-5-5' } as never;
    should(read({ AWS_REGION: 'eu-west-1' }, european)).eql(european);
  });
});

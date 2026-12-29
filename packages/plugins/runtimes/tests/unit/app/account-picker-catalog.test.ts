import { describe, expect, it } from 'bun:test';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import {
  checkAccountPickerHealth,
  pickerAccount,
  readAccountPickerCatalog,
  readAccountPickerHealth,
} from '../../../app/lib/account-picker-catalog.ts';
import type { RuntimesClient } from '../../../app/lib/client.ts';
import { runtimeWords } from '../../../contract/index.ts';
import { localModelsFixture } from './support/local-models.ts';
import { loginList, loginStatus, loginView, runtimeCatalog, runtimeView } from './support/picker.ts';

const runtimes = runtimeCatalog(
  runtimeView({ wrapper: 'claude-auto-a', name: 'Claude Atelier' }),
  runtimeView({ wrapper: 'codex-auto-b', name: 'Codex Forge' }),
);

const logins = loginList(loginView('login-claude-auto-a'), loginView('login-codex-auto-b', 'needs_sign_in'));

interface ClientFixture {
  readonly client: RuntimesClient;
  /** Every route key called, so a read cannot quietly become a write. */
  readonly routes: string[];
}

const clientFixture = (overrides: Partial<Record<string, unknown>> = {}): ClientFixture => {
  const routes: string[] = [];
  const responses: Record<string, unknown> = {
    'GET /v1/runtimes': runtimes,
    'GET /v1/logins': logins,
    'POST /v1/logins/login-claude-auto-a/check': loginView('login-claude-auto-a'),
    'POST /v1/logins/login-codex-auto-b/check': loginView('login-codex-auto-b'),
    ...overrides,
  };
  return {
    routes,
    client: {
      call: async <Answer = unknown>(
        route: string,
        init?: { readonly params?: Readonly<Record<string, string>> },
      ): Promise<Answer> => {
        const concrete = route.replace(/:(\w+)/gu, (_, name: string) => init?.params?.[name] ?? `:${name}`);
        routes.push(concrete);
        const response = responses[concrete];
        if (response instanceof Error) throw response;
        if (response === undefined) throw new Error(`no route ${concrete}`);
        return response as Answer;
      },
    },
  };
};

describe('a picker row says its name, its login and its harness apart', () => {
  const glm = (wrapper: string, overrides: Record<string, unknown> = {}) =>
    runtimeView({
      wrapper,
      credential: { id: 'glm', store: 'environment', status: 'ready' },
      ...overrides,
    } as never);

  it('takes its name, login and harness from the words of its runtime, and from the runtime alone without them', () => {
    const work = glm('claude-work', { profile: 'Work' });
    const review = glm('claude-review', { profile: 'Review' });
    const words = runtimeWords([work, review], []);
    const said = pickerAccount(work, words.get('claude-work'));
    expect([said.displayName, said.loginName, said.toolName]).toEqual(['API key', 'API key', 'Claude Code']);
    expect(pickerAccount(review, words.get('claude-review')).displayName).toBe('API key 2');
    // Handed no words (a runtime nobody read the roster for) it is told apart from nothing: its own login and harness.
    const alone = pickerAccount(work);
    expect([alone.displayName, alone.loginName, alone.toolName]).toEqual(['API key', 'API key', 'Claude Code']);
  });

  it('OWNER CASE: marks the runtime Ferretry made beside the one the person set up, so no picker offers it', async () => {
    // One GLM key, set up on Codex's tool by the person; Ferretry made Claude Code for it by itself.
    const fixture = clientFixture({
      // The one Ferretry made for the login is named by the login's id; the person set up the other.
      'GET /v1/runtimes': runtimeCatalog(glm('glm'), glm('codex-glm', { harness: 'codex' })),
      'GET /v1/logins': loginList(
        loginView('glm', 'ready', {
          store: 'environment',
          label: 'GLM / Z.ai',
          harnesses: ['claude-code', 'codex'],
          usedByDerived: ['glm'],
        }),
      ),
    });
    const { accounts } = await readAccountPickerCatalog(fixture.client);
    expect(accounts.map(account => [account.wrapper, account.unasked === true])).toEqual([
      ['glm', true],
      ['codex-glm', false],
    ]);
    // The one that is offered is named for its login, and the harness it runs in is its own.
    const offered = accounts.find(account => account.unasked !== true);
    expect([offered?.displayName, offered?.loginName]).toEqual(['GLM / Z.ai', 'GLM / Z.ai']);
    expect(accounts.map(account => account.toolName)).toEqual(['Claude Code', 'Codex']);
  });

  it('marks nothing when the logins did not answer, and names the login by its tool', async () => {
    const fixture = clientFixture({ 'GET /v1/logins': new Error('down') });
    const { accounts } = await readAccountPickerCatalog(fixture.client);
    expect(accounts.every(account => account.unasked === undefined)).toBe(true);
    expect(accounts.map(account => account.loginName)).toEqual(['Claude', 'ChatGPT']);
  });
});

describe('a picker row’s name', () => {
  it('is the name of its login when it has no name of its own, never the stored name', async () => {
    const fixture = clientFixture({
      'GET /v1/runtimes': runtimeCatalog(runtimeView({ wrapper: 'claude-you' }), runtimeView({ wrapper: 'codex-you' })),
      'GET /v1/logins': loginList(loginView('login-claude-you'), loginView('login-codex-you')),
    });
    const catalog = await readAccountPickerCatalog(fixture.client);
    expect(catalog.accounts.map(row => [row.wrapper, row.displayName])).toEqual([
      ['claude-you', 'Claude'],
      ['codex-you', 'ChatGPT'],
    ]);
  });
});

describe('two accounts of one kind in the picker (O9-5)', () => {
  const twoAccounts = (emails: readonly [string | undefined, string | undefined]) =>
    clientFixture({
      'GET /v1/runtimes': runtimeCatalog(
        runtimeView({ wrapper: 'claude-you', credential: { id: 'login-a', store: 'host' } }),
        runtimeView({ wrapper: 'claude-you-2', credential: { id: 'login-b', store: 'host' } }),
      ),
      'GET /v1/logins': loginList(
        loginView('login-a', 'ready', emails[0] === undefined ? {} : { email: emails[0] }),
        loginView('login-b', 'ready', emails[1] === undefined ? {} : { email: emails[1] }),
      ),
    });

  it('names two runtimes of one kind apart, whichever account each is', async () => {
    const different = await readAccountPickerCatalog(twoAccounts(['kirin@one.example', 'kirin@two.example']).client);
    expect(different.accounts.map(row => [row.wrapper, row.displayName])).toEqual([
      ['claude-you', 'Claude'],
      ['claude-you-2', 'Claude 2'],
    ]);
    const same = await readAccountPickerCatalog(twoAccounts(['kirin@one.example', 'kirin@one.example']).client);
    expect(same.accounts.map(row => row.displayName)).toEqual(['Claude', 'Claude 2']);
  });

  it('never puts anything but what the login view shows into a name', async () => {
    const catalog = await readAccountPickerCatalog(twoAccounts(['kirin@one.example', undefined]).client);
    expect(catalog.accounts.map(row => row.displayName).join('\n')).not.toMatch(/token|secret|key/iu);
  });
});

describe('readAccountPickerCatalog', () => {
  it('reads this machine’s runtimes from one daemon-bound client', async () => {
    const fixture = clientFixture();
    const catalog = await readAccountPickerCatalog(fixture.client);

    expect(fixture.routes).toEqual(['GET /v1/runtimes', 'GET /v1/logins', 'GET /v1/runtimes/machine']);
    expect(catalog.accounts.map(row => row.wrapper)).toEqual(['claude-auto-a', 'codex-auto-b']);
  });

  it('keeps a positively empty roster distinct from a rejected read', async () => {
    const empty = clientFixture({ 'GET /v1/runtimes': runtimeCatalog() });
    expect((await readAccountPickerCatalog(empty.client)).accounts).toEqual([]);

    const broken = clientFixture({ 'GET /v1/runtimes': new Error('catalogue damaged') });
    await expect(readAccountPickerCatalog(broken.client)).rejects.toThrow('catalogue damaged');
    expect(broken.routes).toEqual(['GET /v1/runtimes', 'GET /v1/logins', 'GET /v1/runtimes/machine']);

    // Who each login is only tells runtimes apart: a login list that cannot be read leaves the roster as it was.
    const noLogins = clientFixture({ 'GET /v1/logins': new Error('logins damaged') });
    expect((await readAccountPickerCatalog(noLogins.client)).accounts.map(row => row.wrapper)).toEqual([
      'claude-auto-a',
      'codex-auto-b',
    ]);
  });
});

describe('the machine’s default in the picker', () => {
  it('marks the runtime the machine starts on by default, and only that one', async () => {
    const fixture = clientFixture({ 'GET /v1/runtimes/machine': { defaultRuntime: 'Codex Forge', tools: [] } });
    const { accounts } = await readAccountPickerCatalog(fixture.client);
    expect(accounts.map(account => [account.wrapper, account.isDefault === true])).toEqual([
      ['claude-auto-a', false],
      ['codex-auto-b', true],
    ]);
  });

  it('marks none when the machine has no default or did not answer, and keeps the roster whole', async () => {
    const none = await readAccountPickerCatalog(
      clientFixture({ 'GET /v1/runtimes/machine': { defaultRuntime: null } }).client,
    );
    expect(none.accounts.some(account => account.isDefault === true)).toBe(false);
    const silent = await readAccountPickerCatalog(
      clientFixture({ 'GET /v1/runtimes/machine': new Error('down') }).client,
    );
    expect(silent.accounts.map(account => account.wrapper)).toEqual(['claude-auto-a', 'codex-auto-b']);
    const odd = await readAccountPickerCatalog(clientFixture({ 'GET /v1/runtimes/machine': { tools: [] } }).client);
    expect(odd.accounts.some(account => account.isDefault === true)).toBe(false);
  });

  it('keeps the made runtime that is the machine’s default in the picker', async () => {
    const fixture = clientFixture({
      'GET /v1/runtimes': runtimeCatalog(
        runtimeView({ wrapper: 'claude-glm', credential: { id: 'glm', store: 'environment', status: 'ready' } }),
        runtimeView({
          wrapper: 'codex-glm',
          harness: 'codex',
          credential: { id: 'glm', store: 'environment', status: 'ready' },
        }),
      ),
      'GET /v1/logins': loginList(
        loginView('glm', 'ready', { store: 'environment', label: 'GLM', usedByDerived: ['claude-glm'] }),
      ),
      'GET /v1/runtimes/machine': { defaultRuntime: 'claude-glm' },
    });
    const { accounts } = await readAccountPickerCatalog(fixture.client);
    expect(accounts.map(account => [account.wrapper, account.unasked === true])).toEqual([
      ['claude-glm', false],
      ['codex-glm', false],
    ]);
  });
});

describe('pickerAccount', () => {
  it('offers a registered native discovery list with its display name and requires an exact default or explicit choice', () => {
    const runtime = runtimeView({
      wrapper: 'opencode-default',
      harness: HarnessKeySchema.parse('opencode'),
      harnessDisplayName: 'OpenCode',
      discovery: {
        choices: [{ id: 'deepseek/deepseek-flash', label: 'DeepSeek Flash', available: true, efforts: [] }],
      },
    });
    const account = pickerAccount(runtime);
    expect(account).toMatchObject({
      available: true,
      kind: 'opencode',
      harnessDisplayName: 'OpenCode',
      requiresModel: true,
      defaultModel: null,
      models: [{ id: 'deepseek/deepseek-flash', label: 'DeepSeek Flash', available: true, efforts: [], fast: false }],
      modelCatalog: { id: 'opencode', customIds: false, discovery: true },
    });
    const defaulted = pickerAccount({
      ...runtime,
      discovery: { ...runtime.discovery!, default: 'deepseek/deepseek-flash' },
    });
    expect(defaulted.defaultModel).toBe('deepseek/deepseek-flash');
    expect(defaulted.requiresModel).toBeUndefined();
    // a tool that names no default and says its own is used: a blank model is fine, and the page says what it starts on
    const own = pickerAccount({ ...runtime, discovery: { ...runtime.discovery!, ownDefault: true } });
    expect(own.requiresModel).toBeUndefined();
    expect(own.ownDefault).toBe(true);
    expect(own.defaultModel).toBeNull();
    expect(
      pickerAccount({ ...runtime, launch: { available: false, reason: 'Install OpenCode' } }).unavailableReason,
    ).toBe('Install OpenCode');
  });
  it('carries the name its owner typed as called, and none for a blank one or one that is the CLI name', () => {
    const base = runtimeView({ wrapper: 'claude-auto-a', name: 'Claude Atelier' });
    expect(pickerAccount({ ...base, label: 'Studio laptop' }).called).toBe('Studio laptop');
    expect(pickerAccount({ ...base, label: '   ' }).called).toBeUndefined();
    expect(pickerAccount({ ...base, label: 'claude-auto-a' }).called).toBeUndefined();
    expect(pickerAccount(base).called).toBeUndefined();
  });
  it('reads a runtime’s id, wrapper, name, harness and login verbatim', () => {
    expect(pickerAccount(runtimeView({ wrapper: 'claude-auto-a', name: 'Claude Atelier' }))).toEqual({
      id: 'rt-claude-auto-a',
      name: 'Claude Atelier',
      wrapper: 'claude-auto-a',
      displayName: 'Claude Atelier',
      loginName: 'Claude',
      toolName: 'Claude Code',
      kind: 'claude-code',
      credentialId: 'login-claude-auto-a',
      credentialStore: 'host',
      defaultModel: null,
      models: [],
      available: true,
      unavailableReason: null,
    });
  });

  it('offers a model set’s models and its resolved default', () => {
    const account = pickerAccount(
      runtimeView({
        wrapper: 'claude-auto-a',
        modelSet: {
          source: 'model-set',
          name: 'Claude models',
          models: [
            { id: 'opus', available: true },
            { id: 'haiku', available: false },
          ],
          declaredDefault: 'opus',
          default: 'opus',
        },
      }),
    );
    expect(account.defaultModel).toBe('opus');
    expect(account.models).toEqual([
      { id: 'opus', available: true },
      { id: 'haiku', available: false },
    ]);
  });

  it('leaves the default blank when the login can use none of a set’s models', () => {
    const account = pickerAccount(
      runtimeView({
        wrapper: 'claude-auto-a',
        modelSet: {
          source: 'model-set',
          name: 'Claude models',
          models: [{ id: 'opus', available: false }],
          declaredDefault: 'opus',
        },
      }),
    );
    expect(account.defaultModel).toBeNull();
  });

  it("offers exactly the login's catalog when it reads one, with each model's name, tier and efforts", () => {
    const account = pickerAccount(
      runtimeView({
        wrapper: 'claude-auto-a',
        models: {
          catalog: { id: 'zai', label: 'GLM / Z.ai', origin: 'built-in', customIds: false, docs: 'https://docs.z.ai' },
          choices: [
            {
              id: 'glm-5.3',
              label: 'GLM-5.3',
              tier: 'best',
              context: 1_000_000,
              efforts: ['low'],
              defaultEffort: 'low',
              available: true,
            },
            { id: 'glm-x', label: 'GLM X', efforts: [], available: false },
          ],
          default: 'glm-5.3',
        },
      }),
    );
    expect(account.defaultModel).toBe('glm-5.3');
    expect(account.modelCatalog).toEqual({ id: 'zai', label: 'GLM / Z.ai', customIds: false });
    expect(account.models).toEqual([
      {
        id: 'glm-5.3',
        available: true,
        label: 'GLM-5.3',
        tier: 'best',
        context: 1_000_000,
        efforts: ['low'],
        defaultEffort: 'low',
      },
      { id: 'glm-x', available: false, label: 'GLM X', efforts: [] },
    ]);
    const fastModels = pickerAccount(
      runtimeView({
        wrapper: 'claude-auto-a',
        models: {
          catalog: {
            id: 'anthropic',
            label: 'Anthropic',
            origin: 'built-in',
            customIds: false,
            docs: 'https://x.test',
          },
          choices: [
            { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: [], fast: true, available: true },
            { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: [], fast: false, available: true },
          ],
        },
      }),
    );
    expect(fastModels.models.map(model => model.fast)).toEqual([true, false]);
    const unset = pickerAccount(
      runtimeView({
        wrapper: 'claude-auto-a',
        models: {
          catalog: { id: 'zai', label: 'GLM / Z.ai', origin: 'file', customIds: true, docs: 'https://docs.z.ai' },
          choices: [],
        },
      }),
    );
    expect(unset.defaultModel).toBeNull();
  });

  it('carries the machine’s own reason a runtime cannot launch', () => {
    const account = pickerAccount(
      runtimeView({ wrapper: 'claude-auto-a', launch: { available: false, reason: 'Sign in to launch' } }),
    );
    expect(account).toMatchObject({ available: false, unavailableReason: 'Sign in to launch' });
  });

  it('carries the models Ollama has installed, and what the daemon last read from it', () => {
    const local = localModelsFixture('found');
    const account = pickerAccount(
      runtimeView({
        wrapper: 'codex-auto-ollama',
        harness: 'codex',
        models: {
          catalog: {
            id: 'ollama',
            label: 'Ollama',
            origin: 'built-in',
            customIds: true,
            docs: 'https://docs.ollama.com',
            detect: 'ollama',
          },
          choices: [
            { id: 'gpt-oss:20b', label: 'gpt-oss:20b', tier: 'best', efforts: [], available: true, local: true },
            { id: 'qwen3-coder:30b', label: 'qwen3-coder:30b', efforts: [], available: true, local: true },
            { id: 'llama3', label: 'llama3', efforts: [], available: true },
          ],
          local,
        },
      }),
    );
    expect(account.models.map(model => model.local)).toEqual([true, true, undefined]);
    expect(account.modelCatalog).toEqual({
      id: 'ollama',
      label: 'Ollama',
      customIds: true,
      detect: 'ollama',
      local,
    });
  });
});

describe('readAccountPickerHealth', () => {
  it('reads every login’s status with a plain GET, keyed by login id', async () => {
    const fixture = clientFixture();
    const result = await readAccountPickerHealth(fixture.client);

    // A GET, and only a GET: the daemon calls no provider to answer it, so the store may hydrate it on mount.
    expect(fixture.routes).toEqual(['GET /v1/logins']);
    expect(result.error).toBeNull();
    expect(result.health.get('login-claude-auto-a')).toMatchObject({
      credentialId: 'login-claude-auto-a',
      word: 'ready',
    });
    expect(result.health.get('login-codex-auto-b')?.word).toBe('needs_sign_in');
  });

  it('refuses a status word this build does not have', async () => {
    const fixture = clientFixture({
      'GET /v1/logins': {
        ...logins,
        logins: [{ ...loginView('login-claude-auto-a'), status: { ...loginStatus(), word: 'fine' } }],
      },
    });
    await expect(readAccountPickerHealth(fixture.client)).rejects.toThrow();
  });
});

describe('checkAccountPickerHealth', () => {
  it('reads the list, then POSTs one check per login that offers one', async () => {
    const fixture = clientFixture();
    const result = await checkAccountPickerHealth(fixture.client);

    expect(fixture.routes).toEqual([
      'GET /v1/logins',
      'POST /v1/logins/login-claude-auto-a/check',
      'POST /v1/logins/login-codex-auto-b/check',
    ]);
    expect(result.error).toBeNull();
    // The check's own answer replaces what the list read.
    expect(result.health.get('login-codex-auto-b')?.word).toBe('ready');
  });

  it('skips a login the machine offers no check for', async () => {
    const fixture = clientFixture({
      'GET /v1/logins': loginList(
        loginView('login-claude-auto-a'),
        loginView('login-env', 'ready', { checkNow: { available: false, reason: 'From the environment' } }),
      ),
    });
    const result = await checkAccountPickerHealth(fixture.client);

    expect(fixture.routes).toEqual(['GET /v1/logins', 'POST /v1/logins/login-claude-auto-a/check']);
    expect(result.health.get('login-env')?.word).toBe('ready');
  });

  it('keeps the listed status for a login whose check failed, and says why beside the rows', async () => {
    const fixture = clientFixture({
      'POST /v1/logins/login-codex-auto-b/check': new Error('this machine refused the check'),
    });
    const result = await checkAccountPickerHealth(fixture.client);

    expect(result.health.get('login-claude-auto-a')?.word).toBe('ready');
    expect(result.health.get('login-codex-auto-b')?.word).toBe('needs_sign_in');
    expect(result.error).toBe('this machine refused the check');
  });

  it('names a failure that is not an Error in words', async () => {
    const fixture = clientFixture();
    const original = fixture.client.call;
    const client: RuntimesClient = {
      call: async <Answer = unknown>(route: string, init?: Parameters<typeof original>[1]): Promise<Answer> => {
        if (route.endsWith('/check')) throw 'refused';
        return await original<Answer>(route, init);
      },
    };
    const result = await checkAccountPickerHealth(client);

    expect(result.error).toBe('refused; refused');
  });

  it('fails as a whole when the list itself cannot be read', async () => {
    const fixture = clientFixture({ 'GET /v1/logins': new Error('machine asleep') });
    await expect(checkAccountPickerHealth(fixture.client)).rejects.toThrow('machine asleep');
  });
});

it('says beside a runtime what of its profile is not used with its login, for the page a ferret starts on', () => {
  const beside = { place: 'signed-in', leftOut: ['ANTHROPIC_BASE_URL'], takenOut: [], kept: [] } as const;
  const runtime = runtimeView({ wrapper: 'claude-you' });
  expect(pickerAccount({ ...runtime, beside }).leftOut).toContain('ANTHROPIC_BASE_URL of this profile is not used');
  expect(pickerAccount(runtime)).not.toHaveProperty('leftOut');
});

import { describe, expect, test } from 'bun:test';
import { secretReference } from '@ferretry/core-vault/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Logins } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import {
  isOpencodeProviderVariable,
  keyReferenceIssue,
  LoginFileSchema,
  LoginsPort,
  opencodeKeyMissing,
  opencodeVariableIssue,
  type LoginFile,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { emptyVault } from '../support/fake-vault.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import { deriveLoginChange, LoginChangeRefusal, type LoginChangeFacts } from '../../daemon/lib/changes/derive.ts';
import { loginKinds } from '../../daemon/lib/kinds.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset, presetLoginRefusal } from '../../daemon/lib/presets/login.ts';
import { ProviderPresetFileSchema, presetFromFile } from '../../daemon/lib/presets/schema.ts';
import { presetView } from '../../daemon/lib/provider-probe/presets.ts';
import { credentialIssues, credentialOf } from '../../daemon/lib/shared/credential.ts';
import { credentialEnvironments, credentialHarnessKeys, credentialVariables } from '../../daemon/lib/shared/halves.ts';
import { builtInModelCatalogs } from '../../daemon/lib/catalog/catalog.ts';
import { presetDefaultEnv } from '../support/preset-env.ts';

/**
 * OPENCODE ON THE OWNER'S OWN PROVIDER (docs/provider-presets.md § OpenCode on your own provider). A login keeps an `opencode:`
 * half beside its `claude:` / `codex:` / `copilot:` halves: the provider variables OpenCode reads (models.dev's `env` names) with the
 * key ONLY as a `${secret:NAME}` reference — the same secret the provider's other halves spend.
 */

const KEY = secretReference('ZAI_API_KEY');
const zai = () =>
  builtInPresets().find(entry => entry.id === 'zai-glm') as NonNullable<ReturnType<typeof builtInPresets>[number]>;
const ZAI_ENV = presetDefaultEnv(zai());

const OPENCODE_HALF = { ZHIPU_API_KEY: KEY };

const file = (extra: Record<string, unknown> = {}): LoginFile =>
  ({
    harness: 'claude-code',
    store: 'environment',
    preset: 'zai-glm',
    claude: { env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: KEY } },
    opencode: { env: OPENCODE_HALF },
    ...extra,
  }) as LoginFile;

const files = new Map<string, LoginFile>([
  ['zai', file()],
  ['zai-claude-only', file({ opencode: undefined })],
]);

const depsOf = (map: ReadonlyMap<string, LoginFile>): Parameters<typeof loginKinds>[0] => ({
  files: () => map,
  clock: { sleep: async () => undefined },
  view: async id => sampleLogin(id),
  check: async id => sampleLogin(id),
  launchStore: async () => ({ kind: 'none' }),
  shareCredential: async () => undefined,
  credentialProblem: async () => undefined,
  startSignIn: async () => {
    throw new Error('must not sign in');
  },
  signInStatus: async () => {
    throw new Error('must not sign in');
  },
});
const kinds = loginKinds(depsOf(files));

describe('the login file', () => {
  test('an opencode half parses, and its key is a secret reference', () => {
    expect(LoginFileSchema.parse(file()).opencode?.env.ZHIPU_API_KEY).toBe(KEY);
  });

  test('a raw key in the opencode half is refused, as it is in every other half', () => {
    const raw = LoginFileSchema.safeParse(
      file({ opencode: { env: { ZHIPU_API_KEY: 'sk-live-0123456789abcdef0123456789abcdef' } } }),
    );
    expect(raw.success).toBe(false);
  });

  test('the rules that span fields: a provider variable, never OpenCode’s own selectors, no Codex provider, store environment', () => {
    const issues = (extra: Record<string, unknown>) => credentialIssues(credentialOf(file(extra)));
    expect(issues({})).toEqual([]);
    expect(issues({ opencode: { env: {} } })).toEqual(['the "opencode:" half must set at least one provider variable']);
    expect(issues({ opencode: { env: { ...OPENCODE_HALF, OPENCODE_CONFIG: '/tmp/x.json' } } })).toEqual([
      'the "opencode:" half sets provider variables only; OPENCODE_CONFIG selects OpenCode’s own configuration and is set by Ferretry',
    ]);
    expect(
      issues({ opencode: { env: OPENCODE_HALF, codexProvider: { id: 'x', name: 'X', baseUrl: 'https://x.example' } } }),
    ).toEqual(['"codexProvider" points Codex at a model provider — it goes in "codex:", not "opencode:"']);
    expect(
      credentialIssues(credentialOf({ harness: 'claude-code', store: 'ferretry', opencode: { env: {} } } as LoginFile)),
    ).toEqual(['"opencode" belongs only to a login with store: environment — this one is store: ferretry']);
  });

  test('its variables are enumerated as a half of their own, for the secrets it names', () => {
    expect(credentialEnvironments(credentialOf(files.get('zai') as LoginFile))).toContainEqual(OPENCODE_HALF);
    // ...and never lent to a probe of a CLI half: the key a tool half holds is not paired with another half's address.
    expect(credentialVariables(credentialOf(files.get('zai') as LoginFile))).not.toHaveProperty('ZHIPU_API_KEY');
  });
});

describe('who spends the login', () => {
  test('OpenCode stays a tool of the login, with or without the half', () => {
    expect(credentialHarnessKeys(credentialOf(files.get('zai') as LoginFile))).toEqual(['claude-code', 'opencode']);
    expect(credentialHarnessKeys(credentialOf(files.get('zai-claude-only') as LoginFile))).toEqual([
      'claude-code',
      'opencode',
    ]);
  });
});

describe('what OpenCode is handed', () => {
  test('exactly the opencode half: the provider key as a reference, nothing of the other halves', async () => {
    expect(await kinds.endpoint.env('zai', 'opencode')).toEqual(OPENCODE_HALF);
  });

  test('Claude Code never receives the OpenCode variables', async () => {
    expect(await kinds.endpoint.env('zai', 'claude-code')).toEqual({
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
      ANTHROPIC_AUTH_TOKEN: KEY,
    });
  });

  test('a login without an opencode half keeps handing OpenCode what it always did, plus its preset’s one key', async () => {
    expect(await kinds.endpoint.env('zai-claude-only', 'opencode')).toEqual({
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
      ANTHROPIC_AUTH_TOKEN: KEY,
      ZHIPU_API_KEY: KEY,
    });
  });

  test('a value that looks like a raw secret, or an OpenCode selector, is dropped, not passed on', async () => {
    const dirty = new Map(files);
    dirty.set(
      'dirty',
      file({
        opencode: {
          env: {
            ZHIPU_API_KEY: 'sk-live-0123456789abcdef0123456789abcdef',
            OPENCODE_CONFIG: '/tmp/x.json',
            OTHER_API_KEY: KEY,
          },
        },
      }),
    );
    expect(await loginKinds(depsOf(dirty)).endpoint.env('dirty', 'opencode')).toEqual({ OTHER_API_KEY: KEY });
  });
});

describe('the z.ai preset', () => {
  test('carries an opencode half whose key is the provider’s one secret, by name', () => {
    expect(zai().opencode?.env.ZHIPU_API_KEY?.secretName).toBe('ZAI_API_KEY');
  });

  test('its view lists OpenCode as a tool of the provider', () => {
    const view = presetView(zai(), builtInModelCatalogs());
    const half = view.halves?.find(entry => entry.harness === 'opencode');
    expect(half?.offered).toEqual({ available: true });
    expect(half?.docs).toBe('https://opencode.ai/docs/providers/');
  });

  test('and the models its catalog gives OpenCode, when the catalog has them', () => {
    const catalogs = builtInModelCatalogs();
    const zaiCatalog = catalogs.zai;
    if (zaiCatalog === undefined || zaiCatalog.copilot === undefined) throw new Error('the z.ai catalog is missing');
    const view = presetView(zai(), { ...catalogs, zai: { ...zaiCatalog, opencode: zaiCatalog.copilot } });
    expect(view.halves?.find(entry => entry.harness === 'opencode')?.models).toEqual(
      expect.arrayContaining(['glm-5.4']),
    );
  });

  test('a login from it carries the opencode half with the one key the person gave, and no key of its own', () => {
    const input = { env: ZAI_ENV };
    expect(presetLoginRefusal(zai(), input)).toBeUndefined();
    const login = credentialFromPreset(zai(), input);
    expect(login.opencode).toEqual({ env: OPENCODE_HALF });
    expect(credentialIssues(login)).toEqual([]);
    expect(JSON.stringify(login)).not.toMatch(/sk-/u);
  });

  test('a login for the Claude Code half alone has no opencode half; asking for both gets it', () => {
    expect(credentialFromPreset(zai(), { env: ZAI_ENV, halves: ['claude'] }).opencode).toBeUndefined();
    expect(credentialFromPreset(zai(), { env: ZAI_ENV, halves: ['claude'], opencode: 'with' }).opencode).toEqual({
      env: OPENCODE_HALF,
    });
  });

  test('the person’s own provider variable wins over the preset’s', () => {
    const login = credentialFromPreset(zai(), { env: { ...ZAI_ENV, ZHIPU_API_KEY: '${secret:MY_ZAI}' } });
    expect(login.opencode?.env).toEqual({ ZHIPU_API_KEY: '${secret:MY_ZAI}' });
    expect(login.env).toBeUndefined();
  });

  test('a preset without an opencode half makes none, and refuses to be asked for one', () => {
    const deepseek = builtInPresets().find(entry => entry.id === 'deepseek')!;
    expect(
      credentialFromPreset(deepseek, { env: presetDefaultEnv(deepseek), opencode: 'with' }).opencode,
    ).toBeUndefined();
    expect(presetLoginRefusal(deepseek, { env: presetDefaultEnv(deepseek), opencode: 'with' })).toBe(
      'DeepSeek does not drive OpenCode',
    );
  });
});

describe('a preset file with an opencode half', () => {
  const base = {
    label: 'X',
    summary: 'x',
    docs: 'https://x.example/docs',
    verified: '2026-12-17',
    harness: 'claude',
    env: { ANTHROPIC_AUTH_TOKEN: { secretName: 'X_KEY' }, ANTHROPIC_BASE_URL: { value: 'https://x.example' } },
    test: { kind: 'none', reason: 'none' },
    quota: { source: 'none', note: 'none' },
  };
  const opencode = (env: Record<string, unknown>) => ({ ...base, opencode: { env } });
  const messages = (input: unknown): string[] => {
    const parsed = ProviderPresetFileSchema.safeParse(input);
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
  };

  test('parses beside a one-CLI preset, and is carried into the read preset', () => {
    const input = opencode({ X_API_KEY: { secretName: 'X_KEY' } });
    expect(messages(input)).toEqual([]);
    const read = presetFromFile('x', ProviderPresetFileSchema.parse(input), 'file');
    expect(Object.keys(read.opencode?.env ?? {})).toEqual(['X_API_KEY']);
    expect(read.env.X_API_KEY).toBeUndefined();
  });

  test('refuses a key that is a secret no other half spends, so a second key never appears quietly', () => {
    expect(messages(opencode({ X_API_KEY: { secretName: 'OTHER_KEY' } }))).toEqual([
      'X_API_KEY in "opencode:" is the secret OTHER_KEY, which no other half of this preset spends: a provider has one key',
    ]);
  });

  test('refuses OpenCode’s own selectors, an empty half and a Codex provider', () => {
    expect(messages(opencode({ OPENCODE_CONFIG: { value: '/x' }, X_API_KEY: { secretName: 'X_KEY' } }))).toEqual([
      'the "opencode:" half sets provider variables only; OPENCODE_CONFIG selects OpenCode’s own configuration and is set by Ferretry',
    ]);
    expect(messages(opencode({}))).toEqual(['the "opencode:" half must set at least one provider variable']);
    expect(
      messages({
        ...base,
        opencode: {
          env: { X_API_KEY: { secretName: 'X_KEY' } },
          codexProvider: { id: 'x', name: 'X', baseUrl: 'https://x' },
        },
      }),
    ).not.toEqual([]);
  });
});

describe('the add-login change', () => {
  const facts: LoginChangeFacts = { machineName: 'this machine', presets: builtInPresets(), usedBy: () => [] };
  const refusal = (work: () => unknown): string => {
    try {
      work();
    } catch (error) {
      if (error instanceof LoginChangeRefusal) return error.message;
      throw error;
    }
    throw new Error('expected a refusal');
  };
  const patchOf = (edit: ReturnType<typeof deriveLoginChange>): Record<string, unknown> =>
    (edit.writes[0] as { patch: Record<string, unknown> }).patch;
  const add = (halves?: string[]) =>
    deriveLoginChange(
      new Map(),
      {
        kind: 'login.add',
        id: 'zai',
        harness: 'claude-code',
        store: 'environment',
        preset: 'zai-glm',
        env: ZAI_ENV,
        ...(halves === undefined ? {} : { halves }),
      } as never,
      facts,
    );

  test('a z.ai login names OpenCode among its tools and writes the half', () => {
    const edit = add();
    expect(edit.summary).toBe('Add a Claude Code + GitHub Copilot + OpenCode login zai from GLM / Z.ai');
    expect((patchOf(edit).opencode as { env: Record<string, string> }).env).toEqual(OPENCODE_HALF);
  });

  test('halves claude + opencode make a login for those two', () => {
    const edit = add(['claude-code', 'opencode']);
    expect(edit.summary).toBe('Add a Claude Code + OpenCode login zai from GLM / Z.ai');
    expect(patchOf(edit).copilot).toBeUndefined();
    expect(patchOf(edit).opencode).toEqual({ env: OPENCODE_HALF });
  });

  test('halves naming OpenCode alone are refused in a sentence', () => {
    expect(refusal(() => add(['opencode']))).toBe(
      'An OpenCode login is made together with a CLI half: ask for halves claude-code and opencode',
    );
  });

  test('halves naming OpenCode for a preset that does not drive it are refused', () => {
    expect(
      refusal(() =>
        deriveLoginChange(
          new Map(),
          {
            kind: 'login.add',
            id: 'oa',
            harness: 'codex',
            halves: ['codex', 'opencode'],
            store: 'environment',
            preset: 'openai-api-key',
            env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' },
          } as never,
          facts,
        ),
      ),
    ).toBe('OpenAI API key does not drive OpenCode');
  });
});

/**
 * ONE RULE FOR AN OPENCODE HALF (contract/opencode-provider.ts), the sibling of the copilot half's: the allowlist and the key as
 * exactly one reference are judged the same way for a login file a person writes and for a preset, by the same helper.
 */
describe('one rule for an opencode half, in a login file and in a preset', () => {
  const fileMessages = (env: Record<string, string>): string[] => {
    const parsed = LoginFileSchema.safeParse(file({ opencode: { env } }));
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
  };
  const presetMessages = (env: Record<string, unknown>): string[] => {
    const parsed = ProviderPresetFileSchema.safeParse({
      label: 'X',
      summary: 'x',
      docs: 'https://x.example/docs',
      verified: '2026-12-17',
      harness: 'claude',
      env: { ANTHROPIC_AUTH_TOKEN: { secretName: 'X_KEY' }, ANTHROPIC_BASE_URL: { value: 'https://x.example' } },
      opencode: { env },
      test: { kind: 'none', reason: 'none' },
      quota: { source: 'none', note: 'none' },
    });
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
  };
  const KEY_SENTENCE = (name: string) =>
    `${name} in "opencode:" is written as exactly one secret reference, like \${secret:ZAI_API_KEY}, never a value`;

  test('a literal, mixed or doubled key is refused; only one whole secret reference is a key', () => {
    expect(fileMessages({ ZHIPU_API_KEY: 'none' })).toEqual([KEY_SENTENCE('ZHIPU_API_KEY')]);
    expect(fileMessages({ ZHIPU_API_KEY: `Bearer ${KEY}` })).toHaveLength(1);
    expect(fileMessages({ ZHIPU_API_KEY: `${KEY}${KEY}` })).toHaveLength(1);
    expect(fileMessages({ ZHIPU_API_KEY: KEY })).toEqual([]);
    expect(presetMessages({ X_API_KEY: { value: 'none' } })).toEqual([KEY_SENTENCE('X_API_KEY')]);
    expect(presetMessages({ X_API_KEY: { secretName: 'X_KEY' } })).toEqual([]);
  });

  test('a half takes provider key variables and no other name, not a process variable or a selector', () => {
    for (const name of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'AWS_REGION', 'HOME'])
      expect(fileMessages({ ZHIPU_API_KEY: KEY, [name]: 'x' })).toEqual([
        `${name} is not a variable the "opencode:" half takes; it sets provider key variables only (…_API_KEY, …_AUTH_TOKEN or …_BEARER_TOKEN)`,
      ]);
    expect(fileMessages({ OPENCODE_API_KEY: KEY })).toEqual([
      'the "opencode:" half sets provider variables only; OPENCODE_API_KEY selects OpenCode’s own configuration and is set by Ferretry',
    ]);
    expect(fileMessages({ AWS_BEARER_TOKEN_BEDROCK: KEY, ANTHROPIC_AUTH_TOKEN: KEY })).toEqual([]);
    expect(presetMessages({ NODE_OPTIONS: { value: '--require x' } })).not.toEqual([]);
    expect(presetMessages({ X_API_KEY: { secretName: 'X_KEY' }, AWS_REGION: { value: 'us-east-1' } })).not.toEqual([]);
  });

  test('a person’s value for a preset’s opencode variable is judged by the same rule', () => {
    expect(presetLoginRefusal(zai(), { env: { ...ZAI_ENV, ZHIPU_API_KEY: 'none' } })).toBe(
      'ZHIPU_API_KEY is a secret: store it in the secret store and write ${secret:NAME} here, never the value',
    );
    expect(presetLoginRefusal(zai(), { env: { ...ZAI_ENV, ZHIPU_API_KEY: `Bearer ${KEY}` } })).toBe(
      KEY_SENTENCE('ZHIPU_API_KEY'),
    );
    expect(presetLoginRefusal(zai(), { env: ZAI_ENV })).toBeUndefined();
  });

  test('the shared helpers on their own', () => {
    expect(opencodeVariableIssue('ZHIPU_API_KEY', undefined)).toBeUndefined();
    expect(opencodeVariableIssue('NODE_OPTIONS', undefined)).toContain('is not a variable the "opencode:" half takes');
    expect(keyReferenceIssue('X_API_KEY', KEY, 'opencode')).toBeUndefined();
    expect(isOpencodeProviderVariable('NEWCO_API_KEY')).toBe(true);
    expect(isOpencodeProviderVariable('OPENCODE_API_KEY')).toBe(false);
    expect(isOpencodeProviderVariable('API_KEY')).toBe(false);
  });
});

/** The Ferrets half that offers the Logins hook, so the plugin under test can register its kinds. */
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Login owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    hooks: { offers: [{ hook: Logins }] },
  }),
  { build: () => ({}) },
);

describe('a login made for a shared-key preset that gives OpenCode no key', () => {
  const shared = (extra: Record<string, unknown>) => ({ ...file({ opencode: undefined }), ...extra }) as LoginFile;

  test('is detected: no opencode half and no whole reference its preset maps', () => {
    expect(opencodeKeyMissing(file())).toBe(false);
    expect(opencodeKeyMissing(file({ opencode: undefined }))).toBe(false);
    expect(opencodeKeyMissing(shared({ claude: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-raw-value-123456789' } } }))).toBe(
      true,
    );
    expect(opencodeKeyMissing(shared({ claude: { env: {} } }))).toBe(true);
    // A preset outside the table, or no preset at all, keeps the shared variables it always handed OpenCode.
    expect(opencodeKeyMissing(shared({ preset: 'deepseek', claude: { env: {} } }))).toBe(false);
    expect(opencodeKeyMissing(shared({ preset: undefined, claude: { env: {} } }))).toBe(false);
  });

  test('is refused at launch in a sentence that says what to add, and a login that has the key is not', async () => {
    const host = await testHost({
      plugins: [owner, daemon],
      fakes: { gate: new FakeGate(), vault: emptyVault() },
      config: {
        logins: {
          'zai-mapped': file({ opencode: undefined }),
          'zai-unkeyed': shared({ claude: { env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' } } }),
        },
      },
    });
    try {
      const api = host.provided(LoginsPort);
      expect(await api.launchRefusal('zai-mapped', 'opencode')).toBeUndefined();
      expect(await api.launchRefusal('zai-unkeyed', 'opencode')).toBe(
        "Login zai-unkeyed gives OpenCode no provider key; add its OpenCode key in the login's environment",
      );
    } finally {
      await host.stop();
    }
  });
});

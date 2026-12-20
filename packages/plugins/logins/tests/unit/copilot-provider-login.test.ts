import { describe, expect, test } from 'bun:test';
import { secretReference } from '@ferretry/core-vault/contract';
import { copilotValueIssue, copilotVariableIssue, LoginFileSchema, type LoginFile } from '../../contract/index.ts';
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
 * GITHUB COPILOT ON THE OWNER'S OWN PROVIDER (docs/provider-presets.md § GitHub Copilot on your own provider). A login keeps a
 * `copilot:` half beside its `claude:` / `codex:` halves: the provider type, base URL and model as plain values and the key
 * ONLY as a `${secret:NAME}` reference — the same secret the provider's other halves spend.
 */

const KEY = secretReference('ZAI_API_KEY');
const zai = () =>
  builtInPresets().find(entry => entry.id === 'zai-glm') as NonNullable<ReturnType<typeof builtInPresets>[number]>;
const ZAI_ENV = presetDefaultEnv(zai());

const COPILOT_HALF = {
  COPILOT_PROVIDER_TYPE: 'anthropic',
  COPILOT_PROVIDER_BASE_URL: 'https://api.z.ai/api/anthropic',
  COPILOT_PROVIDER_API_KEY: KEY,
  COPILOT_MODEL: 'glm-5.4',
};

const file = (extra: Record<string, unknown> = {}): LoginFile =>
  ({
    harness: 'claude-code',
    store: 'environment',
    preset: 'zai-glm',
    claude: { env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: KEY } },
    copilot: { env: COPILOT_HALF },
    ...extra,
  }) as LoginFile;

const files = new Map<string, LoginFile>([
  ['zai', file()],
  ['zai-claude-only', file({ copilot: undefined })],
  [
    'copilot-only',
    {
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      copilot: { env: COPILOT_HALF },
    } as LoginFile,
  ],
  [
    'token',
    {
      harness: 'codex',
      store: 'environment',
      preset: 'github-copilot-api-key',
      env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
    } as LoginFile,
  ],
]);

const kinds = loginKinds({
  files: () => files,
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

const keysOf = (name: string): readonly string[] => credentialHarnessKeys(credentialOf(files.get(name) as LoginFile));

describe('the login file', () => {
  test('a copilot half parses, and its key is a secret reference', () => {
    const parsed = LoginFileSchema.parse(file());
    expect(parsed.copilot?.env.COPILOT_PROVIDER_API_KEY).toBe(KEY);
  });

  test('a raw key in the copilot half is refused, as it is in every other half', () => {
    const raw = LoginFileSchema.safeParse(
      file({
        copilot: { env: { ...COPILOT_HALF, COPILOT_PROVIDER_API_KEY: 'sk-live-0123456789abcdef0123456789abcdef' } },
      }),
    );
    expect(raw.success).toBe(false);
  });

  test('a copilot half takes no Codex provider: that belongs in the codex half', () => {
    const login = file({
      copilot: { env: COPILOT_HALF, codexProvider: { id: 'x', name: 'X', baseUrl: 'https://x.example' } },
    });
    expect(credentialIssues(credentialOf(login))).toEqual([
      '"codexProvider" points Codex at a model provider — it goes in "codex:", not "copilot:"',
    ]);
  });

  test('the rules that span fields: only COPILOT_ names, an address, a known provider type, and a store that holds environment', () => {
    const issues = (extra: Record<string, unknown>) => credentialIssues(credentialOf(file(extra)));
    expect(issues({})).toEqual([]);
    expect(issues({ copilot: { env: { ...COPILOT_HALF, ANTHROPIC_BASE_URL: 'https://x.example' } } })).toEqual([
      'the "copilot:" half sets GitHub Copilot variables only (COPILOT_…); ANTHROPIC_BASE_URL belongs in another half',
    ]);
    expect(issues({ copilot: { env: { COPILOT_PROVIDER_TYPE: 'anthropic' } } })).toEqual([
      'the "copilot:" half must set COPILOT_PROVIDER_BASE_URL',
    ]);
    expect(issues({ copilot: { env: { ...COPILOT_HALF, COPILOT_PROVIDER_TYPE: 'gemini' } } })).toEqual([
      'COPILOT_PROVIDER_TYPE in "copilot:" is not a provider type; GitHub Copilot takes openai, azure or anthropic',
    ]);
    expect(
      credentialIssues(credentialOf({ harness: 'claude-code', store: 'ferretry', copilot: { env: {} } } as LoginFile)),
    ).toEqual(['"copilot" belongs only to a login with store: environment — this one is store: ferretry']);
  });

  test('a login with only a copilot half still names the variables that authenticate it', () => {
    expect(credentialEnvironments(credentialOf(files.get('copilot-only') as LoginFile))).toContainEqual(COPILOT_HALF);
    expect(credentialVariables(credentialOf(files.get('copilot-only') as LoginFile))).toEqual({});
    expect(credentialIssues(credentialOf(files.get('copilot-only') as LoginFile))).toEqual([]);
  });
});

describe('who spends the login', () => {
  test('Copilot is one more tool of the provider’s one login, none taken away', () => {
    expect(keysOf('zai')).toEqual(['claude-code', 'opencode', 'copilot']);
    expect(keysOf('zai-claude-only')).toEqual(['claude-code', 'opencode']);
  });

  test('a login that is only a copilot half is Copilot’s alone', () => {
    expect(keysOf('copilot-only')).toEqual(['copilot']);
  });

  test('the GitHub token login still belongs to Copilot alone', () => {
    expect(keysOf('token')).toEqual(['copilot']);
  });
});

describe('what Copilot is handed', () => {
  test('exactly the copilot half: the provider variables and the key as a reference, nothing of the other halves', async () => {
    expect(await kinds.endpoint.env('zai', 'copilot')).toEqual(COPILOT_HALF);
    expect(await kinds.endpoint.env('copilot-only', 'copilot')).toEqual(COPILOT_HALF);
  });

  test('no GitHub token is needed or invented for a provider login', async () => {
    expect(Object.keys(await kinds.endpoint.env('zai', 'copilot'))).not.toContain('COPILOT_GITHUB_TOKEN');
  });

  test('Claude Code never receives the Copilot variables, and keeps what it always had', async () => {
    expect(await kinds.endpoint.env('zai', 'claude-code')).toEqual({
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
      ANTHROPIC_AUTH_TOKEN: KEY,
    });
  });

  test('a login without a copilot half is refused for Copilot, and a Copilot-only login for Claude Code', async () => {
    await expect(kinds.endpoint.env('zai-claude-only', 'copilot')).rejects.toThrow(
      'Login zai-claude-only cannot be spent by copilot',
    );
    await expect(kinds.endpoint.env('copilot-only', 'claude-code')).rejects.toThrow(
      'Login copilot-only cannot be spent by claude-code',
    );
  });

  test('the GitHub token login still hands Copilot its token variable alone', async () => {
    expect(await kinds['api-key'].env('token', 'copilot')).toEqual({
      COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}',
    });
  });

  test('a value that looks like a raw secret is dropped, not passed on', async () => {
    const dirty = new Map(files);
    dirty.set(
      'dirty',
      file({
        copilot: { env: { ...COPILOT_HALF, COPILOT_PROVIDER_API_KEY: 'sk-live-0123456789abcdef0123456789abcdef' } },
      }),
    );
    const dirtyKinds = loginKinds({ ...depsOf(dirty) });
    expect((await dirtyKinds.endpoint.env('dirty', 'copilot')).COPILOT_PROVIDER_API_KEY).toBeUndefined();
  });
});

function depsOf(map: ReadonlyMap<string, LoginFile>): Parameters<typeof loginKinds>[0] {
  return {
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
  };
}

describe('the z.ai preset', () => {
  test('carries a copilot half whose key is the provider’s one secret, by name', () => {
    const half = zai().copilot;
    expect(half?.env.COPILOT_PROVIDER_TYPE?.value).toBe('anthropic');
    expect(half?.env.COPILOT_PROVIDER_BASE_URL?.value).toBe('https://api.z.ai/api/anthropic');
    expect(half?.env.COPILOT_PROVIDER_API_KEY?.secretName).toBe('ZAI_API_KEY');
    expect(half?.env.COPILOT_MODEL?.value).toBe('glm-5.4');
  });

  test('its view lists Copilot as a tool of the provider, with the models its catalog gives Copilot', () => {
    const view = presetView(zai(), builtInModelCatalogs());
    const half = view.halves?.find(entry => entry.harness === 'copilot');
    expect(half?.offered).toEqual({ available: true });
    expect(half?.models).toEqual(expect.arrayContaining(['glm-5.4']));
  });

  test('a login from it carries the copilot half with the one key the person gave, and no key of its own', () => {
    const input = { env: ZAI_ENV };
    expect(presetLoginRefusal(zai(), input)).toBeUndefined();
    const login = credentialFromPreset(zai(), input);
    expect(login.copilot).toEqual({ env: COPILOT_HALF });
    expect(credentialIssues(login)).toEqual([]);
    expect(JSON.stringify(login)).not.toMatch(/sk-/u);
  });

  test('a login for the Claude Code half alone has no copilot half; Copilot alone has only that', () => {
    expect(credentialFromPreset(zai(), { env: ZAI_ENV, halves: ['claude'] }).copilot).toBeUndefined();
    const only = credentialFromPreset(zai(), { env: ZAI_ENV, copilot: 'only' });
    expect(only.copilot).toEqual({ env: COPILOT_HALF });
    expect(only.claude).toBeUndefined();
    expect(credentialIssues(only)).toEqual([]);
  });

  test('the person’s own model and address win over the preset’s', () => {
    const login = credentialFromPreset(zai(), {
      env: { ...ZAI_ENV, COPILOT_MODEL: 'glm-5.3', COPILOT_PROVIDER_BASE_URL: 'https://proxy.example/anthropic' },
    });
    expect(login.copilot?.env).toMatchObject({
      COPILOT_MODEL: 'glm-5.3',
      COPILOT_PROVIDER_BASE_URL: 'https://proxy.example/anthropic',
    });
    expect(login.env).toBeUndefined();
  });

  test('a preset without a copilot half makes no copilot half, even when one is asked for', () => {
    const deepseek = builtInPresets().find(entry => entry.id === 'deepseek')!;
    expect(
      credentialFromPreset(deepseek, { env: presetDefaultEnv(deepseek), copilot: 'with' }).copilot,
    ).toBeUndefined();
    expect(presetLoginRefusal(deepseek, { env: presetDefaultEnv(deepseek), copilot: 'only' })).toBe(
      'DeepSeek does not drive GitHub Copilot',
    );
  });
});

describe('a preset file with a copilot half', () => {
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
  const copilot = (env: Record<string, unknown>) => ({
    ...base,
    copilot: { env },
  });
  const parse = (input: unknown) => ProviderPresetFileSchema.safeParse(input);
  const messages = (input: unknown): string[] => {
    const parsed = parse(input);
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
  };

  test('parses beside a one-CLI preset, and is carried into the read preset', () => {
    const file = copilot({
      COPILOT_PROVIDER_TYPE: { value: 'openai' },
      COPILOT_PROVIDER_BASE_URL: { value: 'https://x.example/v1' },
      COPILOT_PROVIDER_API_KEY: { secretName: 'X_KEY' },
    });
    expect(messages(file)).toEqual([]);
    const read = presetFromFile('x', ProviderPresetFileSchema.parse(file), 'file');
    expect(Object.keys(read.copilot?.env ?? {})).toEqual([
      'COPILOT_PROVIDER_TYPE',
      'COPILOT_PROVIDER_BASE_URL',
      'COPILOT_PROVIDER_API_KEY',
    ]);
    expect(read.env.COPILOT_PROVIDER_API_KEY).toBeUndefined();
  });

  test('refuses a copilot half whose key is a secret no other half spends, so a second key never appears quietly', () => {
    expect(
      messages(
        copilot({
          COPILOT_PROVIDER_BASE_URL: { value: 'https://x.example/v1' },
          COPILOT_PROVIDER_API_KEY: { secretName: 'OTHER_KEY' },
        }),
      ),
    ).toEqual([
      'COPILOT_PROVIDER_API_KEY in "copilot:" is the secret OTHER_KEY, which no other half of this preset spends: a provider has one key',
    ]);
  });

  test('refuses names that are not Copilot’s, a missing address, an unknown type and a Codex provider', () => {
    expect(messages(copilot({ COPILOT_PROVIDER_BASE_URL: { value: 'https://x' }, FOO: { value: '1' } }))).toEqual([
      'the "copilot:" half sets GitHub Copilot variables only (COPILOT_…); FOO belongs in another half',
    ]);
    expect(messages(copilot({ COPILOT_PROVIDER_TYPE: { value: 'openai' } }))).toEqual([
      'the "copilot:" half must set COPILOT_PROVIDER_BASE_URL',
    ]);
    expect(
      messages(
        copilot({ COPILOT_PROVIDER_BASE_URL: { value: 'https://x' }, COPILOT_PROVIDER_TYPE: { value: 'gemini' } }),
      ),
    ).toEqual([
      'COPILOT_PROVIDER_TYPE in "copilot:" is not a provider type; GitHub Copilot takes openai, azure or anthropic',
    ]);
    expect(
      messages({
        ...base,
        copilot: {
          env: { COPILOT_PROVIDER_BASE_URL: { value: 'https://x' } },
          codexProvider: { id: 'x', name: 'X', baseUrl: 'https://x' },
        },
      }),
    ).not.toEqual([]);
  });

  test('a copilot half beside a halved preset parses too, and it needs no CLI half of its own', () => {
    const halved = {
      label: 'X',
      summary: 'x',
      docs: 'https://x.example/docs',
      verified: '2026-12-17',
      claude: { env: { ANTHROPIC_AUTH_TOKEN: { secretName: 'X_KEY' } } },
      copilot: {
        env: { COPILOT_PROVIDER_BASE_URL: { value: 'https://x' }, COPILOT_PROVIDER_API_KEY: { secretName: 'X_KEY' } },
      },
      test: { kind: 'none', reason: 'none' },
      quota: { source: 'none', note: 'none' },
    };
    expect(messages(halved)).toEqual([]);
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

  test('a z.ai login says it is for Claude Code and GitHub Copilot, not "a Codex login"', () => {
    const edit = deriveLoginChange(
      new Map(),
      { kind: 'login.add', id: 'zai', harness: 'claude-code', store: 'environment', preset: 'zai-glm', env: ZAI_ENV },
      facts,
    );
    expect(edit.summary).toBe('Add a Claude Code + GitHub Copilot + OpenCode login zai from GLM / Z.ai');
    expect((patchOf(edit).copilot as { env: Record<string, string> }).env).toEqual(COPILOT_HALF);
    expect(edit.consequences.join(' ')).toContain('Claude Code or GitHub Copilot');
  });

  test('halves ["copilot"] makes a login for Copilot alone, named for Copilot', () => {
    const edit = deriveLoginChange(
      new Map(),
      {
        kind: 'login.add',
        id: 'zai-copilot',
        harness: 'claude-code',
        halves: ['copilot'],
        store: 'environment',
        preset: 'zai-glm',
        env: ZAI_ENV,
      },
      facts,
    );
    expect(edit.summary).toBe('Add a GitHub Copilot login zai-copilot from GLM / Z.ai');
    expect(patchOf(edit).claude).toBeUndefined();
    expect(patchOf(edit).copilot).toEqual({ env: COPILOT_HALF });
  });

  test('a GitHub token login is named for Copilot although its file is written under Codex’s word', () => {
    const edit = deriveLoginChange(
      new Map(),
      {
        kind: 'login.add',
        id: 'token',
        harness: 'codex',
        store: 'environment',
        preset: 'github-copilot-api-key',
        env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
      },
      facts,
    );
    expect(edit.summary).toBe('Add a GitHub Copilot login token from GitHub Copilot token');
    expect(edit.summary).not.toContain('Codex');
  });

  test('a login made from pasted variables for one tool is named for that tool too', () => {
    const edit = deriveLoginChange(
      new Map(),
      {
        kind: 'login.add',
        id: 'pasted',
        harness: 'codex',
        store: 'environment',
        env: { COPILOT_GITHUB_TOKEN: '${secret:COPILOT_GITHUB_TOKEN}' },
      },
      facts,
    );
    expect(edit.summary).toBe('Add a GitHub Copilot login pasted from its environment');
  });

  test('a Codex login still says Codex, and halves naming Copilot for a preset without that half are refused in a sentence', () => {
    const edit = deriveLoginChange(
      new Map(),
      {
        kind: 'login.add',
        id: 'oa',
        harness: 'codex',
        store: 'environment',
        preset: 'openai-api-key',
        env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' },
      },
      facts,
    );
    expect(edit.summary).toBe('Add a Codex login oa from OpenAI API key');
    expect(
      refusal(() =>
        deriveLoginChange(
          new Map(),
          {
            kind: 'login.add',
            id: 'oa2',
            harness: 'codex',
            halves: ['copilot'],
            store: 'environment',
            preset: 'openai-api-key',
            env: { OPENAI_API_KEY: '${secret:OPENAI_API_KEY}' },
          },
          facts,
        ),
      ),
    ).toBe('OpenAI API key does not drive GitHub Copilot');
  });
});

describe('what a login from a preset still asks of the person for Copilot', () => {
  const custom = (copilotEnv: Record<string, unknown>) =>
    presetFromFile(
      'x',
      ProviderPresetFileSchema.parse({
        label: 'X',
        summary: 'x',
        docs: 'https://x.example/docs',
        verified: '2026-12-17',
        harness: 'claude',
        env: { ANTHROPIC_AUTH_TOKEN: { secretName: 'X_KEY' }, ANTHROPIC_BASE_URL: { value: 'https://x.example' } },
        copilot: { env: { COPILOT_PROVIDER_BASE_URL: { value: 'https://x.example/v1' }, ...copilotEnv } },
        test: { kind: 'none', reason: 'none' },
        quota: { source: 'none', note: 'none' },
      }),
      'file',
    );
  const given = { ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_BASE_URL: 'https://x.example' };

  test('a key written as a raw value is refused by name, and one the CLI half never gave is asked for by that half’s name', () => {
    const preset = custom({ COPILOT_PROVIDER_API_KEY: { secretName: 'X_KEY' } });
    expect(presetLoginRefusal(preset, { env: { ...given, COPILOT_PROVIDER_API_KEY: 'sk-raw-value' } })).toBe(
      'COPILOT_PROVIDER_API_KEY is a secret: store it in the secret store and write ${secret:NAME} here, never the value',
    );
    expect(presetLoginRefusal(preset, { env: { ANTHROPIC_BASE_URL: 'https://x.example' }, copilot: 'only' })).toBe(
      'ANTHROPIC_AUTH_TOKEN is needed for X — fill it in',
    );
  });

  test('a required plain variable the preset leaves empty is asked for; an optional one is left out, and so is an optional key', () => {
    const asks = custom({ COPILOT_MODEL: { value: '' } });
    expect(presetLoginRefusal(asks, { env: given })).toBe('COPILOT_MODEL is needed for X — fill it in');
    const optional = custom({
      COPILOT_MODEL: { value: '', required: false },
      COPILOT_PROVIDER_API_KEY: { secretName: 'X_KEY', required: false },
    });
    const noKey = { env: { ANTHROPIC_BASE_URL: 'https://x.example', ANTHROPIC_AUTH_TOKEN: KEY } };
    expect(presetLoginRefusal(optional, noKey)).toBeUndefined();
    expect(credentialFromPreset(optional, noKey).copilot?.env).toEqual({
      COPILOT_PROVIDER_BASE_URL: 'https://x.example/v1',
      COPILOT_PROVIDER_API_KEY: KEY,
    });
    // Copilot alone, with no key given anywhere for an optional key: it is left out rather than invented.
    expect(
      credentialFromPreset(optional, { env: { ANTHROPIC_BASE_URL: 'https://x.example' }, copilot: 'only' }).copilot
        ?.env,
    ).toEqual({ COPILOT_PROVIDER_BASE_URL: 'https://x.example/v1' });
  });
});

/**
 * ONE RULE FOR A COPILOT HALF (contract/copilot-provider.ts): the allowlist, the key as exactly one reference, plain selectors
 * and an HTTPS-or-loopback address are judged the same way for a login file a person writes and for a preset.
 */
describe('one rule for a copilot half, in a login file and in a preset', () => {
  const half = (extra: Record<string, string>, drop: readonly string[] = []) => {
    const env: Record<string, string> = { ...COPILOT_HALF, ...extra };
    for (const name of drop) delete env[name];
    return env;
  };
  const fileMessages = (env: Record<string, string>): string[] => {
    const parsed = LoginFileSchema.safeParse(file({ copilot: { env } }));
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
      copilot: { env: { COPILOT_PROVIDER_BASE_URL: { value: 'https://x.example/v1' }, ...env } },
      test: { kind: 'none', reason: 'none' },
      quota: { source: 'none', note: 'none' },
    });
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
  };

  test('a literal or mixed key is refused; only one whole secret reference is a key', () => {
    expect(fileMessages(half({ COPILOT_PROVIDER_API_KEY: 'none' }))).toEqual([
      'COPILOT_PROVIDER_API_KEY in "copilot:" is written as exactly one secret reference, like ${secret:ZAI_API_KEY}, never a value',
    ]);
    expect(fileMessages(half({ COPILOT_PROVIDER_API_KEY: `Bearer ${KEY}` }))).toHaveLength(1);
    expect(fileMessages(half({ COPILOT_PROVIDER_API_KEY: `${KEY}${KEY}` }))).toHaveLength(1);
    expect(fileMessages(half({}))).toEqual([]);
  });

  test('a half takes the four names and no other, not even another COPILOT_ one', () => {
    for (const name of ['COPILOT_PROVIDER_BEARER_TOKEN', 'COPILOT_PROVIDER_HEADERS', 'COPILOT_PROVIDERS_CONFIG'])
      expect(fileMessages(half({ [name]: 'x' }))).toEqual([
        `${name} is not a variable the "copilot:" half takes; it sets COPILOT_PROVIDER_TYPE, COPILOT_PROVIDER_BASE_URL, COPILOT_PROVIDER_API_KEY, COPILOT_MODEL only`,
      ]);
    expect(presetMessages({ COPILOT_PROVIDER_BEARER_TOKEN: { secretName: 'X_KEY' } })).not.toEqual([]);
  });

  test('the model and the type are plain selectors: a Vault reference or free text is refused, a provider/model id is not', () => {
    expect(fileMessages(half({ COPILOT_MODEL: KEY }))).toEqual([
      'COPILOT_MODEL in "copilot:" is a plain value: a secret reference belongs only in COPILOT_PROVIDER_API_KEY',
    ]);
    expect(fileMessages(half({ COPILOT_MODEL: 'two words' }))).toEqual([
      'COPILOT_MODEL in "copilot:" is not a plain model id',
    ]);
    expect(fileMessages(half({ COPILOT_MODEL: 'zai/glm-5.4' }))).toEqual([]);
    expect(fileMessages(half({ COPILOT_PROVIDER_TYPE: KEY }))).toHaveLength(1);
    expect(presetMessages({ COPILOT_MODEL: { secretName: 'X_KEY' } })).not.toEqual([]);
    expect(presetMessages({ COPILOT_MODEL: { value: 'two words' } })).not.toEqual([]);
    expect(presetMessages({ COPILOT_MODEL: { value: 'zai/glm-5.4' } })).toEqual([]);
    expect(presetMessages({ COPILOT_PROVIDER_API_KEY: { value: 'none' } })).not.toEqual([]);
  });

  test('the address is HTTPS, or HTTP to this machine, and carries no password', () => {
    const base = (value: string) => half({ COPILOT_PROVIDER_BASE_URL: value });
    expect(fileMessages(base('http://llm.example.test/v1'))).toEqual([
      'COPILOT_PROVIDER_BASE_URL in "copilot:" is plain HTTP to another machine: use https://',
    ]);
    for (const ok of [
      'https://llm.example.test/v1',
      'http://localhost:11434/v1',
      'http://127.0.0.1:8080',
      'http://[::1]:8080',
    ])
      expect(fileMessages(base(ok))).toEqual([]);
    expect(fileMessages(base('ftp://x.example'))).toHaveLength(1);
    expect(fileMessages(base('not a url'))).toHaveLength(1);
    expect(fileMessages(base('https://user:pw@x.example'))).not.toEqual([]);
    expect(presetMessages({ COPILOT_PROVIDER_BASE_URL: { value: 'http://llm.example.test/v1' } })).not.toEqual([]);
    expect(presetMessages({ COPILOT_PROVIDER_BASE_URL: { value: 'http://localhost:11434/v1' } })).toEqual([]);
  });

  test('a person’s value for a preset’s copilot variable is judged by the same rule', () => {
    const preset = zai();
    const env = { ...ZAI_ENV, COPILOT_PROVIDER_BASE_URL: 'http://llm.example.test/v1' };
    expect(presetLoginRefusal(preset, { env })).toBe(
      'COPILOT_PROVIDER_BASE_URL in "copilot:" is plain HTTP to another machine: use https://',
    );
    expect(presetLoginRefusal(preset, { env: { ...ZAI_ENV, COPILOT_MODEL: KEY } })).toBe(
      'COPILOT_MODEL in "copilot:" is a plain value: a secret reference belongs only in COPILOT_PROVIDER_API_KEY',
    );
    expect(presetLoginRefusal(preset, { env: ZAI_ENV })).toBeUndefined();
  });
});

describe('the shared rule on its own', () => {
  test('a variable the half does not take has no value rule, and a name with no value yet is judged by its name alone', () => {
    expect(copilotValueIssue('COPILOT_OTHER', 'x')).toBe(
      'COPILOT_OTHER in "copilot:" is not a variable the half takes',
    );
    expect(copilotVariableIssue('COPILOT_MODEL', undefined)).toBeUndefined();
    expect(copilotVariableIssue('COPILOT_PROVIDER_API_KEY', undefined)).toBeUndefined();
    expect(copilotVariableIssue('COPILOT_OTHER', undefined)).toContain('is not a variable the "copilot:" half takes');
  });
});

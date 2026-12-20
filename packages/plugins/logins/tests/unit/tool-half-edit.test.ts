import { describe, expect, test } from 'bun:test';
import { secretReference } from '@ferretry/core-vault/contract';
import { LoginFileSchema, opencodeKeyMissing, opencodeNativeEnv, type LoginFile } from '../../contract/index.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import { deriveLoginChange, LoginChangeRefusal, type LoginChangeFacts } from '../../daemon/lib/changes/derive.ts';
import { loginKinds } from '../../daemon/lib/kinds.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset, presetLoginRefusal } from '../../daemon/lib/presets/login.ts';
import { ProviderPresetFileSchema, presetFromFile } from '../../daemon/lib/presets/schema.ts';
import { credentialEnvironmentView } from '../../daemon/lib/provider-probe/environment-view.ts';
import { credentialIssues, credentialOf } from '../../daemon/lib/shared/credential.ts';
import { credentialEnvironments, credentialVariables } from '../../daemon/lib/shared/halves.ts';
import { presetDefaultEnv } from '../support/preset-env.ts';

/**
 * THE TOOL HALVES (`copilot:`, `opencode:`) ARE HALVES OF THEIR OWN: viewed, edited, enumerated for secrets and launched as
 * the halves they are (PR 3553 review, items 3 and 4). A name two halves share is two variables, never one.
 */

const ZAI_KEY = secretReference('ZAI_API_KEY');
const OTHER_KEY = secretReference('OTHER_KEY');
const presets = builtInPresets();
const zai = () => presets.find(entry => entry.id === 'zai-glm') as (typeof presets)[number];
const facts: LoginChangeFacts = { machineName: 'this machine', presets, usedBy: () => [] };

const patchOf = (edit: ReturnType<typeof deriveLoginChange>): Record<string, unknown> =>
  (edit.writes[0] as { patch: Record<string, unknown> }).patch;
const refusal = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof LoginChangeRefusal) return error.message;
    throw error;
  }
  throw new Error('expected a refusal');
};
/** The file a patch makes of a login: undefined removes a key, as the writer does. */
const applied = (file: LoginFile, patch: Record<string, unknown>): LoginFile => {
  const next: Record<string, unknown> = { ...file };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return LoginFileSchema.parse(next);
};
const added = (halves?: string[]): LoginFile => {
  const edit = deriveLoginChange(
    new Map(),
    {
      kind: 'login.add',
      id: 'zai',
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      env: presetDefaultEnv(zai()),
      ...(halves === undefined ? {} : { halves }),
    } as never,
    facts,
  );
  return LoginFileSchema.parse({ ...patchOf(edit) });
};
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

describe('add -> view -> change -> launch, for a tool half beside a CLI half', () => {
  for (const tool of ['opencode', 'copilot'] as const) {
    test(`${tool}: the view tags its variables, an edit of that half alone moves only that half, the launch reads the new key`, async () => {
      const file = added(['claude-code', tool]);
      const held = new Set(['ZAI_API_KEY', 'OTHER_KEY']);
      const before = credentialEnvironmentView(credentialOf(file), presets, held);
      expect(before.variables.filter(variable => variable.tool === tool).length).toBeGreaterThan(0);
      expect(before.variables.filter(variable => variable.tool === undefined).map(variable => variable.name)).toContain(
        'ANTHROPIC_AUTH_TOKEN',
      );
      const keyName = tool === 'opencode' ? 'ZHIPU_API_KEY' : 'COPILOT_PROVIDER_API_KEY';
      const own = Object.fromEntries(
        Object.entries(file[tool]?.env ?? {}).map(([name, value]) => [name, name === keyName ? OTHER_KEY : value]),
      );
      const edit = deriveLoginChange(
        new Map([['zai', file]]),
        {
          kind: 'login.env',
          id: 'zai',
          env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: { keep: true } },
          tools: { [tool]: own },
        } as never,
        facts,
      );
      const next = applied(file, patchOf(edit));
      expect(next[tool]?.env[keyName]).toBe(OTHER_KEY);
      // The CLI half still holds the key it held, and the other tool half is exactly as it was.
      expect(next.claude?.env.ANTHROPIC_AUTH_TOKEN).toBe(ZAI_KEY);
      const after = credentialEnvironmentView(credentialOf(next), presets, held);
      expect(after.variables.find(variable => variable.tool === tool && variable.name === keyName)).toMatchObject({
        kind: 'secret',
        secrets: ['OTHER_KEY'],
      });
      const launched = await loginKinds(depsOf(new Map([['zai', next]]))).endpoint.env('zai', tool);
      expect(launched[keyName]).toBe(OTHER_KEY);
      expect(Object.values(launched)).not.toContain(ZAI_KEY);
    });
  }

  test('an edit that names no tool half leaves every tool half exactly as it was', () => {
    const file = added();
    const edit = deriveLoginChange(
      new Map([['zai', file]]),
      {
        kind: 'login.env',
        id: 'zai',
        env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: { keep: true } },
      } as never,
      facts,
    );
    expect(Object.keys(patchOf(edit))).not.toContain('copilot');
    expect(Object.keys(patchOf(edit))).not.toContain('opencode');
    const next = applied(file, patchOf(edit));
    expect(next.copilot).toEqual(file.copilot);
    expect(next.opencode).toEqual(file.opencode);
  });

  test('a half the login does not keep is refused in a sentence, a raw key is refused naming the variable only, and a bad half is refused', () => {
    const file = added(['claude-code', 'opencode']);
    const change = (tools: Record<string, unknown>) => () =>
      deriveLoginChange(
        new Map([['zai', file]]),
        {
          kind: 'login.env',
          id: 'zai',
          env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: { keep: true } },
          tools,
        } as never,
        facts,
      );
    expect(refusal(change({ copilot: { COPILOT_PROVIDER_API_KEY: OTHER_KEY } }))).toContain('has no copilot half');
    const raw = 'sk-live-0123456789abcdef0123456789abcdef';
    const sentence = refusal(change({ opencode: { ZHIPU_API_KEY: raw } }));
    expect(sentence).toContain('ZHIPU_API_KEY');
    expect(sentence).not.toContain(raw);
    expect(refusal(change({ opencode: { ZHIPU_API_KEY: { keep: true }, OPENCODE_CONFIG: '/tmp/x' } }))).toContain(
      'OPENCODE_CONFIG',
    );
    expect(refusal(change({ opencode: { NEW_API_KEY: { keep: true } } }))).toContain('no value for NEW_API_KEY');
  });

  test('a Copilot-only login is edited through its tool half and has no CLI variables to keep', () => {
    const file = added(['copilot']);
    expect(credentialVariables(credentialOf(file))).toEqual({});
    const view = credentialEnvironmentView(credentialOf(file), presets, new Set(['ZAI_API_KEY']));
    expect(view.variables.every(variable => variable.tool === 'copilot')).toBe(true);
    const own = { ...file.copilot?.env, COPILOT_PROVIDER_API_KEY: OTHER_KEY };
    const next = applied(
      file,
      patchOf(
        deriveLoginChange(
          new Map([['zai', file]]),
          { kind: 'login.env', id: 'zai', env: {}, tools: { copilot: own } } as never,
          facts,
        ),
      ),
    );
    expect(next.copilot?.env.COPILOT_PROVIDER_API_KEY).toBe(OTHER_KEY);
    expect(credentialIssues(credentialOf(next))).toEqual([]);
  });
});

describe('secrets are enumerated per half, never by name', () => {
  const split = LoginFileSchema.parse({
    harness: 'claude-code',
    store: 'environment',
    claude: { env: { SAME_KEY: ZAI_KEY } },
    codex: { env: { SAME_KEY: OTHER_KEY } },
    opencode: { env: { ZHIPU_API_KEY: secretReference('THIRD') } },
  });

  test('one name set to two secrets in two halves counts both, and a tool half counts too', () => {
    const named = credentialEnvironments(credentialOf(split)).flatMap(env => Object.values(env));
    expect([...named].sort()).toEqual([OTHER_KEY, ZAI_KEY, secretReference('THIRD')].sort());
    const view = credentialEnvironmentView(credentialOf(split), presets, new Set(['ZAI_API_KEY']));
    expect([...view.missingSecrets].sort()).toEqual(['OTHER_KEY', 'THIRD']);
  });

  test('removing the login leaves in the store exactly the secrets nothing else names, from every half', () => {
    const other = LoginFileSchema.parse({
      harness: 'claude-code',
      store: 'environment',
      claude: { env: { ANTHROPIC_AUTH_TOKEN: OTHER_KEY } },
    });
    const edit = deriveLoginChange(
      new Map([
        ['a', split],
        ['b', other],
      ]),
      { kind: 'login.remove', id: 'a' } as never,
      facts,
    );
    expect(edit.orphanedSecrets).toEqual(['THIRD', 'ZAI_API_KEY']);
  });

  test('a probe still pairs a key only with an address of the CLI halves: a tool half never lends its key', () => {
    const file = LoginFileSchema.parse({
      harness: 'claude-code',
      store: 'environment',
      claude: { env: { OPENAI_BASE_URL: 'https://example.invalid/v1' } },
      opencode: { env: { OPENAI_API_KEY: ZAI_KEY } },
    });
    expect(credentialVariables(credentialOf(file))).toEqual({ OPENAI_BASE_URL: 'https://example.invalid/v1' });
  });
});

describe('the preset builder takes the key from the half the person selected', () => {
  const preset = presetFromFile(
    'two-names',
    ProviderPresetFileSchema.parse({
      label: 'Two names',
      summary: 'one key, a different variable in each CLI',
      group: 'popular',
      docs: 'https://example.invalid/docs',
      verified: '2026-12-01',
      claude: { env: { AAA_BASE_URL: { value: 'https://example.invalid/a' }, AAA_API_KEY: { secretName: 'ONE_KEY' } } },
      codex: {
        env: { BBB_BASE_URL: { value: 'https://example.invalid/b' }, BBB_API_KEY: { secretName: 'ONE_KEY' } },
        codexProvider: {
          id: 'bbb',
          name: 'Bbb',
          baseUrl: 'https://example.invalid/b',
          keyVariable: 'BBB_API_KEY',
          model: 'm',
        },
      },
      opencode: { env: { ZHIPU_API_KEY: { secretName: 'ONE_KEY' } } },
      test: { kind: 'none', reason: 'not here' },
      quota: { source: 'transcript-pricing', note: 'n' },
    }),
    'file',
  );

  test('selecting codex + opencode and filling codex’s variable is complete, whichever half is listed first', () => {
    const input = {
      env: { BBB_BASE_URL: 'https://example.invalid/b', BBB_API_KEY: OTHER_KEY },
      harness: 'codex',
      halves: ['codex'],
      opencode: 'with',
    } as never;
    expect(presetLoginRefusal(preset, input)).toBeUndefined();
    expect(credentialFromPreset(preset, input).opencode?.env).toEqual({ ZHIPU_API_KEY: OTHER_KEY });
  });

  test('selecting claude + opencode uses claude’s variable, and the one missing is named from the SELECTED half', () => {
    const input = {
      env: { AAA_BASE_URL: 'https://example.invalid/a', AAA_API_KEY: ZAI_KEY },
      harness: 'claude',
      halves: ['claude'],
      opencode: 'with',
    } as never;
    expect(presetLoginRefusal(preset, input)).toBeUndefined();
    expect(credentialFromPreset(preset, input).opencode?.env).toEqual({ ZHIPU_API_KEY: ZAI_KEY });
    const none = {
      env: { BBB_BASE_URL: 'https://example.invalid/b' },
      harness: 'codex',
      halves: ['codex'],
      opencode: 'with',
    } as never;
    expect(presetLoginRefusal(preset, none)).toContain('BBB_API_KEY');
  });
});

describe('a login made before the opencode half existed', () => {
  const legacy = (extra: Record<string, unknown> = {}) =>
    LoginFileSchema.parse({
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      claude: { env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: ZAI_KEY } },
      ...extra,
    });

  test('its preset’s one key is mapped from a whole reference it already holds, for the launch and the model list alike', async () => {
    const file = legacy();
    expect(opencodeNativeEnv(file)).toEqual({ ZHIPU_API_KEY: ZAI_KEY });
    expect(await loginKinds(depsOf(new Map([['old', file]]))).endpoint.env('old', 'opencode')).toMatchObject({
      ZHIPU_API_KEY: ZAI_KEY,
    });
  });

  test('an existing NATIVE provider reference wins over a sibling’s, so a usable legacy shared-key login is never refused', async () => {
    // The native variable is already a whole reference the login holds: it is spent as is, in any half that carries it.
    for (const where of [
      { claude: { env: { ZHIPU_API_KEY: OTHER_KEY } } },
      { claude: undefined, env: { ZHIPU_API_KEY: OTHER_KEY } },
      { claude: undefined, codex: { env: { ZHIPU_API_KEY: OTHER_KEY } } },
    ]) {
      const file = legacy(where);
      expect(opencodeNativeEnv(file)).toEqual({ ZHIPU_API_KEY: OTHER_KEY });
      expect(opencodeKeyMissing(file)).toBe(false);
      expect(await loginKinds(depsOf(new Map([['old', file]]))).endpoint.env('old', 'opencode')).toMatchObject({
        ZHIPU_API_KEY: OTHER_KEY,
      });
    }
    // Both held: the explicit native reference first, then the sibling mapping.
    const both = legacy({
      claude: { env: { ANTHROPIC_AUTH_TOKEN: ZAI_KEY, ZHIPU_API_KEY: OTHER_KEY } },
    });
    expect(opencodeNativeEnv(both)).toEqual({ ZHIPU_API_KEY: OTHER_KEY });
    // A native variable that is not a whole reference is passed over for the sibling that is.
    expect(
      opencodeNativeEnv({
        preset: 'zai-glm',
        claude: { env: { ZHIPU_API_KEY: 'Bearer x', ANTHROPIC_AUTH_TOKEN: ZAI_KEY } },
      }),
    ).toEqual({ ZHIPU_API_KEY: ZAI_KEY });
  });

  test('nothing is mapped from a raw value, a partial reference, another preset or a login with its own half', () => {
    expect(
      opencodeNativeEnv(legacy({ claude: { env: { ANTHROPIC_AUTH_TOKEN: `Bearer ${ZAI_KEY}` } } })),
    ).toBeUndefined();
    // (A raw key never reaches a parsed file; the helper still refuses one handed to it as a plain object.)
    expect(
      opencodeNativeEnv({
        preset: 'zai-glm',
        claude: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-live-0123456789abcdef0123456789abcdef' } },
      }),
    ).toBeUndefined();
    expect(opencodeNativeEnv(legacy({ preset: 'deepseek' }))).toBeUndefined();
    expect(opencodeNativeEnv(legacy({ preset: undefined }))).toBeUndefined();
    expect(opencodeNativeEnv(legacy({ opencode: { env: { ZHIPU_API_KEY: OTHER_KEY } } }))).toEqual({
      ZHIPU_API_KEY: OTHER_KEY,
    });
    expect(opencodeNativeEnv(legacy({ claude: undefined, env: { ZAI_API_KEY: ZAI_KEY } }))).toEqual({
      ZHIPU_API_KEY: ZAI_KEY,
    });
    expect(opencodeNativeEnv(legacy({ claude: undefined, codex: { env: { ZAI_API_KEY: ZAI_KEY } } }))).toEqual({
      ZHIPU_API_KEY: ZAI_KEY,
    });
  });
});

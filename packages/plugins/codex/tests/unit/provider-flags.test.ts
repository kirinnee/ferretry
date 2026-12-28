/**
 * What a Codex login's own provider adds to ONE launch, given what the profile's settings already say: the settings win,
 * the launch's own model wins, the fingerprint of a login without a provider is the one it always was. Made-up values only.
 */
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { canonicalJson } from '@ferretry/std';
import { codexLoginProvider } from '@ferretry/plugin-logins/contract';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { codexLaunchSettingsRecord } from '../../daemon/lib/launch-settings.ts';
import {
  keyKeepOutFlags,
  providerFlags,
  recordedProviderFlags,
  settingsName,
} from '../../daemon/lib/provider-flags.ts';

const found = codexLoginProvider({
  kind: 'templates',
  id: 'login-a',
  harness: 'codex',
  env: { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}' },
  codexProvider: {
    id: 'golden',
    name: 'Golden',
    baseUrl: 'https://llm.example.test/v1',
    keyVariable: 'PROVIDER_API_KEY',
    model: 'golden-model',
  },
} as never);
if (found?.kind !== 'provider') throw new Error('the test provider must build');
const none = { document: {}, flags: [] as string[] };

describe('which keys the settings name', () => {
  test('in the document, in any spelling of -c / --config, and a model also by -m / --model', () => {
    expect(settingsName({ model: 'x' }, [], 'model')).toBe(true);
    expect(settingsName({}, ['-c', 'model_provider="p"'], 'model_provider')).toBe(true);
    expect(settingsName({}, ['-cmodel="m"'], 'model')).toBe(true);
    expect(settingsName({}, ['--config', 'model = "m"'], 'model')).toBe(true);
    expect(settingsName({}, ['--config=model="m"'], 'model')).toBe(true);
    expect(settingsName({}, ['--model', 'm'], 'model')).toBe(true);
    expect(settingsName({}, ['-m', 'm'], 'model')).toBe(true);
    expect(settingsName({}, ['--model=m'], 'model')).toBe(true);
    // As the launch keeps them: a value attached to a short flag, a quoted key, a spaced assignment.
    expect(settingsName({}, ['-mgpt-5'], 'model')).toBe(true);
    expect(settingsName({}, ['-c', '"model"="m"'], 'model')).toBe(true);
    expect(settingsName({}, ['-c', '\'model_provider\' = "p"'], 'model_provider')).toBe(true);
    expect(settingsName({}, ['-cmodel_provider="p"'], 'model_provider')).toBe(true);
    expect(settingsName({}, ['-c', 'model_providers.p.name="n"'], 'model_provider')).toBe(false);
    expect(settingsName({}, ['-c', 'model_providers.p.name="n"', '--search'], 'model_provider')).toBe(false);
    expect(settingsName({ sandbox_mode: 'x' }, ['-c', 'model_reasoning_effort="low"'], 'model')).toBe(false);
  });
});

describe('what the login’s provider adds to a launch', () => {
  test('its flags, and its own model only when neither the launch nor the settings chose one', () => {
    expect(providerFlags(found, none, undefined)).toEqual({
      args: found.args,
      modelArgs: found.modelArgs,
      keepOut: ['-c', 'shell_environment_policy.set.PROVIDER_API_KEY=""'],
    });
    expect(providerFlags(found, none, 'chosen-model')?.modelArgs).toEqual([]);
    expect(providerFlags(found, { document: { model: 'mine' }, flags: [] }, undefined)?.modelArgs).toEqual([]);
    expect(providerFlags(found, { document: {}, flags: ['--model', 'mine'] }, undefined)?.modelArgs).toEqual([]);
  });

  test('no provider flags when the profile’s own settings name a provider: the person’s choice wins (the key is still kept out)', () => {
    const keepOut = ['-c', 'shell_environment_policy.set.PROVIDER_API_KEY=""'];
    expect(providerFlags(found, { document: { model_provider: 'mine' }, flags: [] }, undefined)).toEqual({
      args: [],
      modelArgs: [],
      keepOut,
    });
    expect(providerFlags(found, { document: {}, flags: ['-c', 'model_provider="mine"'] }, undefined)).toEqual({
      args: [],
      modelArgs: [],
      keepOut,
    });
  });
});

describe('the login’s own key stays out of what Codex copies', () => {
  test('one set flag per KEY variable, made up from the template: the provider’s env_key, never another secret the login carries', () => {
    const carries = codexLoginProvider({
      kind: 'templates',
      id: 'login-b',
      harness: 'codex',
      env: { PROVIDER_API_KEY: '${secret:GOLDEN_KEY}', GITHUB_TOKEN: '${secret:GH}', TOKEN_LIMIT: '5' },
      codexProvider: {
        id: 'golden',
        name: 'Golden',
        baseUrl: 'https://llm.example.test/v1',
        keyVariable: 'PROVIDER_API_KEY',
      },
    } as never);
    if (carries?.kind !== 'provider') throw new Error('must build');
    expect(carries.keyVariables).toEqual(['PROVIDER_API_KEY']);
    expect(providerFlags(carries, none, undefined).keepOut).toEqual([
      '-c',
      'shell_environment_policy.set.PROVIDER_API_KEY=""',
    ]);
  });

  test('a login with no provider but its own API key: the variable Codex reads its key from, when the template gives it as a secret', () => {
    const apiKey = codexLoginProvider({
      kind: 'templates',
      id: 'k',
      harness: 'codex',
      env: { OPENAI_API_KEY: '${secret:OAI}', GITHUB_TOKEN: '${secret:GH}' },
    } as never);
    expect(apiKey).toEqual({ kind: 'secrets', keyVariables: ['OPENAI_API_KEY'] });
    if (apiKey?.kind !== 'secrets') throw new Error('must be secrets');
    expect(providerFlags(apiKey, none, 'any-model')).toEqual({
      args: [],
      modelArgs: [],
      keepOut: ['-c', 'shell_environment_policy.set.OPENAI_API_KEY=""'],
    });
    const codexKey = codexLoginProvider({
      kind: 'templates',
      id: 'k',
      harness: 'codex',
      env: { CODEX_API_KEY: '${secret:C}' },
    } as never);
    expect(codexKey).toEqual({ kind: 'secrets', keyVariables: ['CODEX_API_KEY'] });
  });

  test('everyone else is untouched: a plain value under the key’s name, other secrets only, a sign-in, a login of another tool, withheld', () => {
    expect(
      codexLoginProvider({
        kind: 'templates',
        id: 'a',
        harness: 'codex',
        env: { OPENAI_API_KEY: 'plain-value' },
      } as never),
    ).toBeUndefined();
    expect(
      codexLoginProvider({
        kind: 'templates',
        id: 'b',
        harness: 'codex',
        env: { GITHUB_TOKEN: '${secret:GH}' },
      } as never),
    ).toBeUndefined();
    expect(
      codexLoginProvider({
        kind: 'templates',
        id: 'c',
        harness: 'claude-code',
        env: { OPENAI_API_KEY: '${secret:X}' },
      } as never),
    ).toBeUndefined();
    expect(
      codexLoginProvider({ kind: 'withheld', id: 'd', harness: 'codex', variables: ['OPENAI_API_KEY'] } as never),
    ).toBeUndefined();
    expect(codexLoginProvider(undefined)).toBeUndefined();
  });

  test('the flag is a dotted set key that joins the table, with an empty value; an unusual name is quoted; no name, no flag', () => {
    expect(keyKeepOutFlags(['A_KEY', 'B-KEY'])).toEqual([
      '-c',
      'shell_environment_policy.set.A_KEY=""',
      '-c',
      'shell_environment_policy.set.B-KEY=""',
    ]);
    expect(keyKeepOutFlags(['odd.name'])).toEqual(['-c', 'shell_environment_policy.set."odd.name"=""']);
    expect(keyKeepOutFlags([])).toEqual([]);
    expect(recordedProviderFlags(undefined)).toBeUndefined();
    expect(recordedProviderFlags({ args: ['a'], keepOut: ['b'] })).toEqual(['a', 'b']);
  });
});

describe('where the flags stand in the argv', () => {
  test('in front of the settings’ flags, the model and the launch’s own flags; a login without one changes no byte', () => {
    const rest = { executable: 'codex', settingsFlags: ['--search'], model: 'chosen-model', harnessFlags: ['--last'] };
    const plain = buildCodexLaunchArgv(rest);
    const keyed = buildCodexLaunchArgv({ ...rest, providerFlags: found.args });
    expect(keyed).toEqual(['codex', ...found.args, ...plain.slice(1)]);
    expect(keyed.indexOf('--search')).toBeGreaterThan(keyed.indexOf('model_provider="golden"'));
    expect(buildCodexLaunchArgv({ ...rest })).toEqual(plain);
    expect(JSON.stringify(keyed)).not.toContain('GOLDEN_KEY');
  });
});

describe('the launch record', () => {
  const sha = (value: unknown): string => {
    const spelled = canonicalJson(value);
    if (!spelled.ok) throw new Error('no canonical spelling');
    return createHash('sha256').update(spelled.text, 'utf8').digest('hex');
  };
  const items = new Map([['guard', { settings: { sandbox_mode: 'read-only' } }]]) as never;

  test('with no provider the settings fingerprint is the one it always was, to the byte (no running ferret is told to restart)', () => {
    const record = codexLaunchSettingsRecord('auto' as never, items, []);
    expect(record.sections.settings).toBe(sha({ sandbox_mode: 'read-only' }));
    const flagged = new Map([['guard', { settings: { sandbox_mode: 'read-only' }, flags: ['--search'] }]]) as never;
    expect(codexLaunchSettingsRecord('auto' as never, flagged, []).sections.settings).toBe(
      sha({ document: { sandbox_mode: 'read-only' }, flags: ['--search'] }),
    );
  });

  test('a provider, and a changed one, read as another settings fingerprint', () => {
    const before = codexLaunchSettingsRecord('auto' as never, items, []);
    const keyed = codexLaunchSettingsRecord('auto' as never, items, [], undefined, undefined, undefined, found.args);
    const moved = codexLaunchSettingsRecord('auto' as never, items, [], undefined, undefined, undefined, [
      ...found.args.slice(0, -1),
      'model_provider="other"',
    ]);
    expect(keyed.sections.settings).not.toBe(before.sections.settings);
    expect(moved.sections.settings).not.toBe(keyed.sections.settings);
    expect(keyed.sections['permission-mode']).toBe(before.sections['permission-mode']);
  });
});

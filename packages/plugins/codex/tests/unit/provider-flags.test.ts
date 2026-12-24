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
import { providerFlags, settingsName } from '../../daemon/lib/provider-flags.ts';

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
    expect(providerFlags(found, none, undefined)).toEqual({ args: found.args, modelArgs: found.modelArgs });
    expect(providerFlags(found, none, 'chosen-model')?.modelArgs).toEqual([]);
    expect(providerFlags(found, { document: { model: 'mine' }, flags: [] }, undefined)?.modelArgs).toEqual([]);
    expect(providerFlags(found, { document: {}, flags: ['--model', 'mine'] }, undefined)?.modelArgs).toEqual([]);
  });

  test('nothing at all when the profile’s own settings name a provider: the person’s choice wins', () => {
    expect(providerFlags(found, { document: { model_provider: 'mine' }, flags: [] }, undefined)).toBeUndefined();
    expect(providerFlags(found, { document: {}, flags: ['-c', 'model_provider="mine"'] }, undefined)).toBeUndefined();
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

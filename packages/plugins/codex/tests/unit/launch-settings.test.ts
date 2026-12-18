import { expect, test } from 'bun:test';
import { compareCodexLaunchSettings, codexLaunchSettingsRecord } from '../../daemon/lib/launch-settings.ts';
import { launchSettingsCases } from '../support/launch-settings.cases.ts';

// The same cases the integration tier runs: here they are the proof of `lib/launch-settings.ts`.
launchSettingsCases();

test('the record names the channel the launch ran on, and the channel is not a section a relaunch compares', () => {
  const none = codexLaunchSettingsRecord('auto', new Map(), []);
  const typed = codexLaunchSettingsRecord('auto', new Map(), [], 'work', 'own', 'typed');
  const protocol = codexLaunchSettingsRecord('auto', new Map(), [], 'work', 'own', 'protocol');

  expect('channel' in none).toBe(false);
  expect(typed.channel).toBe('typed');
  expect(protocol.channel).toBe('protocol');
  expect(compareCodexLaunchSettings(typed, protocol)).toEqual({ kind: 'current' });
  expect(compareCodexLaunchSettings(none, protocol)).toEqual({ kind: 'current' });
});

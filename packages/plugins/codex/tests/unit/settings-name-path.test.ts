import { describe, expect, test } from 'bun:test';
import type { SettingsItem } from '../../contract/index.ts';
import { settingsNamePath } from '../../daemon/lib/settings.ts';

const items = (...list: SettingsItem[]): ReadonlyMap<string, SettingsItem> =>
  new Map(list.map((item, index) => [`item-${index}`, item] as const));

describe('settings that name the PATH Codex commands get', () => {
  test('no settings, other settings and other environment values name none', () => {
    expect(settingsNamePath(items())).toBe(false);
    expect(settingsNamePath(items({ settings: { model: 'm' } }))).toBe(false);
    expect(settingsNamePath(items({ settings: { shell_environment_policy: { set: { FOO: 'bar' } } } }))).toBe(false);
    expect(settingsNamePath(items({ settings: { shell_environment_policy: { inherit: 'all' } } }))).toBe(false);
  });

  test('a document that sets PATH in the set table names it, in whichever item holds it', () => {
    expect(settingsNamePath(items({ settings: { shell_environment_policy: { set: { PATH: '/x' } } } }))).toBe(true);
    expect(
      settingsNamePath(
        items({ settings: { model: 'm' } }, { settings: { shell_environment_policy: { set: { PATH: '/x' } } } }),
      ),
    ).toBe(true);
  });

  test('a set that is not a table cannot be merged into, so it counts as naming it', () => {
    expect(settingsNamePath(items({ settings: { shell_environment_policy: { set: 'PATH=/x' } } }))).toBe(true);
  });

  test('a kept flag that sets the table, the set table or the PATH key names it, in either spelling', () => {
    for (const flag of [
      '-cshell_environment_policy.set.PATH="/x"',
      "-cshell_environment_policy.set.PATH='/x'",
      '--config=shell_environment_policy.set.PATH="/x"',
      '-cshell_environment_policy.set={PATH="/x"}',
      '-c"shell_environment_policy".set={}',
      '-cshell_environment_policy={set={PATH="/x"}}',
    ])
      expect(settingsNamePath(items({ settings: {}, flags: [flag] }))).toBe(true);
  });

  test('a two-word flag (-c, then the assignment) names it just the same', () => {
    expect(settingsNamePath(items({ settings: {}, flags: ['-c', 'shell_environment_policy.set.PATH="/x"'] }))).toBe(
      true,
    );
  });

  test('a flag for another key, or one that is no override, names none', () => {
    expect(settingsNamePath(items({ settings: {}, flags: ['-cmodel="m"'] }))).toBe(false);
    expect(settingsNamePath(items({ settings: {}, flags: ['-cshell_environment_policy.set.FOO="x"'] }))).toBe(false);
    expect(settingsNamePath(items({ settings: {}, flags: ['--search'] }))).toBe(false);
  });
});

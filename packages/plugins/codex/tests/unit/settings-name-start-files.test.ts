import { describe, expect, test } from 'bun:test';
import type { SettingsItem } from '../../contract/index.ts';
import { settingsNameStartFiles } from '../../daemon/lib/settings.ts';

const items = (...list: SettingsItem[]): ReadonlyMap<string, SettingsItem> =>
  new Map(list.map((item, index) => [`item-${index}`, item] as const));

describe('settings that name what Ferretry’s start files are handed over by', () => {
  test('no settings, other settings and other environment values name none', () => {
    expect(settingsNameStartFiles(items())).toBe(false);
    expect(settingsNameStartFiles(items({ settings: { model: 'm' } }))).toBe(false);
    expect(settingsNameStartFiles(items({ settings: { shell_environment_policy: { set: { FOO: 'bar' } } } }))).toBe(
      false,
    );
    expect(settingsNameStartFiles(items({ settings: { shell_environment_policy: { inherit: 'all' } } }))).toBe(false);
  });

  test('a person’s own PATH is NOT such a name: theirs stays and our folders stand in front of it', () => {
    expect(settingsNameStartFiles(items({ settings: { shell_environment_policy: { set: { PATH: '/x' } } } }))).toBe(
      false,
    );
    expect(settingsNameStartFiles(items({ settings: {}, flags: ['-cshell_environment_policy.set.PATH="/x"'] }))).toBe(
      false,
    );
  });

  test('a document that sets ZDOTDIR or BASH_ENV in the set table names it, in whichever item holds it', () => {
    for (const name of ['ZDOTDIR', 'BASH_ENV']) {
      expect(settingsNameStartFiles(items({ settings: { shell_environment_policy: { set: { [name]: '/x' } } } }))).toBe(
        true,
      );
      expect(
        settingsNameStartFiles(
          items({ settings: { model: 'm' } }, { settings: { shell_environment_policy: { set: { [name]: '/x' } } } }),
        ),
      ).toBe(true);
    }
  });

  test('a non-empty include_only names them (Codex applies it after set); an exclude, any of it, does not (it runs before set)', () => {
    expect(
      settingsNameStartFiles(items({ settings: { shell_environment_policy: { include_only: ['PATH', 'HOME'] } } })),
    ).toBe(true);
    expect(
      settingsNameStartFiles(items({ settings: {}, flags: ['-cshell_environment_policy.include_only=["PATH"]'] })),
    ).toBe(true);
    expect(settingsNameStartFiles(items({ settings: { shell_environment_policy: { exclude: ['AWS_*'] } } }))).toBe(
      false,
    );
    expect(
      settingsNameStartFiles(items({ settings: {}, flags: ['-cshell_environment_policy.exclude=["AWS_*"]'] })),
    ).toBe(false);
    // An empty list filters nothing.
    expect(
      settingsNameStartFiles(items({ settings: { shell_environment_policy: { include_only: [], exclude: [] } } })),
    ).toBe(false);
  });

  test('the newer spelling, a non-empty include inside filters, works like include_only; an exclude inside filters does not', () => {
    expect(
      settingsNameStartFiles(items({ settings: { shell_environment_policy: { filters: { include: ['PATH'] } } } })),
    ).toBe(true);
    expect(
      settingsNameStartFiles(items({ settings: {}, flags: ['-cshell_environment_policy.filters.include=["PATH"]'] })),
    ).toBe(true);
    expect(
      settingsNameStartFiles(items({ settings: {}, flags: ['-cshell_environment_policy.filters={include=["PATH"]}'] })),
    ).toBe(true);
    expect(
      settingsNameStartFiles(items({ settings: { shell_environment_policy: { filters: { exclude: ['AWS_*'] } } } })),
    ).toBe(false);
    expect(
      settingsNameStartFiles(items({ settings: { shell_environment_policy: { filters: { include: [] } } } })),
    ).toBe(false);
  });

  test('a set that is not a table cannot be merged into, so it counts as naming them', () => {
    expect(settingsNameStartFiles(items({ settings: { shell_environment_policy: { set: 'ZDOTDIR=/x' } } }))).toBe(true);
  });

  test('a kept flag that sets the policy, the set table or one of the two keys names it, in either spelling', () => {
    for (const flag of [
      '-cshell_environment_policy.set.ZDOTDIR="/x"',
      "-cshell_environment_policy.set.BASH_ENV='/x'",
      '--config=shell_environment_policy.set.ZDOTDIR="/x"',
      '-cshell_environment_policy.set={BASH_ENV="/x"}',
      '-c"shell_environment_policy".set={}',
      '-cshell_environment_policy={set={ZDOTDIR="/x"}}',
    ])
      expect(settingsNameStartFiles(items({ settings: {}, flags: [flag] }))).toBe(true);
  });

  test('a two-word flag (-c, then the assignment) names it just the same', () => {
    expect(
      settingsNameStartFiles(items({ settings: {}, flags: ['-c', 'shell_environment_policy.set.BASH_ENV="/x"'] })),
    ).toBe(true);
  });

  test('a flag for another key, or one that is no override, names none', () => {
    expect(settingsNameStartFiles(items({ settings: {}, flags: ['-cmodel="m"'] }))).toBe(false);
    expect(settingsNameStartFiles(items({ settings: {}, flags: ['-cshell_environment_policy.set.FOO="x"'] }))).toBe(
      false,
    );
    expect(settingsNameStartFiles(items({ settings: {}, flags: ['--search'] }))).toBe(false);
  });
});

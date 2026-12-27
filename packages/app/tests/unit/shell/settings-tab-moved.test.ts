import { describe, expect, test } from 'bun:test';
import { MOVED_SETTINGS_TABS, resolveSettingsTab } from '../../../src/shell/settings-tab.ts';

/** The tabs a machine lists: the kernel's own Plugins tab, and another plugin's tab of the same name. */
const tabs: readonly { readonly plugin: string; readonly id: string }[] = [
  { plugin: 'kernel', id: 'name' },
  { plugin: 'kernel', id: 'plugins' },
  { plugin: 'accounts', id: 'plugins' },
];

describe('a settings tab that moved opens the tab that took its place', () => {
  test('the old Machine › Plugins address opens the kernel\u2019s one Plugins tab', () => {
    expect(resolveSettingsTab(tabs, 'plugin-host', 'plugins')).toEqual({
      kind: 'tab',
      tab: { plugin: 'kernel', id: 'plugins' },
    });
  });

  test('it holds with Plugin Host off: the shell answers, nothing asks the plugin that is gone', () => {
    // The listed tabs never name plugin-host here, which is exactly the machine with it off.
    expect(tabs.some(tab => tab.plugin === 'plugin-host')).toBe(false);
    expect(resolveSettingsTab(tabs, 'plugin-host', 'plugins').kind).toBe('tab');
  });

  test('the table is the one place, and holds exactly these two ways to the one page', () => {
    expect(MOVED_SETTINGS_TABS).toEqual({
      'plugin-host/plugins': { plugin: 'kernel', id: 'plugins' },
      'plugin-host': { plugin: 'kernel', id: 'plugins' },
    });
  });

  test('the bare plugin name, which was "its first tab", opens it too', () => {
    expect(resolveSettingsTab(tabs, 'plugin-host', undefined)).toEqual({
      kind: 'tab',
      tab: { plugin: 'kernel', id: 'plugins' },
    });
  });

  test('a name nothing answers to is still said as missing', () => {
    expect(resolveSettingsTab(tabs, 'plugin-host', 'other')).toEqual({ kind: 'missing', name: 'plugin-host/other' });
    expect(resolveSettingsTab(tabs, 'nothing', undefined)).toEqual({ kind: 'missing', name: 'nothing' });
  });

  test('the kernel\u2019s own address and another plugin\u2019s tab of the same id are unchanged', () => {
    expect(resolveSettingsTab(tabs, 'kernel', 'plugins')).toEqual({
      kind: 'tab',
      tab: { plugin: 'kernel', id: 'plugins' },
    });
    expect(resolveSettingsTab(tabs, 'accounts', 'plugins')).toEqual({
      kind: 'tab',
      tab: { plugin: 'accounts', id: 'plugins' },
    });
  });
});

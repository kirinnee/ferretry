import { expect, test } from 'bun:test';
import type { SettingsItem } from '../../contract/index.ts';
import { selectedSettings, settingsMcpNames } from '../../daemon/lib/settings.ts';

test('effective settings reserve merged server names, including disabled names, in the selected profile only', () => {
  const items = new Map<string, SettingsItem>([
    ['base', { settings: { mcp_servers: { a: { command: 'a' }, parked: { command: 'p', enabled: false } } } }],
    ['later', { settings: { mcp_servers: { b: { command: 'b' }, a: { args: ['arg'] } } } }],
    ['unused', { settings: { mcp_servers: { unused: { command: 'u' } } } }],
  ]);
  expect([...settingsMcpNames(selectedSettings(items, new Set(['base', 'later'])))]).toEqual(['a', 'parked', 'b']);
});

test('a replacing non-table leaves no document names', () => {
  for (const mcp_servers of [null, [], false])
    expect([...settingsMcpNames(new Map([['one', { settings: { mcp_servers } }]]))]).toEqual([]);
  expect([...settingsMcpNames(new Map())]).toEqual([]);
});

test('kept settings flags reserve names too, with attached, separate, quoted and long config spellings', () => {
  const items = new Map<string, SettingsItem>([
    [
      'one',
      {
        settings: {},
        flags: [
          '-cmcp_servers.a.command="a"',
          '-c',
          'mcp_servers.b.enabled=false',
          '--config=mcp_servers.c.url="http://example.test/mcp"',
          '--config',
          '"mcp_servers" . "d".command="d"',
          '--search',
          '-c',
          'model="fake"',
          '-c',
          'mcp_servers.ferretry.command="owned"',
        ],
      },
    ],
  ]);
  expect([...settingsMcpNames(items)]).toEqual(['a', 'b', 'c', 'd']);
});

test('an unparseable server override refuses reservation rather than guessing an available name', () => {
  expect(() =>
    settingsMcpNames(new Map([['one', { settings: {}, flags: ['-cmcp_servers.[bad.command="x"'] }]])),
  ).toThrow();
});

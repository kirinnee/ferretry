import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS, type SettingsItem } from '../../contract/index.ts';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  launchSettingsSnapshot,
  bindLaunchSettings,
  mcpPartsForSettings,
  settingsForLaunch,
  settingsOmittedNames,
  selectedSettings,
  settingsMcpNames,
} from '../../daemon/lib/settings.ts';
import { configDocument } from '../../daemon/harness/parts/home.ts';
import { pinnedMcpServers } from '../../daemon/harness/parts/lifecycle.ts';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';

const BINDING = { format: 1, home: '/homes/f1', baseline: [] };

test('a fresh harness recovers omitted names from the launch record and keeps missing evidence unknown', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS]);
  const harness = {};
  const owner = {
    settingsNow: async () => new Map<string, SettingsItem>(),
    kernel: { state, log: { warn: () => {} } },
  };
  bindLaunchSettings(harness, owner);
  expect(await settingsOmittedNames(harness, 'f1')).toBeUndefined();
  expect(await settingsOmittedNames({}, 'f1')).toBeUndefined();
  expect(await settingsOmittedNames(harness, '../f1')).toBeUndefined();
  const launchId = '11111111-1111-4111-8111-111111111111';
  const bind = (id?: string) =>
    folder.plant(CODEX_ROLLOUTS, JSON.stringify({ ...BINDING, ...(id === undefined ? {} : { launchId: id }) }), 'f1');
  const record = {
    format: 2,
    launchId,
    sections: { 'permission-mode': 'a'.repeat(64), 'fixed-layer': 'b'.repeat(64), settings: 'c'.repeat(64) },
  };
  bind(launchId);
  folder.plant(CODEX_LAUNCH_SETTINGS, JSON.stringify(record), 'f1');
  expect(await settingsOmittedNames(harness, 'f1')).toBeUndefined();
  for (const names of [[], ['grafana-wrapped']]) {
    folder.plant(CODEX_LAUNCH_SETTINGS, JSON.stringify({ ...record, omittedMcpNames: names }), 'f1');
    expect(await settingsOmittedNames(harness, 'f1')).toEqual(new Set(names));
  }
  // Another launch's record, or one neither side can name, never speaks for the running one.
  bind('22222222-2222-4222-8222-222222222222');
  expect(await settingsOmittedNames(harness, 'f1')).toBeUndefined();
  bind();
  expect(await settingsOmittedNames(harness, 'f1')).toBeUndefined();
  const { launchId: _unnamed, ...older } = record;
  folder.plant(CODEX_LAUNCH_SETTINGS, JSON.stringify({ ...older, omittedMcpNames: [] }), 'f1');
  expect(await settingsOmittedNames(harness, 'f1')).toBeUndefined();
  folder.plant(CODEX_LAUNCH_SETTINGS, 'not JSON', 'f1');
  expect(await settingsOmittedNames(harness, 'f1')).toBeUndefined();
  const broken = {};
  bindLaunchSettings(broken, {
    ...owner,
    kernel: {
      ...owner.kernel,
      state: {
        ...state,
        read: async () => {
          throw new Error('disk unavailable');
        },
      },
    },
  });
  expect(await settingsOmittedNames(broken, 'f1')).toBeUndefined();
  // A launch in this daemon has authoritative evidence, even before its record can be written.
  await settingsForLaunch(owner, { ferret: 'f1', parts: [] } as unknown as LaunchSpec);
  expect(await settingsOmittedNames(harness, 'f1')).toEqual(new Set());
});

test('a record the release before wrote (tests/fixtures/upgrade/launchSettings.v1.json) opens whole and still speaks for its launch', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS]);
  const old = readFileSync(new URL('../fixtures/upgrade/launchSettings.v1.json', import.meta.url), 'utf8');
  const { format: _one, ...body } = JSON.parse(old) as { format: number; launchId: string };
  folder.plant(CODEX_LAUNCH_SETTINGS, old, 'f1');
  folder.plant(CODEX_ROLLOUTS, JSON.stringify({ ...BINDING, launchId: body.launchId }), 'f1');
  const harness = {};
  bindLaunchSettings(harness, {
    settingsNow: async () => new Map<string, SettingsItem>(),
    kernel: { state, log: { warn: () => {} } },
  });
  expect(await settingsOmittedNames(harness, 'f1')).toEqual(new Set(['garden']));
  expect(await state.read(CODEX_LAUNCH_SETTINGS, 'f1')).toEqual({ ok: true, value: { format: 2, ...body } as never });
});

test('settings snapshots isolate concurrent launches, survive copied specs and log an omission only once even when logging throws', async () => {
  const items = new Map<string, SettingsItem>([
    ['work', { settings: { mcp_servers: { alias: { command: 'kept' } } } }],
  ]);
  const reports: string[][] = [];
  let warnings = 0;
  const snapshot = launchSettingsSnapshot(
    async () => items,
    (_ferret, names) => {
      reports.push([...names]);
    },
    () => {
      warnings++;
      throw new Error('no logger');
    },
  );
  const first = {
    ferret: 'same',
    parts: [
      { kind: 'mcp', name: 'alias', config: { url: 'http://localhost/w/fake' }, yieldsTo: 'settings' },
      { kind: 'instruction', id: 'i', text: 'hello' },
    ],
  } as unknown as LaunchSpec;
  const old = await snapshot(first);
  (items.get('work')?.settings.mcp_servers as Record<string, unknown>).alias = { command: 'changed' };
  expect(await snapshot({ ...first })).toBe(old);
  expect(settingsMcpNames(old)).toEqual(new Set(['alias']));
  expect(old.get('work')?.settings).toEqual({ mcp_servers: { alias: { command: 'kept' } } });
  const next = { ...first, parts: [...first.parts] };
  expect((await snapshot(next)).get('work')?.settings).toEqual({ mcp_servers: { alias: { command: 'changed' } } });
  expect(reports).toEqual([['alias'], ['alias']]);
  expect(warnings).toBe(2);
  const unmarked: readonly LaunchPart[] = [{ kind: 'mcp', name: 'alias', config: {} }];
  expect(mcpPartsForSettings(unmarked, new Map([['bad', { settings: {}, flags: ['-cmcp_servers.[bad=true'] }]]))).toBe(
    unmarked,
  );
});

test('a repository wrapper yields to settings added after name reservation in home and argv', () => {
  const parts = [
    {
      kind: 'mcp',
      name: 'grafana-wrapped',
      config: { url: 'http://localhost/w/fake' },
      pin: true,
      yieldsTo: 'settings',
    },
    { kind: 'mcp', name: 'grafana', config: { url: 'http://localhost.invalid/', enabled: false }, pin: true },
  ] as unknown as readonly LaunchPart[];
  const items: ReadonlyMap<string, SettingsItem> = new Map([
    ['work', { settings: { mcp_servers: { 'grafana-wrapped': { command: '/usr/bin/true' } } } }],
  ]);
  const home = Bun.TOML.parse(configDocument({ parts } as LaunchSpec, items)) as Record<string, unknown>;
  expect(home.mcp_servers).toEqual({
    'grafana-wrapped': { command: '/usr/bin/true' },
    grafana: { url: 'http://localhost.invalid/', enabled: false },
  });
  expect(pinnedMcpServers(parts, items)).toEqual({ grafana: { url: 'http://localhost.invalid/', enabled: false } });
});

test("yielding checks settings flags and disabled tables; an unmarked part keeps today's precedence", () => {
  const items: ReadonlyMap<string, SettingsItem> = new Map([
    [
      'work',
      {
        settings: { mcp_servers: { disabled: { command: 'kept', enabled: false } } },
        flags: ['-cmcp_servers.flag.command="kept"'],
      },
    ],
  ]);
  const parts = ['disabled', 'flag'].map(name => ({
    kind: 'mcp',
    name,
    config: { url: 'http://localhost/w/fake' },
    pin: true,
    yieldsTo: 'settings',
  })) as unknown as readonly LaunchPart[];
  expect(pinnedMcpServers(parts, items)).toEqual({});
  const unmarked: readonly LaunchPart[] = [
    { kind: 'mcp', name: 'disabled', config: { command: 'override' }, pin: true },
  ];
  expect(
    (Bun.TOML.parse(configDocument({ parts: unmarked } as LaunchSpec, items)) as Record<string, unknown>).mcp_servers,
  ).toEqual({
    disabled: { command: 'override' },
  });
  expect(pinnedMcpServers(unmarked, items)).toEqual({ disabled: { command: 'override' } });
});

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

import { expect, test } from 'bun:test';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../contract/catalog-state.ts';
import { MCP_SCREEN_CHANGED, type McpScreenUse } from '../../contract/screens.ts';
import { screenHash } from '../../daemon/features/screens/exchange.ts';
import { ScreenLaunchBindings } from '../../daemon/features/screens/launch.ts';
import { screensFeature } from '../../daemon/features/screens/index.ts';

test('the gate uses the persisted launch identity, never a new definition’s approval, and hashes the exact page', async () => {
  const old = 'a'.repeat(64);
  const next = 'b'.repeat(64);
  const html = '<h1>Chart</h1>';
  let file: McpCatalogStateFile = { ...EMPTY_MCP_CATALOG_STATE, screens: {}, screenBindings: {} };
  const state = {
    read: async () => file,
    update: async <T>(
      change: (before: McpCatalogStateFile) => { file?: McpCatalogStateFile; result: T },
    ): Promise<T> => {
      const result = change(file);
      if (result.file !== undefined) file = result.file;
      return result.result;
    },
  };
  const recorder = new ScreenLaunchBindings({ state, warn: () => undefined });
  const serverId = '1'.repeat(64);
  await recorder.record('f1', { chart: { serverId, definition: old } });
  const use: McpScreenUse = {
    ferretId: 'f1',
    server: 'chart',
    resourceUri: 'ui://chart',
    sha256: screenHash(html),
    html,
  };
  const make = () =>
    screensFeature({
      kernel: { clock: { nowMs: () => 1000 }, events: { publish: () => undefined } } as never,
      check: {
        screenServer: async () => ({ id: 'chart', name: 'chart', source: 'Machine', serverId, digest: next }),
        readScreens: async () => ({
          server: { id: 'chart', name: 'chart', source: 'Machine', serverId, digest: next },
          screens: [],
        }),
      },
      catalog: state,
      store: state,
      bindings: new ScreenLaunchBindings({ state, warn: () => undefined }),
    }).service;
  file.screens[serverId] = {
    definition: next,
    on: true,
    pins: { 'ui://chart': use.sha256 },
    at: '2026-12-20T00:00:00Z',
  };
  expect((await make().allowed(use)).allowed).toBe(false);
  file.screens[serverId] = {
    definition: old,
    on: true,
    pins: { 'ui://chart': use.sha256 },
    at: '2026-12-20T00:00:00Z',
  };
  expect(await make().allowed(use)).toEqual({ allowed: true });
  expect(await make().allowed({ ...use, html: `${html} ` })).toEqual({ allowed: false, reason: MCP_SCREEN_CHANGED });
  expect(await make().allowed({ ...use, resourceUri: 'ui://another' })).toEqual({
    allowed: false,
    reason: MCP_SCREEN_CHANGED,
  });
  expect((await make().allowed({ ...use, server: 'unknown' })).allowed).toBe(false);
  file.screens[serverId].on = false;
  expect((await make().allowed(use)).allowed).toBe(false);
  file.screens[serverId].on = true;
  await make().switch('chart', false);
  expect(file.screens[serverId].on).toBe(false);
  expect(file.screens[serverId].on).toBe(false);
});

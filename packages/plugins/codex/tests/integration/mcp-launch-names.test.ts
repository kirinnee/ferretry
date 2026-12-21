import { expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { McpLaunchNames, type McpLaunchNamesSource } from '@ferretry/plugin-mcp/contract';
import daemon from '../../daemon/index.ts';

test('the registered Codex contribution reserves only effective runtime settings and follows live changes', async () => {
  let sources = (): readonly McpLaunchNamesSource[] => [];
  const readerManifest = definePlugin({
    id: 'mcp',
    title: 'MCP name reader',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { offers: [{ hook: McpLaunchNames }] },
  });
  const reader = implementDaemon(readerManifest, {
    build(ctx) {
      sources = () => ctx.hooks.contributions(McpLaunchNames).map(({ item }) => item);
      return {};
    },
  });
  const host = await testHost({
    plugins: [daemon, reader],
    config: {
      'codex/settings': {
        work: { settings: { mcp_servers: { 'grafana-wrapped': { command: '/usr/bin/true' } } } },
        other: { settings: { mcp_servers: { 'other-only': { command: '/usr/bin/true' } } } },
      },
    },
    uses: { runtimes: { layers: async (runtime: string) => ({ settings: [runtime] }) } },
  });
  const [source] = sources();
  if (source === undefined) throw new Error('Codex did not contribute its launch names');
  expect([...(await source.reservedNames('codex', 'work'))]).toEqual(['grafana-wrapped']);
  expect([...(await source.reservedNames('codex', 'other'))]).toEqual(['other-only']);
  expect([...(await source.reservedNames('codex', undefined))]).toEqual([]);
  expect([...(await source.reservedNames('claude-code', 'work'))]).toEqual([]);
  host.setConfig('codex/settings', { work: { settings: { mcp_servers: { changed: { command: '/usr/bin/true' } } } } });
  expect([...(await source.reservedNames('codex', 'work'))]).toEqual(['changed']);
});

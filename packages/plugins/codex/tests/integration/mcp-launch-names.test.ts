import { expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { McpLaunchNames, type McpLaunchNamesSource } from '@ferretry/plugin-mcp/contract';
import daemon from '../../daemon/index.ts';
import { Harnesses, type Harness, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';

test('the registered Codex contribution reserves only effective runtime settings and follows live changes', async () => {
  let sources = (): readonly McpLaunchNamesSource[] => [];
  let codex = (): Harness | undefined => undefined;
  const readerManifest = definePlugin({
    id: 'mcp',
    title: 'MCP name reader',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { offers: [{ hook: McpLaunchNames }, { hook: Harnesses }] },
  });
  const reader = implementDaemon(readerManifest, {
    build(ctx) {
      sources = () => ctx.hooks.contributions(McpLaunchNames).map(({ item }) => item);
      codex = () => {
        const provider = ctx.hooks.provider(Harnesses, 'codex');
        return provider === 'unavailable' ? undefined : provider;
      };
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
  const harness = codex();
  if (harness === undefined) throw new Error('Codex did not register its harness');
  const ferret = ferretId('f1');
  const launch = {
    ferret,
    harness: 'codex',
    runtime: 'work',
    home: await harness.homeFor(ferret),
    folder: '/work/repo',
    instructions: [],
    parts: [
      {
        kind: 'mcp',
        name: 'grafana-wrapped',
        config: { url: 'http://localhost/w/fake' },
        pin: true,
        yieldsTo: 'settings',
      },
    ],
  } as unknown as LaunchSpec;
  await harness.prepareHome(launch);
  await harness.prepareHome(launch);
  expect([...((await source.omittedNames?.('codex', ferret)) ?? [])]).toEqual(['grafana-wrapped']);
  expect([...((await source.omittedNames?.('claude-code', ferret)) ?? [])]).toEqual([]);
  expect([...((await source.omittedNames?.('codex', 'other')) ?? [])]).toEqual([]);
  expect(host.logs.filter(log => log.message.includes('settings own their names'))).toHaveLength(1);
  host.setConfig('codex/settings', { work: { settings: { mcp_servers: { changed: { command: '/usr/bin/true' } } } } });
  expect([...(await source.reservedNames('codex', 'work'))]).toEqual(['changed']);
  await harness.prepareHome({ ...launch, parts: [...launch.parts] });
  expect([...((await source.omittedNames?.('codex', ferret)) ?? [])]).toEqual([]);
});

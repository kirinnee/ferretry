import { expect, test } from 'bun:test';
import { testHost } from '@ferretry/kernel/testing';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeFerrets, FakeRunner, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '../../../../core/asks/contract/testing/v2.ts';
import { FakeSealedDocuments, FakeVault } from '../../../../core/vault/contract/testing/index.ts';
import {
  EMPTY_MCP_CATALOG_STATE,
  MCP_CATALOG_STATE,
  sha256Hex,
  type McpInventory,
} from '@ferretry/plugin-mcp/contract';
import mcp from '@ferretry/plugin-mcp/daemon';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS } from '../../contract/index.ts';
import codex from '../../daemon/index.ts';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { realClock } from '../support/ports.ts';
import { selectSettings } from '../support/selected.ts';

test('reattaching the same Codex pane after a daemon restart preserves the omitted repository row', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-mcp-restart-'));
  const ferret = ferretId('f1');
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferret, harness: 'codex', folder: '/work/repo', runtime: 'work' as never });
  const runner = new FakeRunner();
  let host = await testHost({
    plugins: [codex, mcp],
    fakes: { ferrets, asks: new StubAsksV2(), vault: new FakeVault(), sealed: new FakeSealedDocuments() },
    uses: { runtimes: { ...fakeRuntimes(), layers: async () => ({ settings: ['work'] }) } },
    config: {
      'codex/settings': { work: { settings: { mcp_servers: { 'grafana-wrapped': { command: '/usr/bin/true' } } } } },
    },
  });
  try {
    // Real Codex launch parts over real fenced roots: the flat test host refuses absolute rollout paths.
    const layout = { home: join(directory, 'home'), plugin: 'codex', worktrees: join(directory, 'worktrees') };
    const disk = nodeFs(() => crypto.randomUUID());
    await mkdir(join(layout.home, 'state'), { recursive: true, mode: 0o700 });
    expect(await ensureInternalRootBases(disk, layout, ['agent-homes'])).toEqual([]);
    const items = new Map([
      ['work', { settings: { mcp_servers: { 'grafana-wrapped': { command: '/usr/bin/true' } } } }],
    ]);
    const harness = codexHarness({
      kernel: {
        roots: rootsPortFor(disk, layout, ['agent-homes'], () => undefined),
        state: host.state('codex').port([CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS]),
        clock: realClock(),
        log: { warn: () => {} } as never,
        redaction: { read: async fn => await fn({ text: (text: string) => text } as never) },
        config: { collection: () => items } as never,
      },
      selected: selectSettings('work'),
      locate: async () => ({
        outcome: 'located',
        path: '/fixture/codex',
        rule: 'inherited environment',
        declaredBy: 'PATH',
      }),
      probe: { version: async () => ({ state: 'ok', version: '0.170.0' }), startup: async () => ({ ok: true }) },
      update: {
        view: async () => {
          throw new Error('not used');
        },
        start: async () => {
          throw new Error('not used');
        },
        settled: async () => {},
      },
    });
    const url = 'https://grafana.example.test/mcp';
    host.putRoot('work', '.mcp.json', JSON.stringify({ mcpServers: { grafana: { type: 'http', url } } }));
    // Canonical fixture declaration and logical identity, as stored by the MCP catalog; no private imports.
    const digest = sha256Hex(
      JSON.stringify({ headers: {}, name: 'grafana', raw: { type: 'http', url }, transport: 'http', url }),
    );
    const identity = {
      serverId: sha256Hex(JSON.stringify({ name: 'grafana', origin: 'repo:local:/work/repo' })),
      definition: digest,
    };
    host.state('mcp').plant(
      MCP_CATALOG_STATE,
      JSON.stringify({
        ...EMPTY_MCP_CATALOG_STATE,
        grants: {
          ['a'.repeat(16)]: {
            scope: 'repo',
            repo: 'local:/work/repo',
            rides: true,
            via: { key: 'local:/work/repo', common: '/work/repo' },
            servers: { grafana: digest },
            at: '2026-12-21T00:00:00Z',
          },
        },
        screenBindings: { f1: { 'grafana-wrapped': identity } },
      }),
    );
    const row = async () => {
      const response = await host.request('GET', '/v1/ferrets/f1/mcp/servers', {
        as: { kind: 'device', holder: 'test', capabilities: ['filesystem.use'] },
      });
      expect(response.status, response.body).toBe(200);
      const found = response.json<McpInventory>().servers.find(server => server.name === 'grafana');
      expect(found).toBeDefined();
      return found;
    };
    expect((await row())?.runtimes).toEqual([{ runtime: 'work', approval: 'approved' }]);
    const spec = {
      ferret,
      name: 'f1',
      role: 'lead',
      harness: 'codex',
      runtime: 'work',
      folder: '/work/repo',
      home: await harness.homeFor(ferret),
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
    await harness.prepareHome(spec);
    const started = await harness.start(spec, runner, {} as never);
    expect(started.ok, JSON.stringify(started)).toBe(true);
    if (!started.ok) throw new Error('Codex launch failed');
    const pane = started.value.running.handle;
    expect(Bun.TOML.parse(await readFile(join(spec.home, 'config.toml'), 'utf8'))).toMatchObject({
      mcp_servers: { 'grafana-wrapped': { command: '/usr/bin/true' } },
    });
    // The settings change and the daemon restarts, while the original process and its home remain untouched.
    host.setConfig('codex/settings', { work: { settings: {} } });
    host = await host.restart();
    const attached = await runner.attach(pane);
    expect(attached.ok).toBe(true);
    expect(runner.starts).toBe(1);
    expect(await row()).toMatchObject({
      enabled: false,
      hidden: 'left out of this launch: settings now own its wrapper name',
    });
    const record = JSON.parse(host.state('codex').raw(CODEX_LAUNCH_SETTINGS, ferret) ?? 'null');
    expect(record.omittedMcpNames).toEqual(['grafana-wrapped']);
    // An older launch without omission evidence must never claim the same pane enabled the repository server.
    delete record.omittedMcpNames;
    host.state('codex').plant(CODEX_LAUNCH_SETTINGS, JSON.stringify(record), ferret);
    host = await host.restart();
    expect((await runner.attach(pane)).ok).toBe(true);
    expect(await row()).toMatchObject({
      enabled: false,
      hidden: 'launch inclusion unknown: omitted server names could not be recovered; relaunch to verify',
    });
    expect(runner.starts).toBe(1);
  } finally {
    await host.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

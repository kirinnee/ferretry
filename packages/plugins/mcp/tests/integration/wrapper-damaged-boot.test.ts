import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault, FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { LaunchParts, FerretChanged } from '@ferretry/core-ferrets/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { bootHost, realAdapters, openHome, type RunningHost, type LogRecord } from '@ferretry/kernel/host';
import mcp from '../../daemon/index.ts';
import { StateGrantStore } from '../../daemon/adapters/wrapper-grants-store.ts';
import { EMPTY_MCP_WRAPPER_GRANTS } from '../../contract/index.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

for (const damage of ['{"format":1,"ports":{"a":99999},"grants":[]}', '{broken']) {
  test(`real kernel boot keeps MCP serving with no restored grants or ports after damage: ${damage}`, async () => {
    const home = await mkdtemp(`${tmpdir()}/mcp-damage-`);
    cleanup.push(async () => await rm(home, { recursive: true, force: true }));
    const logs: LogRecord[] = [];
    const adapters = realAdapters(home, record => logs.push(record), { binary: 'fy' });
    await openHome(adapters.fs, home, '5.0.0', '2026-12-21T20:00:00Z' as never);
    await mkdir(`${home}/state/mcp`, { recursive: true });
    await mkdir(`${home}/config`, { recursive: true });
    await writeFile(`${home}/config/plugins.yaml`, 'work: on\n');
    await writeFile(`${home}/state/mcp/wrapper-grants.json`, damage, { mode: 0o600 });
    const ferrets = new FakeFerrets();
    const providers = definePlugin({
      id: 'ferrets',
      title: 'Fixture ports',
      version: '5.0.0',
      api: 5,
      core: true,
      kinds: [],
      provides: mcp.manifest.needs,
      hooks: { offers: [{ hook: LaunchParts }, { hook: FerretChanged }] },
    });
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [
        implementDaemon(providers, {
          build: () => ({
            provides: { ferrets, vault: new FakeVault(), sealed: new FakeSealedDocuments(), asks: new StubAsksV2() },
          }),
        }),
        mcp,
      ],
      adapters: { ...adapters, logSink: record => logs.push(record) },
    });
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    const host: RunningHost = outcome.host;
    cleanup.push(async () => await host.stop());
    expect(host.plugins.get('mcp')?.status).toBe('serving');
    expect(host.trace).toContain('beforeListen:mcp');
    expect(host.hooks.contributions(LaunchParts).map(part => part.id)).toContain('mcp');
    expect(await new StateGrantStore(host.plugins.get('mcp')!.state!.port).read()).toEqual(EMPTY_MCP_WRAPPER_GRANTS);
    host.jobs.portFor('mcp').kick('mcp-wrapper-sweep');
    await host.jobs.settle();
    expect(host.plugins.get('mcp')?.status).toBe('serving');
    expect(
      logs.filter(
        log =>
          log.message === 'a state file uses its narrower refusal' &&
          log.fields?.file === 'state/mcp/wrapper-grants.json',
      ),
    ).toHaveLength(1);
  });
}

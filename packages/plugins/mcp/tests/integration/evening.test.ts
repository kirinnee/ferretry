import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeUsage } from '@ferretry/plugin-usage/contract/testing';
import { MCP_EVENING_STATE, MCP_OAUTH_STATE } from '../../contract/index.ts';
import mcp from '../../daemon/index.ts';
import { PWA_REDIRECT, world } from '../unit/oauth/support.ts';

test('the daemon job reads OAuth expiry metadata, raises the machine ask, and keeps its date across restart', async () => {
  const at = '2026-12-18T04:59:00Z';
  const w = world({ expiresIn: 5 * 3600 });
  w.clock.at = Date.parse(at);
  const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
  await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
  const vault = new FakeVault();
  for (const [name, value] of w.secrets.entries) await vault.put(name, value);
  const record = w.state.document.connections.linear!;
  const document = { ...w.state.document, connections: { linear: { ...record, renewable: false } } };
  const store = new StubAsksV2Store();
  const asks = store.view('mcp');
  let zone = 'America/Los_Angeles';
  let h = await testHost({
    plugins: [mcp],
    clock: fixedClock(at),
    fakes: { ferrets: new FakeFerrets(), vault, sealed: new FakeSealedDocuments(), asks },
    uses: { usage: { ...fakeUsage(), reminderTimeZone: async () => zone } },
  });
  try {
    h.state('mcp').plant(MCP_OAUTH_STATE, JSON.stringify(document));
    await h.runJob('evening-sign-ins');
    expect((await asks.find({ in: 'machine' })).rows).toHaveLength(0);
    await h.clock.advance(60_000);
    await h.runJob('evening-sign-ins');
    const rows = (await asks.find({ in: 'machine' })).rows;
    expect(rows).toHaveLength(1);
    const ask = await asks.show(rows[0]!.id);
    expect(ask?.title).toBe('Sign in before bed: linear ends 1:59 AM');
    const ledger = JSON.parse(h.state('mcp').raw(MCP_EVENING_STATE)!);
    expect(ledger.nights[0]?.sent).toBe(true);
    expect(JSON.stringify(ask)).not.toContain([...w.secrets.entries.values()][0]!);
    await store.view('host').answer(rows[0]!.id, { effect: 'done' }, { requestId: 'bedtime-done' });
    h = await h.restart();
    zone = 'America/Vancouver';
    await h.runJob('evening-sign-ins');
    expect((await asks.find({ in: 'machine', state: ['open', 'answered'] })).rows).toHaveLength(1);
    expect(h.logs.filter(log => log.level === 'error')).toEqual([]);
  } finally {
    await h.stop();
  }
});

test('no known zone (Usage answers undefined while its zone file is damaged) keeps the evening job quiet until a zone exists', async () => {
  const at = '2026-12-18T05:00:00Z';
  const w = world({ expiresIn: 5 * 3600 });
  w.clock.at = Date.parse(at);
  const flow = await w.service.start('linear', { redirectUri: PWA_REDIRECT });
  await w.service.complete(flow.flowId, { callback: await w.provider.approve(flow.authorizeUrl) });
  const vault = new FakeVault();
  for (const [name, value] of w.secrets.entries) await vault.put(name, value);
  const record = w.state.document.connections.linear!;
  const document = { ...w.state.document, connections: { linear: { ...record, renewable: false } } };
  const asks = new StubAsksV2Store().view('mcp');
  let zone: string | undefined;
  const h = await testHost({
    plugins: [mcp],
    clock: fixedClock(at),
    fakes: { ferrets: new FakeFerrets(), vault, sealed: new FakeSealedDocuments(), asks },
    uses: { usage: { ...fakeUsage(), reminderTimeZone: async () => zone } },
  });
  try {
    h.state('mcp').plant(MCP_OAUTH_STATE, JSON.stringify(document));
    await h.runJob('evening-sign-ins');
    expect((await asks.find({ in: 'machine' })).rows).toHaveLength(0);
    expect(h.state('mcp').raw(MCP_EVENING_STATE)).toBeUndefined();
    zone = 'America/Los_Angeles';
    await h.runJob('evening-sign-ins');
    expect((await asks.find({ in: 'machine' })).rows).toHaveLength(1);
  } finally {
    await h.stop();
  }
});

test('a tool install whose sign-in ends before morning joins the evening ask through Tools, names and instants only; a self-maintaining one on time and one with no time do not', async () => {
  const at = '2026-12-18T04:59:00Z';
  const asks = new StubAsksV2Store().view('mcp');
  const after = (hours: number) => new Date(Date.parse(at) + hours * 3_600_000).toISOString();
  const seen: string[] = [];
  const h = await testHost({
    plugins: [mcp],
    clock: fixedClock(at),
    fakes: { ferrets: new FakeFerrets(), vault: new FakeVault(), sealed: new FakeSealedDocuments(), asks },
    uses: {
      usage: { ...fakeUsage(), reminderTimeZone: async () => 'America/Los_Angeles' },
      tools: {
        credentialTimes: async () => {
          seen.push('read');
          return [
            { id: 'p/aws/work', name: 'aws · work', expiresAt: after(3), renewable: false },
            { id: 'p/argo/ci', name: 'argo · ci', expiresAt: after(3), renewable: true },
            { id: 'p/aws/home', name: 'aws · home', expiresAt: after(30), renewable: false },
            { id: 'p/argo/bad', name: 'argo · bad', renewable: false, unreadable: true },
          ];
        },
      } as never,
    },
  });
  try {
    await h.clock.advance(60_000);
    await h.runJob('evening-sign-ins');
    const rows = (await asks.find({ in: 'machine' })).rows;
    expect(rows).toHaveLength(1);
    const ask = await asks.show(rows[0]!.id);
    // 04:59 UTC is 8:59 PM Pacific: three hours on is 11:59 PM, before 9 AM; thirty hours on is not tonight.
    expect(ask?.title).toBe('Sign in before bed: aws · work ends 11:59 PM (+1)');
    expect(seen.length).toBeGreaterThan(0);
    expect(JSON.parse(ask?.context ?? '{}').rows.map((row: { id: string }) => row.id)).toEqual([
      'p/aws/work',
      'p/argo/bad',
    ]);
    // Every tool row says it is a tool, so the list opens Project tools for it.
    expect(JSON.parse(ask?.context ?? '{}').rows.map((row: { kind?: string }) => row.kind)).toEqual(['tool', 'tool']);
  } finally {
    await h.stop();
  }
});

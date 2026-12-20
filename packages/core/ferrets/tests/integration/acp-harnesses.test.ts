import { expect, test } from 'bun:test';
import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import type { Harness } from '../../contract/index.ts';
import { AcpHarnesses } from '../../contract/hooks/acp-harnesses.hook.ts';
import { Harnesses } from '../../contract/hooks/harnesses.hook.ts';
import { harnessFrom, harnessKeysFrom } from '../../daemon/lib/harnesses.ts';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { randomUUID } from 'node:crypto';
import { FerretHistoryFiles, FerretsPort, Runners, type Runner } from '../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../contract/testing/index.ts';
import ferrets from '../../daemon/index.ts';

const Probe = definePort<{ resolve(key: string): Harness | undefined; keys(): readonly string[] }>(
  'acp-directory-probe',
);
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness owner test',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    hooks: { offers: [{ hook: Harnesses }, { hook: AcpHarnesses }] },
    provides: { probe: Probe },
  }),
  {
    build({ hooks }) {
      return {
        provides: {
          probe: {
            resolve: key => harnessFrom(hooks, key),
            keys: () => harnessKeysFrom(hooks),
          },
        },
      };
    },
  },
);

test('the kernel admits only ACP to the directory and core sees revokes without a reload', async () => {
  let approved = true;
  const harness = { key: 'acp:example', runner: 'acp' } as Harness;
  const acp = implementDaemon(
    definePlugin({
      id: 'acp',
      title: 'ACP directory test',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: AcpHarnesses, key: 'acp' }] },
    }),
    {
      build() {
        return {
          hooks: {
            'harnesses.acp:acp': {
              keys: () => (approved ? [harness.key] : []),
              resolve: key => (approved && key === harness.key ? harness : undefined),
            },
          },
        };
      },
    },
  );
  const host = await testHost({ plugins: [owner, acp] });
  try {
    const probe = host.provided(Probe);
    expect(probe.keys()).toEqual(['acp:example']);
    expect(probe.resolve('acp:example')).toBe(harness);
    expect(probe.resolve('example')).toBeUndefined();
    approved = false;
    expect(probe.keys()).toEqual([]);
    expect(probe.resolve('acp:example')).toBeUndefined();
  } finally {
    await host.stop();
  }
});

test.each(['registry', 'other-plugin'])('%s cannot claim the ACP directory port', async id => {
  const rogue = implementDaemon(
    definePlugin({
      id,
      title: 'Wrong directory provider',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: AcpHarnesses, key: 'acp' }] },
    }),
    {
      build() {
        return { hooks: { 'harnesses.acp:acp': { keys: () => [], resolve: () => undefined } } };
      },
    },
  );
  await expect(testHost({ plugins: [owner, rogue] })).rejects.toThrow('refused hook');
});

test('the real Ferrets daemon starts and records an ACP entry through the static directory', async () => {
  let approved = true;
  const harness = Object.assign(new FakeHarness('acp:example'), { runner: 'acp' as const });
  const rawRunner = new FakeRunner();
  const runner: Runner = new Proxy(rawRunner, {
    get(target, key) {
      if (key === 'key') return 'acp';
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const acp = implementDaemon(
    definePlugin({
      id: 'acp',
      title: 'ACP test adapter',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: {
        takes: [
          { hook: AcpHarnesses, key: 'acp' },
          { hook: Runners, key: 'acp' },
        ],
      },
    }),
    {
      build: () => ({
        hooks: {
          'harnesses.acp:acp': {
            keys: () => (approved ? [harness.key] : []),
            resolve: key => (approved && key === harness.key ? harness : undefined),
          },
          'runners:acp': runner,
        },
      }),
    },
  );
  const host = await testHost({
    everyDirectory: true,
    plugins: [ferrets, acp],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  try {
    expect(host.provided(FerretsPort).harnesses()).toEqual(['acp:example']);
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { name: 'example', folder: '/work/example', harness: 'acp:example' },
    });
    expect(started.status).toBe(201);
    expect(rawRunner.starts).toBe(1);
    const id = started.json<{ id: string }>().id;
    approved = false;
    expect(host.provided(FerretsPort).harnesses()).toEqual([]);
    const record = await host.request('GET', `/v1/ferrets/${id}`);
    expect(record.status).toBe(200);
    expect(record.json<{ harness: string }>().harness).toBe('acp:example');
    await host.request('POST', `/v1/ferrets/${id}/signal`, { body: { kind: 'waiting', condition: 'CI' } });
    const restart = await host.request('POST', '/v1/restarts', {
      body: { scope: 'ids', ids: [id] },
    });
    expect(restart.status).toBe(200);
    expect(restart.json()).toMatchObject({
      restarted: [],
      queued: [{ id, reason: 'blocked' }],
      failed: [],
    });
    const history = (host.state('ferrets').raw(FerretHistoryFiles, id) as string)
      .split('\n')
      .filter(line => line !== '')
      .map(line => JSON.parse(line) as { type: string; data: { reason?: string } });
    expect(history.find(event => event.type === 'session.restart_blocked')?.data.reason).toBe(
      'Agent acp:example is no longer available, so this ferret cannot restart.',
    );
    const refused = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { name: 'revoked', folder: '/work/other', harness: 'acp:example' },
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(rawRunner.starts).toBe(1);
  } finally {
    await host.stop();
  }
});

import { describe, expect, test } from 'bun:test';
import { owner, ownerWithPasskey, ferret, device, testHost } from '@ferretry/kernel/testing';
import { fakeAccess } from '@ferretry/plugin-access/contract/testing';
import { FakeVault, FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { PairedDeviceSchema } from '@ferretry/plugin-access/contract';
import { NO_DEVICE_GRANTS, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { ProxiesPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

const worker = `fy_device_id_${'a'.repeat(22)}`;
const pair = { worker, proxy: 'home' };
const entry = { url: 'http://proxy.test:8080', username: '${secret:PROXY_POOL_U}', password: '${secret:PROXY_POOL_P}' };
async function world() {
  return await testHost({
    plugins: [daemon],
    config: { 'proxies.yaml': { pool: { home: entry }, machine: { via: 'home' } } },
    vault: { PROXY_POOL_U: 'fixture-user', PROXY_POOL_P: 'fixture-password' },
    fakes: {
      vault: new FakeVault(),
      sealed: new FakeSealedDocuments(),
    },
    uses: {
      access: fakeAccess({
        devices: [
          PairedDeviceSchema.parse({
            id: worker,
            name: 'W'.repeat(64),
            platform: 'worker',
            createdAt: '2026-12-20T00:00:00Z',
            lastSeenAt: '2026-12-20T00:00:00Z',
            idleExpiresAt: '2027-01-20T00:00:00Z',
            grants: NO_DEVICE_GRANTS,
          }),
        ],
      }),
    },
  });
}
describe('the production proxy consent routes and port', () => {
  test('host token, agent and ordinary unlocked device cannot create consent; only the exact per-act proof does', async () => {
    // Arrange
    const subject = await world();
    try {
      const api = subject.provided(ProxiesPort);
      // Act + assert
      await expect(api.workerProxy?.(worker)).rejects.toThrow('not approved');
      const refused = await subject.request('POST', '/v1/proxies/workers/approve', { body: pair, as: owner() });
      expect(refused.status).toBe(403);
      const demand = refused.json<{ demand: { act: string; subject: string } }>().demand;
      expect(demand.act).toBe(STEP_UP_ACTS.approveWorkerProxy);
      expect(demand.subject).toContain('W'.repeat(64));
      for (const as of [ferret('agent'), device('phone')])
        expect((await subject.request('POST', '/v1/proxies/workers/approve', { body: pair, as })).status).toBe(403);
      const limited = await subject.request('POST', '/v1/proxies/workers/approve', {
        body: pair,
        as: device('viewer', ['fleet.use']),
      });
      expect(limited.status).toBe(403);
      expect(limited.body).toContain('capability_denied');
      const wrong = await subject.request('POST', '/v1/proxies/workers/approve', {
        body: pair,
        as: ownerWithPasskey((act, bound) => act === STEP_UP_ACTS.approveWorkerProxy && bound === 'other-pair'),
      });
      expect(wrong.status).toBe(403);
      const allowed = await subject.request('POST', '/v1/proxies/workers/approve', {
        body: pair,
        as: ownerWithPasskey((act, bound) => act === STEP_UP_ACTS.approveWorkerProxy && bound === demand.subject),
      });
      expect(allowed.status).toBe(200);
      const choice = await api.workerProxy?.(worker);
      expect(choice?.proxy?.credentials?.password.reveal()).toBe('fixture-password');
      const shown = await subject.request('GET', '/v1/proxies', { as: owner() });
      expect(shown.body).not.toContain('fixture-password');
      expect(shown.json<{ workers: { approved: string[] }[] }>().workers[0]?.approved).toEqual(['home']);
      expect((await subject.request('DELETE', `/v1/proxies/workers/${worker}`, { as: owner() })).status).toBe(200);
      expect(choice?.valid()).toBe(false);
      await expect(api.workerProxy?.(worker)).rejects.toThrow('not approved');
    } finally {
      await subject.stop();
    }
  });
});

test('deleting and recreating a pool entry cannot revive its production consent record', async () => {
  // Arrange
  const subject = await world();
  try {
    const first = await subject.request('POST', '/v1/proxies/workers/approve', { body: pair, as: owner() });
    const demand = first.json<{ demand: { subject: string } }>().demand;
    await subject.request('POST', '/v1/proxies/workers/approve', {
      body: pair,
      as: ownerWithPasskey((_act, bound) => bound === demand.subject),
    });
    expect(await subject.provided(ProxiesPort).workerProxy?.(worker)).toBeDefined();
    // Act: two accepted edits, even if no browser launched between them.
    subject.setConfig('proxies.yaml', { pool: {}, machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] } });
    subject.setConfig('proxies.yaml', {
      pool: { home: entry },
      machine: { via: 'home', onDown: 'stop', scope: ['ferrets'] },
    });
    // Assert
    await expect(subject.provided(ProxiesPort).workerProxy?.(worker)).rejects.toThrow('not approved');
    const replay = await subject.request('POST', '/v1/proxies/workers/approve', {
      body: pair,
      as: ownerWithPasskey((_act, bound) => bound === demand.subject),
    });
    expect(replay.status).toBe(403);
  } finally {
    await subject.stop();
  }
});

test('Vault-backed consent refuses hand-written, edited and corrupt records on restart while the machine route keeps serving', async () => {
  // Arrange: use the real Vault half and its real sealed-document writer, not a fake authenticity check.
  const { default: vaultDaemon } = await import('@ferretry/core-vault/daemon');
  const { FakeGate } = await import('@ferretry/core-gate/contract/testing');
  const { WORKER_PROXY_APPROVALS } = await import('../../contract/index.ts');
  let host = await testHost({
    plugins: [vaultDaemon, daemon],
    config: { 'proxies.yaml': { pool: { home: entry }, machine: { via: 'home' } } },
    vault: { PROXY_POOL_U: 'fixture-user', PROXY_POOL_P: 'fixture-password' },
    fakes: { gate: new FakeGate(), asks: { registerSource: () => {} } },
    uses: {
      access: fakeAccess({
        devices: [
          PairedDeviceSchema.parse({
            id: worker,
            name: 'worker',
            platform: 'worker',
            createdAt: '2026-12-20T00:00:00Z',
            lastSeenAt: '2026-12-20T00:00:00Z',
            idleExpiresAt: '2027-01-20T00:00:00Z',
            grants: NO_DEVICE_GRANTS,
          }),
        ],
      }),
    },
  });
  try {
    const demand = (await host.request('POST', '/v1/proxies/workers/approve', { body: pair, as: owner() })).json<{
      demand: { subject: string };
    }>().demand;
    expect(
      (
        await host.request('POST', '/v1/proxies/workers/approve', {
          body: pair,
          as: ownerWithPasskey((_act, bound) => bound === demand.subject),
        })
      ).status,
    ).toBe(200);
    host = await host.restart();
    expect(
      (await host.request('GET', '/v1/proxies', { as: owner() })).json<{ workers: { approved: string[] }[] }>()
        .workers[0]?.approved,
    ).toEqual(['home']);
    const bytes = host.state('proxies').rawBytes(WORKER_PROXY_APPROVALS.state)!;
    const edited = JSON.parse(new TextDecoder().decode(bytes));
    const ciphertext = edited.entries.approvals.ciphertext as string;
    edited.entries.approvals.ciphertext = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
    const handwritten = [
      {
        ...pair,
        entry,
        approvalId: 'a6682ae9-9975-4262-a0cc-f6ddad047b27',
        approvedAt: '2026-12-20T01:00:00Z',
        workerCreatedAt: '2026-12-20T00:00:00Z',
      },
    ];
    for (const invalid of [JSON.stringify(handwritten), JSON.stringify(edited), '{corrupt']) {
      // Act: plant bytes before the next daemon boot.
      host.state('proxies').plantBytes(WORKER_PROXY_APPROVALS.state, new TextEncoder().encode(invalid));
      host = await host.restart();
      // Assert: approval damage never removes the machine route or grants a direct fallback.
      const status = await host.request('GET', '/v1/proxies', { as: owner() });
      expect(status.status).toBe(200);
      expect(
        status.json<{ machine: { via: string }; workers: { approved: string[] }[]; approvalProblem: string }>(),
      ).toMatchObject({
        machine: { via: 'home' },
        workers: [{ approved: [] }],
        approvalProblem: expect.stringContaining('could not be opened'),
      });
      await expect(host.provided(ProxiesPort).workerProxy?.(worker)).rejects.toThrow('not approved');
    }
  } finally {
    await host.stop();
  }
});

test('a failed approval write while another approved launch awaits its final send check delivers no credential', async () => {
  // Arrange: two workers; the first is approved and has a launch resolved, now waiting for its audit or transport handoff.
  const other = `fy_device_id_${'b'.repeat(22)}`;
  const paired = (id: string) =>
    PairedDeviceSchema.parse({
      id,
      name: 'W'.repeat(64),
      platform: 'worker',
      createdAt: '2026-12-20T00:00:00Z',
      lastSeenAt: '2026-12-20T00:00:00Z',
      idleExpiresAt: '2027-01-20T00:00:00Z',
      grants: NO_DEVICE_GRANTS,
    });
  const sealed = new FakeSealedDocuments();
  let failing = false;
  const subject = await testHost({
    plugins: [daemon],
    config: { 'proxies.yaml': { pool: { home: entry }, machine: { via: 'home' } } },
    vault: { PROXY_POOL_U: 'fixture-user', PROXY_POOL_P: 'fixture-password' },
    fakes: {
      vault: new FakeVault(),
      sealed: {
        open: (...opened: Parameters<FakeSealedDocuments['open']>) => {
          const held = sealed.open(...opened);
          return {
            ...held,
            put: async (...written: Parameters<typeof held.put>) => {
              if (failing) throw new Error('disk full');
              await held.put(...written);
            },
          };
        },
      },
    },
    uses: { access: fakeAccess({ devices: [paired(worker), paired(other)] }) },
  });
  const approve = async (who: string) => {
    const demand = (
      await subject.request('POST', '/v1/proxies/workers/approve', {
        body: { worker: who, proxy: 'home' },
        as: owner(),
      })
    ).json<{ demand: { subject: string } }>().demand;
    return await subject.request('POST', '/v1/proxies/workers/approve', {
      body: { worker: who, proxy: 'home' },
      as: ownerWithPasskey((_act, bound) => bound === demand.subject),
    });
  };
  try {
    expect((await approve(worker)).status).toBe(200);
    const launch = await subject.provided(ProxiesPort).workerProxy?.(worker);
    expect(launch?.valid?.()).toBe(true);
    // Act: another worker's approval write fails, and the daemon clears every approval.
    failing = true;
    expect((await approve(other)).status).toBeGreaterThanOrEqual(400);
    // Assert: the launch that was waiting at its final check is no longer authorised, so nothing is delivered, and a new one is refused.
    expect(launch?.valid?.()).toBe(false);
    await expect(subject.provided(ProxiesPort).workerProxy?.(worker)).rejects.toThrow('not approved');
  } finally {
    await subject.stop();
  }
});

/**
 * An owner EXPORT spends one slot of the SAME shared hourly ledger a reveal spends, and is refused (nothing exported) when
 * that ledger is full or unreadable. The REAL Accounts export route is reached by `POST /v1/accounts/export`, and the REAL
 * Gate (its stages and its durable ledger) answers `ownerValues`; only the passkey proof itself is stood in for, because it
 * is Access's act.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import {
  GatePort,
  OwnerRevealLedgerFile,
  STEP_UP_ACTS,
  type ClaimFreshStepUp,
} from '../../../../gate/contract/index.ts';
import { governedDeviceStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeSealedDocuments, FakeVault } from '../../../../vault/contract/testing/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { device, fixedClock, type TestHost, testHost } from '../../../testing/index.ts';

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const NOW = '2026-11-01T12:00:00.000Z';
const AT = Date.parse(NOW);
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

/** Real Gate (the ledger and the stages) beside real Accounts, which is handed Gate's real `ownerValues`. */
async function world(ledger?: string) {
  const gate = await testHost({ plugins: [real('gate')], clock: fixedClock(NOW) });
  hosts.push(gate);
  if (ledger !== undefined) gate.state('gate').plant(OwnerRevealLedgerFile, ledger);
  const ownerValues = gate.provided(GatePort).ownerValues;
  if (ownerValues === undefined) throw new Error('Gate publishes no owner values');
  let proof = '';
  const claimFreshStepUp = ((act: unknown, bound: unknown) => {
    if (act !== STEP_UP_ACTS.exportAccounts || bound !== proof) return false;
    proof = '';
    return true;
  }) as ClaimFreshStepUp;
  const accounts = await testHost({
    plugins: [real('accounts')],
    gate: new StandInAdmission(request =>
      request.principal?.kind === 'device'
        ? { ...governedDeviceStanding(request.principal.holder), claimFreshStepUp }
        : undefined,
    ),
    clock: fixedClock(NOW),
    fakes: {
      vault: new FakeVault(),
      sealed: new FakeSealedDocuments(),
      asks: new StubAsksV2(),
      gate: { audit: async () => undefined, policy: () => undefined, ownerValues },
    },
  });
  hosts.push(accounts);
  const created = await accounts.request('PUT', '/v1/accounts/WORK', {
    as: device('phone'),
    body: { label: 'Work', username: 'ann', password: 'fixture-pw' },
  });
  expect(created.status).toBeLessThan(300);
  /** Ask once (Gate stages it and names the passkey), prove that exact staged subject, ask again. */
  const exportOnce = async () => {
    const body = { accounts: ['WORK'], seeds: false, recoveryCodes: false };
    const demanded = await accounts.request('POST', '/v1/accounts/export', { as: device('phone'), body });
    expect(demanded.status).toBe(403);
    proof = demanded.json<{ demand: { subject: string } }>().demand.subject;
    return await accounts.request('POST', '/v1/accounts/export', { as: device('phone'), body });
  };
  const ledgerText = () => String(gate.state('gate').files.get(OwnerRevealLedgerFile.path) ?? '');
  const slots = () => (JSON.parse(ledgerText() || '{"reveals":[]}') as { reveals: { device: string }[] }).reveals;
  return { exportOnce, slots, ownerValues, ledgerText };
}

describe('an owner export shares the reveal ledger', () => {
  it('should spend exactly one slot for one export, and return the CSV', async () => {
    const w = await world();
    const done = await w.exportOnce();
    expect(done.status).toBe(200);
    expect(done.body).toContain('fixture-pw');
    expect(w.slots()).toHaveLength(1);
  });

  it('should refuse the export, exporting nothing, when the shared ledger is full', async () => {
    const full = JSON.stringify({
      format: 1,
      reveals: Array.from({ length: 10 }, (_, index) => ({ device: `other-${index}`, at: AT })),
    });
    const w = await world(full);
    const refused = await w.exportOnce();
    expect(refused.status).toBe(429);
    expect(refused.body).not.toContain('fixture-pw');
    expect(w.slots()).toHaveLength(10);
  });

  it('should refuse the export, exporting nothing, when the ledger cannot be read (fail closed)', async () => {
    const w = await world('{broken');
    const refused = await w.exportOnce();
    expect(refused.status).toBe(503);
    expect(refused.body).not.toContain('fixture-pw');
  });

  it('should draw reveals and exports on one cap of ten', async () => {
    const nine = JSON.stringify({
      format: 1,
      reveals: Array.from({ length: 9 }, (_, index) => ({ device: `other-${index}`, at: AT })),
    });
    const w = await world(nine);
    expect((await w.exportOnce()).status).toBe(200);
    expect((await w.exportOnce()).status).toBe(429);
    const target = { kind: 'account' as const, account: 'WORK', field: 'password' as const };
    await expect(w.ownerValues.consume(w.ownerValues.stage('phone', target), 'phone')).rejects.toThrow('Ten reveal');
    expect(w.slots()).toHaveLength(10);
  });
});

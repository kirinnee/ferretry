import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { device, testArrival } from '@ferretry/kernel/testing';
import { governedDeviceStanding } from '@ferretry/core-gate/contract/testing';
import { OwnerRevealLedgerFile, STEP_UP_ACTS, type GateApi, type OwnerValueTarget } from '@ferretry/core-gate/contract';
import { StateOwnerRevealBudget } from '../../../../../core/gate/daemon/adapters/owner-reveal-budget.ts';
import { OwnerValueStages } from '../../../../../core/gate/daemon/lib/owner-values.ts';
import { ownerValueSubject } from '../../../../../core/gate/daemon/lib/owner-value-subject.ts';
import { accountExportRoute } from '../../../daemon/routes/export.ts';
import type { AccountExport } from '../../../daemon/lib/account-export.ts';

/**
 * The REAL export handler, the REAL Gate stages and the REAL shared hourly ledger (memory host fs): an export hands over
 * every account at once, so it spends one slot of the SAME ledger a reveal spends and is refused, nothing exported,
 * when that ledger is full or unreadable. Only the passkey proof itself is stood in for (it is Access's act).
 */
const HOME = '/home/test';
const LEDGER = `${HOME}/state/gate/owner-reveals.json`;
const NOW = 1_000_000;
const stamp = (device: string, at = NOW) => ({ device, at });

async function world(seed?: { readonly broken?: true; readonly reveals?: readonly { device: string; at: number }[] }) {
  const fs = state.createMemoryHostFs();
  if (seed?.broken) await fs.writeAtomic(LEDGER, '{broken', 0o600);
  const port = () => state.createStatePort({ home: HOME, pluginId: 'gate', files: [OwnerRevealLedgerFile], fs });
  if (seed?.reveals) await port().update(OwnerRevealLedgerFile, () => ({ format: 1 as const, reveals: seed.reveals! }));
  const budget = new StateOwnerRevealBudget(port());
  let sequence = 0,
    proof = '';
  const stages = new OwnerValueStages({
    now: () => NOW,
    newSubject: target => ownerValueSubject(target, (++sequence).toString(16).padStart(24, '0')),
    takeReveal: (deviceId, at) => budget.take(deviceId, at),
    record: async () => {},
  });
  const standing = governedDeviceStanding('phone', { stepUp: false, stepUpOnActions: true });
  const request = {
    method: 'POST' as const,
    path: '/v1/accounts/export',
    query: new Map(),
    headers: new Map(),
    arrival: testArrival(device('phone')),
    principal: standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined,
    text: async () => '{"accounts":["WORK"]}',
  };
  const call: CallContext = {
    ...standing,
    params: new Map(),
    request,
    claimFreshStepUp: ((act: unknown, bound: unknown) => {
      if (act !== STEP_UP_ACTS.exportAccounts || bound !== proof) return false;
      proof = '';
      return true;
    }) as CallContext['claimFreshStepUp'],
  };
  let opened = 0,
    fail = false;
  const holder = {
    export: async () => {
      opened++;
      if (fail) throw new Error('store unavailable');
      return 'name\r\nWork\r\n';
    },
  } as unknown as AccountExport;
  const route = accountExportRoute({ ownerValues: stages } as unknown as GateApi, holder);
  /** Ask once (stages and names the passkey), then prove that exact staged selection and ask again. */
  const exportWithProof = async () => {
    const demanded = await route(call);
    proof = JSON.parse(demanded.body).demand.subject as string;
    return await route(call);
  };
  const slots = async () => {
    const stored = await port().read(OwnerRevealLedgerFile);
    return stored.ok ? (stored.value?.reveals ?? []) : undefined;
  };
  return { exportWithProof, opened: () => opened, failOpen: () => (fail = true), slots, stages };
}

test('a full shared ledger refuses the export and nothing is exported', async () => {
  const full = Array.from({ length: 10 }, (_, index) => stamp(`other-${index}`));
  const w = await world({ reveals: full });
  await expect(w.exportWithProof()).rejects.toThrow('Ten reveals and exports');
  expect(w.opened()).toBe(0);
  expect(await w.slots()).toEqual(full);
});

test('an unreadable ledger refuses the export (fail closed) and nothing is exported', async () => {
  const w = await world({ broken: true });
  await expect(w.exportWithProof()).rejects.toThrow('budget could not be checked');
  expect(w.opened()).toBe(0);
});

test('one export spends exactly one slot of the shared ledger, and the slot stays spent if opening the values then fails', async () => {
  const w = await world();
  expect((await w.exportWithProof()).body).toContain('Work');
  expect(await w.slots()).toEqual([stamp('phone')]);
  w.failOpen();
  await expect(w.exportWithProof()).rejects.toThrow('store unavailable');
  expect(await w.slots()).toEqual([stamp('phone'), stamp('phone')]);
});

test('reveals and exports draw on the same cap of ten', async () => {
  const nine = Array.from({ length: 9 }, (_, index) => stamp(`other-${index}`));
  const w = await world({ reveals: nine });
  expect((await w.exportWithProof()).status).toBe(200);
  await expect(w.exportWithProof()).rejects.toThrow('Ten reveals and exports');
  const target: OwnerValueTarget = { kind: 'account', account: 'WORK', field: 'password' };
  await expect(w.stages.consume(w.stages.stage('phone', target), 'phone')).rejects.toThrow('Ten reveal attempts');
  expect(await w.slots()).toHaveLength(10);
});

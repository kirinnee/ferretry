import { expect, test } from 'bun:test';
import type { CallContext, FerretId } from '@ferretry/kernel/contract';
import { device, testArrival } from '@ferretry/kernel/testing';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { GateApi, OwnerValues, OwnerValueSubject } from '@ferretry/core-gate/contract';
import { accountExportRoute } from '../../../daemon/routes/export.ts';
import type { AccountExport } from '../../../daemon/lib/account-export.ts';

function call(): CallContext {
  const standing = deviceStanding('phone');
  return {
    ...standing,
    params: new Map(),
    request: {
      method: 'POST',
      path: '/v1/accounts/export',
      query: new Map(),
      headers: new Map(),
      arrival: testArrival(device('phone')),
      principal: standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined,
      text: async () => '{"accounts":["WORK"]}',
    },
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
  };
}

test('host and ferret callers are refused before body, and an unconfigured export service fails closed', async () => {
  const holder = { export: async () => '' } as unknown as AccountExport;
  const route = accountExportRoute({} as GateApi, holder);
  const c = call();
  let reads = 0;
  for (const standing of [ownerStanding(), ferretStanding('F1' as FerretId)])
    await expect(
      route({
        ...c,
        ...standing,
        request: {
          ...c.request,
          text: async () => {
            reads++;
            return '';
          },
        },
      }),
    ).rejects.toThrow('paired device');
  expect(reads).toBe(0);
  await expect(route(c)).rejects.toThrow('unavailable');
});

test('only a passkey-bound export returns no-store CSV; audit contains selection names/flags only and revocation withholds the response', async () => {
  const c = call();
  let live = true,
    opened = 0,
    fail = false;
  const records: unknown[] = [];
  const subject = `ax_${'1'.repeat(64)}_${'2'.repeat(24)}` as OwnerValueSubject;
  const values: OwnerValues = {
    stage: () => subject,
    subjectOf: () => subject,
    consume: async () => {},
    live: () => live,
    revoke: () => {
      live = false;
    },
    record: async (...args) => {
      records.push(args);
    },
  };
  const holder = {
    export: async () => {
      opened++;
      if (fail) throw new Error('store unavailable');
      return 'name,password\r\nWork,synthetic-password\r\n';
    },
  } as unknown as AccountExport;
  const route = accountExportRoute({ ownerValues: values } as GateApi, holder);
  expect((await route(c)).status).toBe(403);
  expect(opened).toBe(0);
  const proved = { ...c, claimFreshStepUp: (() => true) as CallContext['claimFreshStepUp'] };
  const response = await route(proved);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(response.headers.get('content-disposition')).toBe('attachment; filename="accounts.csv"');
  expect(response.body).toContain('synthetic-password');
  expect(response.late?.().status).toBe(200);
  values.revoke('phone');
  expect(response.late?.().status).toBe(403);
  expect(records).toEqual([
    ['phone', { kind: 'export', accounts: ['WORK'], seeds: false, recoveryCodes: false }, 'refused'],
    ['phone', { kind: 'export', accounts: ['WORK'], seeds: false, recoveryCodes: false }, 'succeeded'],
  ]);
  expect(JSON.stringify(records)).not.toContain('synthetic-password');
  expect(JSON.stringify(records)).not.toMatch(/digest|prefix|length|hash/u);
  fail = true;
  await expect(route(proved)).rejects.toThrow('store unavailable');
  expect((records.at(-1) as unknown[])[2]).toBe('refused');
});

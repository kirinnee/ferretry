import { testArrival, device as testDevice } from '@ferretry/kernel/testing';
import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { GateApi, OwnerValues, OwnerValueSubject } from '@ferretry/core-gate/contract';
import { deviceStanding, governedDeviceStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { SecretOwnerReveal, secretRevealRoute } from '../../../daemon/lib/secrets/owner-reveal.ts';
import type { SecretSubsystem } from '../../../daemon/lib/runtime/mounts/secrets.ts';
import type { SecretCipherPort, SecretDocumentStore, SecretVaultDocument } from '../../../daemon/lib/secrets/types.ts';
import { scopedKey, type SecretTarget } from '../../../contract/index.ts';

type DirectoryNeverReveals =
  Extract<keyof SecretSubsystem['directory'], 'values' | 'fill' | 'open' | 'reveal' | 'export'> extends never
    ? true
    : false;
const neverReveals: DirectoryNeverReveals = true;
function world() {
  let document: SecretVaultDocument | undefined;
  const opened: string[][] = [];
  const store: SecretDocumentStore = {
    read: async () => document,
    write: async next => {
      document = next;
    },
  };
  const cipher: SecretCipherPort = {
    algorithm: 'fake',
    seal: async (name, value) => ({ iv: name, ciphertext: value }),
    openAll: async entries => {
      opened.push(Object.keys(entries));
      return new Map(Object.entries(entries).map(([name, entry]) => [name, entry.ciphertext]));
    },
  };
  return { store, cipher, opened, holder: new SecretOwnerReveal(store, cipher) };
}

test('the own holder opens only the exact machine, project or ferret scoped key', async () => {
  const { holder, store, opened } = world();
  expect(neverReveals).toBe(true);
  const targets: SecretTarget[] = [
    { scope: 'machine' },
    { scope: 'project', id: 'shop' },
    { scope: 'ferret', id: 'f1' },
  ];
  await store.write({
    format: 1,
    cipher: 'fake',
    entries: Object.fromEntries(
      targets.map((target, index) => {
        const name = scopedKey(target, 'API_KEY');
        return [name, { iv: name, ciphertext: `private-${index}`, createdAt: 'now', updatedAt: 'now' }];
      }),
    ),
  });
  for (let i = 0; i < targets.length; i++) expect(await holder.reveal('API_KEY', targets[i]!)).toBe(`private-${i}`);
  expect(opened).toEqual([['API_KEY'], ['project:shop:API_KEY'], ['ferret:f1:API_KEY']]);
  await expect(holder.reveal('API_KEY', { scope: 'project', id: 'other' })).rejects.toThrow('no longer exists');
});

test('absent documents, unknown cipher, and missing opens fail closed', async () => {
  const { holder, store, cipher } = world();
  await expect(holder.reveal('API_KEY', { scope: 'machine' })).rejects.toThrow('no longer exists');
  const held = {
    format: 1 as const,
    cipher: 'fake',
    entries: { API_KEY: { iv: 'API_KEY', ciphertext: 'private', createdAt: 'now', updatedAt: 'now' } },
  };
  await store.write({ ...held, cipher: 'unknown' });
  await expect(holder.reveal('API_KEY', { scope: 'machine' })).rejects.toThrow('could not be opened');
  await store.write(held);
  await expect(
    new SecretOwnerReveal(store, { ...cipher, openAll: async () => new Map() }).reveal('API_KEY', { scope: 'machine' }),
  ).rejects.toThrow('could not be opened');
});

function call(): CallContext {
  const standing = deviceStanding('phone');
  return {
    ...standing,
    params: new Map(),
    request: {
      method: 'POST',
      path: '/v1/secrets/reveal',
      query: new Map(),
      headers: new Map(),
      arrival: testArrival(testDevice('phone')),
      principal: standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined,
      text: async () => '{"name":"API_KEY","scope":{"scope":"project","id":"shop"}}',
    },
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
  };
}

test('the route refuses the host before body, fails closed without authority, and asks for a passkey', async () => {
  const { holder } = world();
  const c = call();
  let reads = 0;
  const route = secretRevealRoute({} as GateApi, holder);
  await expect(
    route({
      ...c,
      ...ownerStanding(),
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
  const subject = 'rv_000000000000000000000001' as OwnerValueSubject;
  const values = { stage: () => subject, record: async () => {} } as unknown as OwnerValues;
  const refused = await secretRevealRoute({ ownerValues: values } as GateApi, holder)(c);
  expect(refused.status).toBe(403);
  expect(JSON.parse(refused.body).demand).toMatchObject({ capability: 'secrets', act: 'reveal-value', subject });
});

test('the route returns no-store only after the proof, records scoped names, and refuses on late revocation', async () => {
  const { holder, store } = world();
  const c = call();
  let live = true;
  const records: unknown[] = [];
  const subject = 'rv_000000000000000000000001' as OwnerValueSubject;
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
  const route = secretRevealRoute({ ownerValues: values } as GateApi, holder);
  await store.write({
    format: 1,
    cipher: 'fake',
    entries: { 'project:shop:API_KEY': { iv: 'x', ciphertext: 'private-value', createdAt: 'now', updatedAt: 'now' } },
  });
  const proved = { ...c, claimFreshStepUp: (() => true) as CallContext['claimFreshStepUp'] };
  const response = await route(proved);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(JSON.parse(response.body)).toEqual({ value: 'private-value' });
  expect(response.late?.().status).toBe(200);
  live = false;
  expect(response.late?.().status).toBe(403);
  expect(response.late?.().headers.get('content-type')).toContain('application/json');
  expect(response.late?.().headers.get('cache-control')).toBe('no-store');
  expect(records).toEqual([
    ['phone', { kind: 'secret', name: 'API_KEY', scope: 'project', scopeId: 'shop' }, 'succeeded'],
  ]);
  expect(JSON.stringify(records)).not.toContain('private-value');
  await expect(
    route({ ...proved, request: { ...c.request, text: async () => '{"name":"ABSENT","scope":{"scope":"machine"}}' } }),
  ).rejects.toThrow('no longer exists');
  expect(records.at(-1)).toEqual(['phone', { kind: 'secret', name: 'ABSENT', scope: 'machine' }, 'refused']);
});

/** The REAL handler under Gate's REAL grant rule: no stubbed live-grant check. */
for (const stepUpOnActions of [true, false])
  for (const stepUp of [false, true])
    test(`the real reveal handler stages, asks ONE bound passkey and returns the value (per-action ${stepUpOnActions ? 'on' : 'off'}, generic step-up ${stepUp ? 'current' : 'absent'})`, async () => {
      const { holder, store } = world();
      await store.write({
        format: 1,
        cipher: 'fake',
        entries: {
          'project:shop:API_KEY': { iv: 'x', ciphertext: 'private-value', createdAt: 'now', updatedAt: 'now' },
        },
      });
      const subject = 'rv_000000000000000000000001' as OwnerValueSubject;
      const values = {
        stage: () => subject,
        subjectOf: () => subject,
        consume: async () => {},
        live: () => true,
        record: async () => {},
      } as unknown as OwnerValues;
      const standing = governedDeviceStanding('phone', { stepUp, stepUpOnActions });
      const base = call();
      let proof = false;
      const c: CallContext = {
        ...base,
        ...standing,
        request: base.request,
        params: base.params,
        claimFreshStepUp: ((act: unknown, bound: unknown) => {
          if (!proof || act !== STEP_UP_ACTS.revealValue || bound !== subject) return false;
          proof = false;
          return true;
        }) as CallContext['claimFreshStepUp'],
      };
      const route = secretRevealRoute({ ownerValues: values } as GateApi, holder);
      // The first call stages and names the ONE passkey the browser must prove: never a grant refusal.
      const demanded = await route(c);
      expect(demanded.status).toBe(403);
      expect(JSON.parse(demanded.body)).toMatchObject({
        code: 'grant_step_up_required',
        demand: { capability: 'secrets', axis: 'configure', act: 'reveal-value', subject },
      });
      proof = true;
      const revealed = await route(c);
      expect(JSON.parse(revealed.body)).toEqual({ value: 'private-value' });
      expect((await route(c)).status).toBe(403);
    });

import type { AccountRoutesDeps } from '../../../daemon/routes/accounts.ts';
import { testArrival, device as testDevice } from '@ferretry/kernel/testing';
import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import {
  deviceStanding,
  governedDeviceStanding,
  ownerStanding,
  ferretStanding,
} from '@ferretry/core-gate/contract/testing';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { GateApi, OwnerValues, OwnerValueSubject } from '@ferretry/core-gate/contract';
import { AccountDirectory } from '../../../daemon/lib/accounts.ts';
import { AccountReveal } from '../../../daemon/lib/account-reveal.ts';
import { accountRevealRoute } from '../../../daemon/routes/reveal.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments, plantSeed, SEED } from './support.ts';

type NoDirectoryReveal =
  Extract<keyof AccountRoutesDeps['accounts'], 'values' | 'fill' | 'open' | 'reveal' | 'export'> extends never
    ? true
    : false;
const neverOpens: NoDirectoryReveal = true;

async function world() {
  const index = new MemoryLoginIndex(),
    sealed = new MemorySecretDocuments(),
    cipher = new FakeSecretCipher();
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK);
  const account = await directory.putAccount('WORK', {
    label: 'Work',
    password: 'private-password-123',
    extras: [
      { label: 'token', value: 'private-extra-123', sealed: true },
      { label: 'plain', value: 'public', sealed: false },
    ],
    note: { text: 'private-note-123', private: true },
    recoveryCodes: ['recovery-code-1', 'recovery-code-2'],
  });
  const holder = new AccountReveal(
    index,
    sealed,
    cipher,
    () => 0,
    () => {},
  );
  return { index, sealed, cipher, directory, account, holder };
}

test('the dedicated reveal holder opens one chosen field; the directory never opens', async () => {
  const { holder, account, directory } = await world();
  expect(neverOpens).toBe(true);
  expect(await holder.reveal('WORK', 'password')).toBe('private-password-123');
  expect(await holder.reveal('WORK', `extra:${account.extras?.[0]?.id}`)).toBe('private-extra-123');
  expect(await holder.reveal('WORK', `extra:${account.extras?.[1]?.id}`)).toBe('public');
  expect(await holder.reveal('WORK', 'note')).toBe('private-note-123');
  expect(await holder.reveal('WORK', 'recovery-codes')).toBe('recovery-code-1\nrecovery-code-2');
  expect(JSON.stringify(await directory.list())).not.toContain('private-password');
});

test('plain notes and current TOTP codes work; the seed is never revealed', async () => {
  const { holder, directory } = await world();
  await directory.putAccount('WORK', { note: { text: 'plain note', private: false } });
  expect(await holder.reveal('WORK', 'note')).toBe('plain note');
  await plantSeed(directory, 'WORK', SEED);
  const code = await holder.reveal('WORK', 'totp-code-now');
  expect(code).toMatch(/^\d{6}$/u);
  expect(code).not.toBe(SEED);
});

test('missing account, field, seed and invalid seed refuse with no value', async () => {
  const { holder, directory, index } = await world();
  await expect(holder.reveal('MISSING', 'password')).rejects.toThrow('no longer exists');
  await expect(holder.reveal('WORK', 'extra:missing')).rejects.toThrow('no saved value');
  await expect(holder.reveal('WORK', 'totp-code-now')).rejects.toThrow('no saved value');
  await directory.putAccount('EMPTY', { label: 'Empty' });
  await expect(holder.reveal('EMPTY', 'note')).rejects.toThrow('no saved value');
  await expect(holder.reveal('EMPTY', 'recovery-codes')).rejects.toThrow('no saved value');
  await expect(holder.reveal('EMPTY', 'password')).rejects.toThrow('no saved value');
  await plantSeed(directory, 'WORK', SEED);
  // Simulate a damaged seed after a valid write; it must not be returned as a code.
  const factor = index.accounts.accounts.WORK?.factors?.[0];
  if (factor?.kind !== 'totp') throw new Error('fixture');
  const broken = {
    ...index.accounts,
    accounts: {
      ...index.accounts.accounts,
      WORK: { ...index.accounts.accounts.WORK!, factors: [{ ...factor, params: undefined }] },
    },
  };
  await index.write(broken);
  await expect(holder.reveal('WORK', 'totp-code-now')).rejects.toThrow('cannot make a code');
});

test('damaged or missing ciphertext fails closed, including a cipher returning no value', async () => {
  const { holder, sealed, index, cipher } = await world();
  const held = (await sealed.read())!;
  await sealed.write({ ...held, cipher: 'unknown' });
  await expect(holder.reveal('WORK', 'password')).rejects.toThrow('could not be opened');
  await sealed.write({ ...held, entries: {} });
  await expect(holder.reveal('WORK', 'password')).rejects.toThrow('could not be opened');
  const missing = new AccountReveal(index, new MemorySecretDocuments(), cipher, () => 0);
  await expect(missing.reveal('WORK', 'password')).rejects.toThrow('could not be opened');
  await sealed.write(held);
  const emptyCipher = {
    ...cipher,
    algorithm: cipher.algorithm,
    seal: cipher.seal,
    openAll: async () => new Map<string, string>(),
  };
  await expect(new AccountReveal(index, sealed, emptyCipher, () => 0).reveal('WORK', 'password')).rejects.toThrow(
    'could not be opened',
  );
  const empty = new AccountReveal(new MemoryLoginIndex(), sealed, cipher, () => 0);
  await expect(empty.reveal('WORK', 'password')).rejects.toThrow('no longer exists');
});

function call(body = '{"field":"password"}'): CallContext {
  const standing = deviceStanding('phone');
  return {
    ...standing,
    params: new Map([['id', 'WORK']]),
    request: {
      method: 'POST',
      path: '/v1/accounts/WORK/reveal',
      query: new Map(),
      headers: new Map(),
      arrival: testArrival(testDevice('phone')),
      principal: standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined,
      text: async () => body,
    },
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
  };
}

test('the route refuses host and ferret before body; no provider fails closed', async () => {
  const { holder, directory } = await world();
  const route = accountRevealRoute({} as GateApi, holder, directory);
  let read = 0;
  const c = call();
  const request = {
    ...c.request,
    text: async () => {
      read++;
      return 'not json';
    },
  };
  for (const standing of [ownerStanding(), ferretStanding('F1' as FerretId)])
    await expect(route({ ...c, ...standing, request })).rejects.toThrow('paired device');
  expect(read).toBe(0);
  await expect(route(c)).rejects.toThrow('unavailable');
});

test('the route requires a subject-bound proof; successful response is no-store, with names-only records and a late revocation check', async () => {
  const { holder, directory } = await world();
  let live = true;
  const records: unknown[] = [];
  const subject = 'rv_000000000000000000000001' as OwnerValueSubject;
  const values: OwnerValues = {
    stage: () => subject,
    subjectOf: () => subject,
    consume: async () => {},
    revoke: () => {
      live = false;
    },
    live: () => live,
    record: async (...args) => {
      records.push(args);
    },
  };
  const route = accountRevealRoute({ ownerValues: values } as GateApi, holder, directory);
  const c = call();
  const refused = await route(c);
  expect(refused.status).toBe(403);
  expect(JSON.parse(refused.body).demand.subject).toBe(subject);
  const proved = { ...c, claimFreshStepUp: (() => true) as CallContext['claimFreshStepUp'] };
  const response = await route(proved);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(JSON.parse(response.body).value).toBe('private-password-123');
  expect(response.late?.().status).toBe(200);
  values.revoke('phone');
  expect(response.late?.().status).toBe(403);
  expect(response.late?.().headers.get('content-type')).toContain('application/json');
  expect(response.late?.().headers.get('cache-control')).toBe('no-store');
  expect(records).toEqual([
    ['phone', { kind: 'account', account: 'WORK', field: 'password' }, 'refused'],
    ['phone', { kind: 'account', account: 'WORK', field: 'password' }, 'succeeded'],
  ]);
  expect(JSON.stringify(records)).not.toContain('private-password');
  await expect(route({ ...proved, params: new Map([['id', '!']]) })).rejects.toThrow('not usable');
  await expect(
    route({ ...proved, request: { ...proved.request, text: async () => '{"field":"extra:missing"}' } }),
  ).rejects.toThrow('no saved value');
  expect(records.at(-1)).toEqual(['phone', { kind: 'account', account: 'WORK', field: 'extra:missing' }, 'refused']);
});

test('a current code is masked before it leaves its holder; an absent masking port refuses', async () => {
  const { index, sealed, cipher, directory } = await world();
  await plantSeed(directory, 'WORK', SEED);
  const masked: string[] = [];
  const code = await new AccountReveal(
    index,
    sealed,
    cipher,
    () => 0,
    value => {
      masked.push(value);
    },
  ).reveal('WORK', 'totp-code-now');
  expect(masked).toEqual([code]);
  await expect(new AccountReveal(index, sealed, cipher, () => 0).reveal('WORK', 'totp-code-now')).rejects.toThrow(
    'masking is unavailable',
  );
});

/** The REAL handler under Gate's REAL grant rule: no stubbed live-grant check. */
for (const stepUpOnActions of [true, false])
  for (const stepUp of [false, true])
    test(`the real reveal handler stages, asks ONE bound passkey and returns the value (per-action ${stepUpOnActions ? 'on' : 'off'}, generic step-up ${stepUp ? 'current' : 'absent'})`, async () => {
      const { holder, directory } = await world();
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
      const route = accountRevealRoute({ ownerValues: values } as GateApi, holder, directory);
      const demanded = await route(c);
      expect(demanded.status).toBe(403);
      expect(JSON.parse(demanded.body)).toMatchObject({
        code: 'grant_step_up_required',
        demand: { capability: 'fleet', axis: 'configure', act: 'reveal-value', subject },
      });
      proof = true;
      const revealed = await route(c);
      expect(JSON.parse(revealed.body).value).toBe('private-password-123');
      expect((await route(c)).status).toBe(403);
    });

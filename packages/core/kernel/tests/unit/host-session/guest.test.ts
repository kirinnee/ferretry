import { GuestRecordSchema } from '../../../host/session/wire/guest.ts';
import { expect, test } from 'bun:test';
import type { HolderId } from '../../../contract/ids.ts';
import type { HolderWatch, SessionMode } from '../../../contract/session.ts';
import { SESSION_PROTOCOL_ID, toBase64Url } from '../../../host/session/index.ts';
import { GUEST_IDLE_MS, GUEST_LEASE_MS, GUEST_SESSION_CAPS } from '../../../host/session/limits.ts';
import { fixture, pairedDevice, TestClient } from './harness.ts';
import { relayCrypto, stubbedCrypto } from './identities.ts';

const appSession = toBase64Url(new Uint8Array(16).fill(7));
const claim = (registryId = 'public') => ({ t: 'guest', protocol: SESSION_PROTOCOL_ID, registryId, appSession });
function mode() {
  const watches: HolderWatch[] = [];
  const proofs: unknown[] = [];
  const guest: SessionMode = {
    principalKind: 'guest',
    admit: async proof => {
      proofs.push(proof);
      return (proof.body as { registryId: string }).registryId === 'public'
        ? { holder: 'guest:public' as HolderId }
        : undefined;
    },
    watch: (_holder, watch) => {
      watches.push(watch);
      return () => {
        watches.splice(watches.indexOf(watch), 1);
      };
    },
  };
  return { guest, watches, proofs };
}
async function open(guest?: SessionMode, registryId = 'public') {
  const fx = await fixture({
    ...(guest === undefined ? {} : { guest }),
    lease: { leaseMs: 1000, renewLeadMs: 200, maxSessionMs: 500 },
  });
  const client = TestClient.open(fx);
  await client.handshake(fx.daemonId);
  await client.send(claim(registryId));
  await client.pump();
  return { fx, client };
}
test('a keyless guest is admitted to one holder, watched, and dispatched as guest', async () => {
  const m = mode();
  const { fx, client } = await open(m.guest);
  expect(client.last('authenticated')).toBeDefined();
  expect(m.proofs).toEqual([{ mode: 'guest', body: { registryId: 'public', appSession } }]);
  await client.send({ t: 'req', id: 1, method: 'GET', path: '/v1/shared/public/public/manifest' });
  await client.pump();
  expect(fx.requests[0]?.principal).toMatchObject({ kind: 'guest', holder: 'guest:public', appSession });
  m.watches[0]?.revoked();
  await client.pump();
  expect(client.end?.code).toBe(4403);
  expect(m.watches).toHaveLength(0);
});
test('private, unknown, off and throwing guest admission share the unknown-device refusal and verification work', async () => {
  const results: unknown[] = [];
  for (const id of ['private', 'unknown', 'off', 'throws']) {
    const m = mode();
    if (id === 'throws')
      m.guest.admit = async () => {
        throw Error('unavailable');
      };
    let verifies = 0;
    const fx = await fixture({
      guest: m.guest,
      crypto: stubbedCrypto({
        verifyEd25519: async (...args) => {
          verifies++;
          return relayCrypto.verifyEd25519(...args);
        },
      }),
    });
    if (id === 'off') fx.modesOff.add('guest');
    const client = TestClient.open(fx);
    await client.handshake(fx.daemonId);
    verifies = 0;
    await client.send(claim(id));
    await client.pump();
    results.push({ end: client.end, bytes: client.wire.at(-1)?.length, verifies });
  }
  expect(results[0]).toMatchObject({ end: { code: 4403, reason: 'unknown device credential' }, verifies: 1 });
  for (const result of results) expect(result).toEqual(results[0]);
  const fx = await fixture();
  const device = await pairedDevice(fx.device);
  fx.device.keys.clear();
  const unknown = TestClient.open(fx);
  await unknown.handshake(fx.daemonId);
  await unknown.auth(device);
  expect(unknown.end).toEqual((results[0] as { end: typeof unknown.end }).end);
  expect(unknown.wire.at(-1)?.length).toBe((results[0] as { bytes: number }).bytes);
});
test('guest never renews, ignores the signed-session cap and ends at its lease with 4441', async () => {
  const { fx, client } = await open(mode().guest);
  fx.clock.advance(800);
  await client.pump();
  expect(client.last('renew')).toBeUndefined();
  expect(client.end).toBeUndefined();
  fx.clock.advance(200);
  await client.pump();
  expect(client.end?.code).toBe(4441);
});
test('guest cannot present another credential or a renewal', async () => {
  for (const second of [
    claim('another'),
    { t: 'renewed', protocol: SESSION_PROTOCOL_ID, proof: toBase64Url(new Uint8Array(64)) },
  ]) {
    const { client } = await open(mode().guest);
    await client.send(second);
    await client.pump();
    expect(client.end?.code).toBe(4400);
  }
});
test('guest mode shutdown ends a live guest', async () => {
  const { fx, client } = await open(mode().guest);
  fx.layer.endMode('guest');
  await client.pump();
  expect(client.end?.code).toBe(4403);
});

test('guest admission requires a guest provider and a live watch, with one refusal for every failure', async () => {
  for (const guest of [
    { principalKind: 'guest' },
    { ...mode().guest, principalKind: 'member' },
    { ...mode().guest, watch: undefined },
    { ...mode().guest, watch: () => undefined },
    {
      ...mode().guest,
      watch: () => {
        throw Error('cannot watch');
      },
    },
  ] as SessionMode[]) {
    const { client } = await open(guest);
    expect(client.end).toEqual({ code: 4403, reason: 'unknown device credential' });
  }
});
test('a guest revoked during watch registration never gets an acceptance and releases its watch', async () => {
  let released = false;
  const guest = {
    ...mode().guest,
    watch: (_holder: HolderId, watch: HolderWatch) => {
      watch.revoked();
      return () => {
        released = true;
      };
    },
  };
  const { client } = await open(guest);
  expect(client.last('authenticated')).toBeUndefined();
  expect(client.end?.code).toBe(4403);
  expect(released).toBe(true);
});
test('ending a guest while its admission waits cannot resurrect the session', async () => {
  let finish: ((answer: { holder: HolderId }) => void) | undefined;
  const guest: SessionMode = {
    ...mode().guest,
    admit: () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  };
  const fx = await fixture({ guest });
  const client = TestClient.open(fx);
  await client.handshake(fx.daemonId);
  await client.send(claim());
  await client.pump();
  fx.layer.endMode('guest');
  finish?.({ holder: 'guest:public' as HolderId });
  await client.pump();
  expect(client.last('authenticated')).toBeUndefined();
  expect(client.end?.code).toBe(4403);
});
test('watch lapse ends a guest lease', async () => {
  const m = mode();
  const fx = await fixture({ guest: m.guest });
  const client = TestClient.open(fx, 'direct');
  await client.handshake(fx.daemonId);
  await client.send(claim());
  await client.pump();
  expect(client.last('authenticated')).toBeDefined();
  m.watches[0]?.regranted();
  m.watches[0]?.lapsed();
  await client.pump();
  expect(client.end?.code).toBe(4441);
});
test('a guest record arriving after its lease ends is refused even when the timer is late', async () => {
  const { fx, client } = await open(mode().guest);
  fx.clock.skew(1000);
  await client.send({ t: 'req', id: 1, method: 'GET', path: '/v1/shared/public/public/manifest' });
  await client.pump();
  expect(client.end?.code).toBe(4441);
  expect(fx.requests).toHaveLength(0);
});

test('guest record is strict, bounded and carries no credential key or proof', () => {
  const record = {
    t: 'guest',
    protocol: 'ferretry-relay/2',
    registryId: 'one',
    appSession: toBase64Url(new Uint8Array(16)),
  };
  expect(GuestRecordSchema.safeParse(record).success).toBe(true);
  for (const extra of [
    { registryId: '' },
    { registryId: 'x'.repeat(65) },
    { appSession: '' },
    { proof: 'not-a-proof' },
    { key: 'not-a-key' },
  ])
    expect(GuestRecordSchema.safeParse({ ...record, ...extra }).success).toBe(false);
});

test('a guest sends no request body or multipart body', async () => {
  for (const extra of [{ body: 'eA' }, { more: true }]) {
    const { fx, client } = await open(mode().guest);
    await client.send({ t: 'req', id: 1, method: 'GET', path: '/v1/shared/public/public/manifest', ...extra });
    await client.pump();
    expect(client.end?.code).toBe(4400);
    expect(fx.requests).toHaveLength(0);
  }
});

async function guestOn(
  fx: Awaited<ReturnType<typeof fixture>>,
  carrier: string,
  peer?: { proved?: () => void; guest?: () => boolean },
) {
  const client = TestClient.open(fx, carrier, peer);
  await client.handshake(fx.daemonId);
  await client.send(claim());
  await client.pump();
  return client;
}

test('a guest is never reported as proved, so the carrier keeps it evictable and counted as unproved', async () => {
  const fx = await fixture({ guest: mode().guest });
  let proved = 0;
  const client = await guestOn(fx, 'direct', { proved: () => (proved += 1) });
  expect(client.last('authenticated')).toBeDefined();
  expect(proved).toBe(0);
});

test('guests have their own small pool per carrier: the oldest guest is ended, never a device', async () => {
  const fx = await fixture({ guest: mode().guest });
  const device = await pairedDevice(fx.device);
  const relay = [];
  for (let index = 0; index < GUEST_SESSION_CAPS.relay + 1; index += 1) relay.push(await guestOn(fx, 'relay'));
  await relay[0]?.pump();
  expect(relay[0]?.end?.code).toBe(4429);
  for (const live of relay.slice(1)) expect(live.end).toBeUndefined();
  // Another carrier has its own pool, and a device is never counted in it.
  const direct = await guestOn(fx, 'direct');
  expect(direct.end).toBeUndefined();
  for (const live of relay.slice(1)) expect(live.end).toBeUndefined();
  const owner = TestClient.open(fx, 'relay');
  await owner.handshake(fx.daemonId);
  await owner.auth(device);
  expect(owner.last('authenticated')).toBeDefined();
  expect(owner.end).toBeUndefined();
});

test('a guest that ends frees its place in the pool', async () => {
  const fx = await fixture({ guest: mode().guest });
  const first = await guestOn(fx, 'relay');
  const second = await guestOn(fx, 'relay');
  first.link.closed('gone');
  const third = await guestOn(fx, 'relay');
  expect(second.end).toBeUndefined();
  expect(third.end).toBeUndefined();
  expect(GUEST_SESSION_CAPS.relay).toBe(2);
});

test('a guest that sends nothing for the idle time is ended, and each request starts the time again', async () => {
  const fx = await fixture({ guest: mode().guest });
  const idle = await guestOn(fx, 'direct');
  const busy = await guestOn(fx, 'direct');
  fx.clock.advance(GUEST_IDLE_MS - 1);
  await busy.send({ t: 'req', id: 1, method: 'GET', path: '/v1/shared/public/public/manifest' });
  await busy.pump();
  fx.clock.advance(1);
  await idle.pump();
  expect(idle.end?.code).toBe(4441);
  fx.clock.advance(GUEST_IDLE_MS - 2);
  await busy.pump();
  expect(busy.end).toBeUndefined();
  fx.clock.advance(1);
  await busy.pump();
  expect(busy.end?.code).toBe(4441);
});

test('a guest lives at most the guest lease however busy it is, and never the fifteen minutes', async () => {
  const fx = await fixture({ guest: mode().guest });
  const client = await guestOn(fx, 'direct');
  let id = 1;
  for (let at = 0; at < GUEST_LEASE_MS - 10_000; at += 10_000) {
    fx.clock.advance(10_000);
    await client.send({ t: 'req', id: id++, method: 'GET', path: '/v1/shared/public/public/manifest' });
    await client.pump();
    expect(client.end).toBeUndefined();
  }
  fx.clock.advance(10_000);
  await client.pump();
  expect(client.end?.code).toBe(4441);
  expect(GUEST_LEASE_MS).toBeLessThan(15 * 60_000);
});

test('a guest is reported to its carrier once, BEFORE admission, so even a guest the registry then refuses was asked', async () => {
  const fx = await fixture({ guest: mode().guest });
  let guests = 0;
  const client = await guestOn(fx, 'direct', {
    guest: () => {
      guests += 1;
      return true;
    },
  });
  expect(client.last('authenticated')).toBeDefined();
  expect(guests).toBe(1);
  const refused = await fixture({ guest: mode().guest });
  let asked = 0;
  const other = TestClient.open(refused, 'direct', {
    guest: () => {
      asked += 1;
      return true;
    },
  });
  await other.handshake(refused.daemonId);
  await other.send(claim('private'));
  await other.pump();
  expect(asked).toBe(1);
  expect(other.last('authenticated')).toBeUndefined();
});

test('a carrier that refuses a guest is asked BEFORE admission: no admit, no seat, no seated guest displaced', async () => {
  const m = mode();
  const fx = await fixture({ guest: m.guest });
  const seated = [];
  for (let index = 0; index < GUEST_SESSION_CAPS.relay; index += 1) seated.push(await guestOn(fx, 'relay'));
  const refused = await guestOn(fx, 'relay', { guest: () => false });
  await refused.pump();
  expect(refused.last('authenticated')).toBeUndefined();
  expect(refused.end?.code).toBe(4429);
  // The guest mode never ran for the newcomer, and no seated guest was ended to make room for it.
  expect(m.proofs).toHaveLength(GUEST_SESSION_CAPS.relay);
  for (const live of seated) expect(live.end).toBeUndefined();
});

test('a carrier that allows a guest is asked once, before it is seated', async () => {
  const fx = await fixture({ guest: mode().guest });
  let asked = 0;
  const client = await guestOn(fx, 'direct', {
    guest: () => {
      asked += 1;
      return true;
    },
  });
  expect(client.last('authenticated')).toBeDefined();
  expect(asked).toBe(1);
});

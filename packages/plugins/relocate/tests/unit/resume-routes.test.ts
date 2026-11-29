import { expect, test } from 'bun:test';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { deviceStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { device, ferret, owner, testHost } from '@ferretry/kernel/testing';
import { RelocateOfferSchema } from '../../contract/index.ts';
import relocate from '../../daemon/index.ts';
import { fakeFerrets, fakeSource } from '../support/fake-ferrets.ts';

/** The three routes U17 adds, with a body each would accept were the caller allowed. */
const ROUTES = [
  ['POST', (id: string) => `/v1/relocate/offers/${id}/begin`, {}],
  ['GET', (id: string) => `/v1/relocate/offers/${id}/chunks`, undefined],
  ['GET', (id: string) => `/v1/relocate/offers/${id}/outcome`, undefined],
  ['POST', (id: string) => `/v1/relocate/offers/${id}/cancel`, undefined],
] as const;

const call = (host: Awaited<ReturnType<typeof testHost>>, route: (typeof ROUTES)[number], id: string, as?: never) =>
  host.request(route[0], route[1](id), {
    ...(as === undefined ? {} : { as }),
    ...(route[2] === undefined ? {} : { body: route[2] }),
  });

test('a relayed caller without the move grant is refused on every resume route, as it is on the rest of the move', async () => {
  let standing: ReturnType<typeof deviceStanding> | undefined;
  const ferrets = fakeFerrets({ source: fakeSource() });
  const host = await testHost({
    plugins: [relocate],
    fakes: { ferrets: ferrets.port },
    gate: new StandInAdmission(
      () => standing,
      () => ({ ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: true } }),
    ),
  });
  try {
    for (const route of ROUTES) {
      // no credential at all
      standing = undefined;
      expect((await call(host, route, 'x')).status).toBe(401);
      // a paired device the owner limited to fleet.use: not allowed to configure the fleet
      standing = deviceStanding('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } }, true);
      expect((await call(host, route, 'x')).status).toBe(403);
      // a device that has not unlocked the machine with its passkey
      standing = deviceStanding('phone');
      expect((await call(host, route, 'x')).status).toBe(403);
      // fleet.configure but not filesystem.use: a move reads a working tree, so it may not move one
      standing = {
        ...deviceStanding('phone', undefined, true),
        governance: {
          governed: true,
          decide: demand => ({ allowed: demand.capability !== 'filesystem', refusal: 'device-not-granted' }),
        },
      };
      expect((await call(host, route, 'x')).status).toBe(403);
      // everything granted: the route is reached (an unknown offer, not a refusal of the caller)
      standing = deviceStanding('phone', undefined, true);
      expect([404, 400]).toContain((await call(host, route, 'fy_relocate_offer_unknownunknownunknown')).status);
    }
  } finally {
    await host.stop();
  }
});

test('a ferret can never move itself or anyone else: every resume route is a person’s', async () => {
  const host = await testHost({ plugins: [relocate], fakes: { ferrets: fakeferrets() } });
  try {
    for (const route of ROUTES) expect((await call(host, route, 'x', ferret('f1') as never)).status).toBe(403);
  } finally {
    await host.stop();
  }
});

test('through the real routes, a transfer is the device that opened it: another device is refused, the owner’s own is not', async () => {
  const host = await testHost({ plugins: [relocate], fakes: { ferrets: fakeferrets() } });
  try {
    const opened = await host.request('POST', '/v1/relocate/offers', { as: device('phone-a') });
    expect(opened.status).toBe(200);
    const offer = RelocateOfferSchema.parse(opened.json());
    const status = (as: ReturnType<typeof device>) =>
      host.request('GET', `/v1/relocate/offers/${offer.offerId}/chunks`, { as });
    // phone-a opened it but has not begun: its own answer is 409 (no transfer), never a refusal of the caller
    expect((await status(device('phone-a'))).status).toBe(409);
    const intruder = await status(device('phone-b'));
    expect(intruder.status).toBe(403);
    expect(intruder.json()).toMatchObject({ code: 'wrong_device' });
    expect(
      (await host.request('POST', `/v1/relocate/offers/${offer.offerId}/cancel`, { as: device('phone-b') })).status,
    ).toBe(403);
    // the host (loopback) is not a paired device either: it cannot reach a phone's transfer
    expect((await host.request('GET', `/v1/relocate/offers/${offer.offerId}/chunks`, { as: owner() })).status).toBe(
      403,
    );
    expect(
      (await host.request('POST', `/v1/relocate/offers/${offer.offerId}/cancel`, { as: device('phone-a') })).status,
    ).toBe(200);
  } finally {
    await host.stop();
  }
});

function fakeferrets() {
  return fakeFerrets({ source: fakeSource() }).port;
}

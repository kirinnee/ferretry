import { describe, expect, test } from 'bun:test';
import { DEFAULT_GATE_CONFIG } from '@ferretry/core-gate/contract';
import type { CallStanding } from '@ferretry/kernel/contract';
import { deviceStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { ferret, owner, testHost } from '@ferretry/kernel/testing';
import { ExportResponseSchema, PreflightResponseSchema } from '../../contract/index.ts';
import relocate from '../../daemon/index.ts';
import { fakeFerrets, fakeSource, FERRET } from '../support/fake-ferrets.ts';
import { newIdentity, openOffer } from '../support/identity.ts';

async function started() {
  const ferrets = fakeFerrets({ state: 'idle', source: fakeSource(), folder: undefined });
  const host = await testHost({ plugins: [relocate], fakes: { ferrets: ferrets.port } });
  const target = await newIdentity();
  return { host, ferrets, target };
}

describe('the four routes', () => {
  test('preflight answers the table for a ferret on this machine', async () => {
    const { host, target } = await started();
    const response = await host.request('POST', `/v1/relocate/${FERRET}/preflight`, {
      as: owner(),
      body: { offer: (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer },
    });
    expect(response.status).toBe(200);
    const view = PreflightResponseSchema.parse(response.json());
    expect(view.ok).toBe(true);
    expect(view.stays.map(row => row.id)).toContain('session-credential');
    await host.stop();
  });

  test('a ferret can never move itself or another: every route is a person’s', async () => {
    const { host, ferrets, target } = await started();
    const refused = await host.request('POST', `/v1/relocate/${FERRET}/preflight`, {
      as: ferret('f1'),
      body: { offer: (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer },
    });
    expect(refused.status).toBe(403);
    expect(ferrets.calls).toEqual([]);
    await host.stop();
  });

  test('a body that is not the route’s shape is a 400, and an unknown ferret a 404', async () => {
    const { host, target } = await started();
    expect(
      (await host.request('POST', `/v1/relocate/${FERRET}/preflight`, { as: owner(), body: { to: 'x' } })).status,
    ).toBe(400);
    // an offer that was not signed by the machine it names is refused before anything is previewed
    const forged = {
      ...(await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer,
      signature: 'AAAA',
    };
    expect(
      (await host.request('POST', `/v1/relocate/${FERRET}/preflight`, { as: owner(), body: { offer: forged } })).status,
    ).toBe(400);
    expect((await host.request('POST', `/v1/relocate/${FERRET}/export`, { as: owner(), body: {} })).status).toBe(400);
    expect(
      (
        await host.request('POST', '/v1/relocate/nobody/preflight', {
          as: owner(),
          body: { offer: (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer },
        })
      ).status,
    ).toBe(404);
    await host.stop();
  });

  test('export → chunks → complete over the routes, and the ferret is then a stub', async () => {
    const { host, ferrets, target } = await started();
    const made = await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 });
    const exported = await host.request('POST', `/v1/relocate/${FERRET}/export`, {
      as: owner(),
      body: { offer: made.offer },
    });
    expect(exported.status).toBe(200);
    const result = ExportResponseSchema.parse(exported.json());
    expect(ferrets.calls).toEqual(['stop:polite']);
    for (let index = 0; index < result.header.chunks; index += 1)
      expect(
        (await host.request('GET', `/v1/relocate/exports/${result.exportId}/chunks/${String(index)}`, { as: owner() }))
          .status,
      ).toBe(200);
    expect(
      (
        await host.request('GET', `/v1/relocate/exports/${result.exportId}/chunks/${String(result.header.chunks)}`, {
          as: owner(),
        })
      ).status,
    ).toBe(404);
    const done = await host.request('POST', `/v1/relocate/exports/${result.exportId}/complete`, {
      as: owner(),
      body: { to: { daemonId: target.daemonId, ferretId: 'f-on-b' } },
    });
    expect(done.status).toBe(200);
    const retried = await host.request('POST', `/v1/relocate/exports/${result.exportId}/complete`, {
      as: owner(),
      body: { to: { daemonId: target.daemonId, ferretId: 'f-on-b' } },
    });
    expect(retried.status).toBe(200);
    expect(retried.json()).toEqual(done.json());
    const other = await host.request('POST', `/v1/relocate/exports/${result.exportId}/complete`, {
      as: owner(),
      body: { to: { daemonId: target.daemonId, ferretId: 'different-import' } },
    });
    expect(other.status).toBe(403);
    expect(done.json()).toMatchObject({ ferretId: FERRET, movedTo: { ferretId: 'f-on-b' } });
    // the record is durable (state/relocate/moved.json): a second move of the same ferret is refused
    const again = await host.request('POST', `/v1/relocate/${FERRET}/preflight`, {
      as: owner(),
      body: { offer: (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer },
    });
    expect(again.status).toBe(409);
    expect(again.json()).toMatchObject({ code: 'already_moved' });
    // and the fleet list can read where it went: ids and instants, to a person only
    const ledger = await host.request('GET', '/v1/relocate/moved', { as: owner() });
    expect(ledger.status).toBe(200);
    expect(ledger.json()).toMatchObject({ moved: { [FERRET]: { daemonId: target.daemonId, ferretId: 'f-on-b' } } });
    expect(Object.keys((ledger.json() as { moved: Record<string, object> }).moved[FERRET]!).sort()).toEqual([
      'at',
      'daemonId',
      'ferretId',
    ]);
    expect((await host.request('GET', '/v1/relocate/moved', { as: ferret('f1') })).status).toBe(403);
    await host.stop();
  });

  test('before any move the ledger is empty, not an error', async () => {
    const { host } = await started();
    const ledger = await host.request('GET', '/v1/relocate/moved', { as: owner() });
    expect(ledger.status).toBe(200);
    expect(ledger.json()).toEqual({ moved: {} });
    await host.stop();
  });
});

test('Release refuses a live source with no held export, without stopping it; an already stopped source can reconcile', async () => {
  const { host, ferrets } = await started();
  try {
    const refused = await host.request('POST', '/v1/relocate/exports/release', {
      as: owner(),
      body: { ferretId: FERRET },
    });
    expect(refused.status).toBe(409);
    expect(refused.json()).toMatchObject({
      code: 'no_interrupted_move',
      error: 'There is no held move for this ferret, and the source is not stopped.',
    });
    expect(ferrets.state).toBe('idle');
    expect(ferrets.calls).toEqual([]);
    ferrets.state = 'stopped';
    const reconciled = await host.request('POST', '/v1/relocate/exports/release', {
      as: owner(),
      body: { ferretId: FERRET },
    });
    expect(reconciled.status).toBe(200);
    expect(reconciled.json()).toEqual({ state: 'stopped' });
    expect(ferrets.calls).toEqual([]);
  } finally {
    await host.stop();
  }
});

test('person releases an abandoned handed-out export, leaving a resumed A stopped and the slot reusable', async () => {
  const { host, ferrets, target } = await started();
  const first = ExportResponseSchema.parse(
    (
      await host.request('POST', `/v1/relocate/${FERRET}/export`, {
        as: owner(),
        body: { offer: (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120000 })).offer },
      })
    ).json(),
  );
  await host.request('GET', `/v1/relocate/exports/${first.exportId}/chunks/0`, { as: owner() });
  ferrets.state = 'idle';
  const denied = await host.request('POST', '/v1/relocate/exports/release', {
    as: ferret('f1'),
    body: { ferretId: FERRET },
  });
  expect(denied.status).toBe(403);
  expect(String(ferrets.state)).toBe('idle');
  const released = await host.request('POST', '/v1/relocate/exports/release', {
    as: owner(),
    body: { ferretId: FERRET },
  });
  expect(released.status).toBe(200);
  expect(String(ferrets.state)).toBe('stopped');
  expect(ferrets.calls).not.toContain('resume');
  const again = await host.request('POST', `/v1/relocate/${FERRET}/export`, {
    as: owner(),
    body: { offer: (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120000 })).offer },
  });
  expect(again.status).toBe(200);
  expect(
    (
      await host.request('POST', `/v1/relocate/exports/${first.exportId}/complete`, {
        as: owner(),
        body: { to: { daemonId: target.daemonId, ferretId: 'old-import' } },
      })
    ).status,
  ).toBe(404);
  await host.stop();
});

describe('a governed device is asked its passkey on this machine before a move opens here (lead ruling 2026-12-18)', () => {
  const governed = (claimed: () => boolean) => ({
    ...deviceStanding('phone', undefined, true),
    governance: { governed: true as const, decide: () => ({ allowed: true as const, refusal: 'granted' as const }) },
    claimFreshStepUp: ((act?: string) => act === 'relocate-ferret' && claimed()) as CallStanding['claimFreshStepUp'],
  });

  test("the target's offer and the source's preflight each demand the relocate-ferret passkey, whatever the settings", async () => {
    let standing: CallStanding | undefined = governed(() => false);
    const ferrets = fakeFerrets({ state: 'idle', source: fakeSource(), folder: undefined });
    const host = await testHost({
      plugins: [relocate],
      fakes: { ferrets: ferrets.port },
      // the owner's switches are both OFF: the unlock and the per-act step-up say "no prompt"
      gate: new StandInAdmission(
        () => standing,
        () => ({ ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: false } }),
      ),
    });
    const target = await newIdentity();
    const offerOf = async () => (await openOffer(target, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer;
    try {
      const refusals = [
        await host.request('POST', '/v1/relocate/offers'),
        await host.request('POST', `/v1/relocate/${FERRET}/preflight`, { body: { offer: await offerOf() } }),
      ];
      for (const refused of refusals) {
        expect(refused.status).toBe(403);
        expect(refused.json()).toMatchObject({
          code: 'grant_step_up_required',
          demand: { capability: 'fleet', axis: 'configure', act: 'relocate-ferret' },
        });
      }
      expect(ferrets.calls).toEqual([]);
      // proved: both go on, each taking its own proof
      standing = governed(() => true);
      expect((await host.request('POST', '/v1/relocate/offers')).status).toBe(200);
      expect(
        (await host.request('POST', `/v1/relocate/${FERRET}/preflight`, { body: { offer: await offerOf() } })).status,
      ).toBe(200);
    } finally {
      await host.stop();
    }
  });

  test('a direct export without the source passkey is refused, and one preview carries its proof to one export', async () => {
    let proved = false;
    const standing: CallStanding | undefined = governed(() => proved);
    const ferrets = fakeFerrets({ state: 'idle', source: fakeSource(), folder: undefined });
    const host = await testHost({
      plugins: [relocate],
      fakes: { ferrets: ferrets.port },
      gate: new StandInAdmission(
        () => standing,
        () => ({ ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: false } }),
      ),
    });
    const target = await newIdentity();
    const offerOf = async (who: Awaited<ReturnType<typeof newIdentity>>) =>
      (await openOffer(who, { expiresAtMs: host.clock.nowMs() + 120_000 })).offer;
    const exportOf = async (offer: Awaited<ReturnType<typeof offerOf>>) =>
      await host.request('POST', `/v1/relocate/${FERRET}/export`, { body: { offer } });
    const preview = async (offer: Awaited<ReturnType<typeof offerOf>>) => {
      proved = true;
      const answer = await host.request('POST', `/v1/relocate/${FERRET}/preflight`, { body: { offer } });
      proved = false;
      return answer;
    };
    try {
      const first = await offerOf(target);
      // a valid offer, the grants, and no preview: the export asks for the passkey itself and stops nothing
      const direct = await exportOf(first);
      expect(direct.status).toBe(403);
      expect(direct.json()).toMatchObject({
        code: 'grant_step_up_required',
        demand: { capability: 'fleet', axis: 'configure', act: 'relocate-ferret' },
      });
      expect(ferrets.calls).toEqual([]);
      // a preview for ANOTHER machine's offer does not authorize this one
      expect((await preview(await offerOf(await newIdentity()))).status).toBe(200);
      expect((await exportOf(first)).status).toBe(403);
      expect(ferrets.calls).toEqual([]);
      // a forged offer is refused at the preview, before any authorization is minted
      expect((await preview({ ...first, signature: 'AAAA' })).status).toBe(400);
      expect((await exportOf(first)).status).toBe(403);
      // the preview of ONE offer does not authorize a SECOND offer from the same machine: the export is refused and the
      // ferret keeps running (nothing is stopped)
      expect((await preview(first)).status).toBe(200);
      const second = await offerOf(target);
      const swapped = await exportOf(second);
      expect(swapped.status).toBe(403);
      expect(swapped.json()).toMatchObject({ code: 'grant_step_up_required' });
      expect(ferrets.calls).toEqual([]);
      // and the swap spent nothing it did not own: the previewed offer still goes, once
      expect((await preview(first)).status).toBe(200);
      expect((await exportOf(first)).status).toBe(200);
      expect(ferrets.calls).toEqual(['stop:polite']);
      // the authorization was spent by that export: asking again, with no new preview or passkey, is refused
      expect((await exportOf(first)).status).toBe(403);
      expect(ferrets.calls).toEqual(['stop:polite']);
    } finally {
      await host.stop();
    }
  });

  test("the machine's own owner is asked nothing", async () => {
    const { host } = await started();
    expect((await host.request('POST', '/v1/relocate/offers', { as: owner() })).status).toBe(200);
    await host.stop();
  });
});

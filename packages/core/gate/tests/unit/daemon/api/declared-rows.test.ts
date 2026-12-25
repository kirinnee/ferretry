import { describe, expect, test } from 'bun:test';
import { cap, DEFAULT_GATE_CONFIG, DEFAULT_GATE_SECURITY, FULL_DEVICE_GRANTS } from '../../../../contract/index.ts';
import { ADMIN, admit, carried, declaredRoute, FERRET_TOKEN, local, WARDEN, world } from '../support.ts';
import type { ScopedRoute } from '@ferretry/kernel/contract';

/**
 * Rows Gate pins against the descriptors the SHIPPED manifests declare, not a hand-built stand-in: if a route moves
 * or its descriptor changes, these fail by naming it.
 */

const perAct = { ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_SECURITY, stepUpOnActions: true } };
const remoteWarden = { ...DEFAULT_GATE_CONFIG, warden: { remote: true } };
const ferretCall = { bearer: FERRET_TOKEN, arrival: local(true) };

describe('warden', () => {
  test('G21 POST /v1/warden/leave is warden.configure: a device steps up for it, and a remote warden is refused', async () => {
    const leave = await declaredRoute('POST /v1/warden/leave');
    expect(leave.capability).toEqual(cap('warden', 'configure'));
    expect(leave.caller).toBe('person');

    // A governed device: nothing until it unlocks; then granted, and a step-up only where per-act confirmation is on.
    const w = world();
    w.enrol('locked', FULL_DEVICE_GRANTS, false);
    w.enrol('phone');
    expect(admit(w, leave, { device: 'locked', method: 'POST' }).outcome).toBe('401 unlock_required');
    expect(admit(w, leave, { device: 'phone', method: 'POST' }).outcome).toBe('admitted');
    w.policy = perAct;
    expect(admit(w, leave, { device: 'phone', method: 'POST' }).outcome).toBe('403 grant_step_up_required');
    w.stepUps.grant({ deviceId: 'phone', appSession: 's-phone' });
    expect(admit(w, leave, { device: 'phone', method: 'POST' }).outcome).toBe('admitted');

    // Revoking the device's warden.configure grant takes it away, whatever the unlock.
    w.enrol('narrow', { ...FULL_DEVICE_GRANTS, warden: { use: true, configure: false } });
    w.policy = DEFAULT_GATE_CONFIG;
    expect(admit(w, leave, { device: 'narrow', method: 'POST' }).outcome).toBe('403 grant_device_not_granted');

    // A warden can never quiet its own or anyone's supervision. Off this host its token is not even honoured unless
    // gate.yaml says a remote warden is; once honoured it is not a person, so the route is refused all the same.
    const post = { bearer: WARDEN, method: 'POST' };
    expect(admit(world(), leave, { ...post, arrival: local() }).outcome).toBe('403 owner_only');
    expect(admit(world(), leave, { ...post, arrival: carried() }).outcome).toBe('401 unauthorized');
    expect(admit(world({ policy: remoteWarden }), leave, { ...post, arrival: carried() }).outcome).toBe(
      '403 owner_only',
    );

    // A ferret is a person's act refused; the owner at the machine is served.
    expect(admit(w, leave, { ...ferretCall, method: 'POST' }).outcome).toBe('403 owner_only');
    expect(admit(w, leave, { bearer: ADMIN, arrival: local(), method: 'POST' }).outcome).toBe('admitted');
  });
});

describe('download links', () => {
  test('G66 a ferret may list and read download links but never preview, make, copy, move, change or turn one off', async () => {
    const reads = ['GET /v1/registry-links', 'GET /v1/registry-links/:linkId'];
    const writes = [
      'POST /v1/registry-links/preview',
      'POST /v1/registry-links',
      'POST /v1/registry-links/:linkId/copy',
      'PUT /v1/registry-links/:linkId/version',
      'PATCH /v1/registry-links/:linkId',
      'DELETE /v1/registry-links/:linkId',
    ];
    const w = world();
    for (const key of reads) {
      const route = await declaredRoute(key);
      expect(route.capability).toEqual(cap('sharing', 'use'));
      expect(admit(w, route, ferretCall).outcome).toBe('admitted');
    }
    for (const key of writes) {
      const route = await declaredRoute(key);
      expect(admit(w, route, ferretCall).outcome).toBe('403 owner_only');
    }
  });
});

describe('narrowing', () => {
  /** The 5.0 spelling of every route G128a–G128i names (each is tested by the plugin that serves it). */
  const NARROWING_ROUTES = [
    'POST /v1/sign-in-rules/:id/narrow', // sign-in rule narrow
    'DELETE /v1/sign-in-rules/:id', // sign-in rule revoke
    'POST /v1/accounts/:id/sign-in-rules/revoke', // sign-in rules revoked for an account
    'DELETE /v1/copy-rules/:ruleId', // paste-rule delete
    'DELETE /v1/copy-rules/stages/:stage', // paste-rule drop
    'PUT /v1/accounts/defaults', // removing a default account
    'DELETE /v1/pair/devices/:deviceId', // device revoke
    'PATCH /v1/pair/devices/:deviceId/grants', // device grants patch
  ] as const;

  test('G127 every route G128a–G128i names is declared narrowing, so a governed device is not asked to step up again', async () => {
    const w = world({ policy: perAct });
    w.enrol('phone');
    for (const key of NARROWING_ROUTES) {
      const route = await declaredRoute(key);
      expect(route.capability?.narrowing).toBe(true);
      expect(admit(w, route, { device: 'phone', method: route.method }).outcome).toBe('admitted');
      // The same route, un-declared as narrowing, asks (so "no ask" is the declaration's doing).
      const widening = {
        ...route,
        capability: { ...route.capability, narrowing: undefined },
      } as unknown as ScopedRoute;
      expect(admit(w, widening, { device: 'phone', method: route.method }).outcome).toBe('403 grant_step_up_required');
    }
  });

  test('G127 a narrowing route still needs the grant: narrowing never asks again, it does not skip the operator', async () => {
    const route = await declaredRoute('DELETE /v1/pair/devices/:deviceId');
    const w = world({ policy: { ...perAct, grants: { ...perAct.grants, pairing: { use: false, configure: false } } } });
    w.enrol('phone');
    // The operator's switch is read after the narrowing relief, so a turned-off capability is still refused.
    const outcome = admit(w, route, { device: 'phone', method: 'DELETE' }).outcome;
    expect(outcome).toBe('403 grant_not_granted');
  });
});

describe('the --open redirect page', () => {
  test('G26 POST /v1/pair/redirect is pinned to the host: the admin bearer on a carried arrival is refused', async () => {
    const redirect = await declaredRoute('POST /v1/pair/redirect');
    expect(redirect.privilegedOnly).toBe(true);
    const w = world();
    for (const carrier of ['relay', 'tunnel', 'webrtc', 'direct'])
      expect(admit(w, redirect, { bearer: ADMIN, arrival: carried(carrier), method: 'POST' }).outcome).toBe(
        '403 forbidden',
      );
    expect(admit(w, redirect, { bearer: ADMIN, arrival: local(), method: 'POST' }).outcome).toBe('admitted');
  });
});

describe('the start doors', () => {
  test('promptsAsUse sits on exactly the doors that start a ferret (fleet.configure) and the one door that makes a password (secrets.configure)', async () => {
    const { declaredRoutes } = await import('../support.ts');
    const marked = [...(await declaredRoutes())]
      .filter(([, route]) => (route.capability as { promptsAsUse?: true } | undefined)?.promptsAsUse === true)
      .map(([key, route]) => ({ key, capability: route.capability?.capability, axis: route.capability?.axis }));
    // The board task Start is also served under its former path: one door, one descriptor.
    expect(marked.map(row => row.key).sort()).toEqual([
      'POST /v1/accounts/:id/password/generate',
      'POST /v1/board/cards/:cardId/start',
      'POST /v1/board/tasks/:taskId/start',
      'POST /v1/ferrets',
      // `fy new --auto`'s sentence before it starts: the start's own right (it reads only).
      'POST /v1/ferrets/auto-preview',
      'POST /v1/lessons/run',
      'POST /v1/lessons/scan',
      'POST /v1/pack/routing/clean-up',
    ]);
    for (const row of marked)
      expect({ capability: String(row.capability), axis: row.axis }).toEqual({
        capability: row.key === 'POST /v1/accounts/:id/password/generate' ? 'secrets' : 'fleet',
        axis: 'configure',
      });
  });
});

describe('making a password (W4-1a)', () => {
  const GENERATE = 'POST /v1/accounts/:id/password/generate';

  test('a paired owner device that is unlocked is served with per-act confirmation off, asked a passkey with it on, and never past a missing grant; a ferret is refused', async () => {
    const generate = await declaredRoute(GENERATE);
    expect(generate.capability).toEqual(cap('secrets', 'configure', { promptsAsUse: true }));
    expect(generate.caller).toBe('person');

    const w = world();
    w.enrol('locked', FULL_DEVICE_GRANTS, false);
    w.enrol('phone');
    expect(admit(w, generate, { device: 'locked', method: 'POST' }).outcome).toBe('401 unlock_required');
    // Unlocked, no proof held, per-act confirmation off (the default): admitted, as a plain use would be.
    expect(admit(w, generate, { device: 'phone', method: 'POST' }).outcome).toBe('admitted');
    // Per-act confirmation on: the passkey is asked, and a held proof serves it.
    w.policy = perAct;
    expect(admit(w, generate, { device: 'phone', method: 'POST' }).outcome).toBe('403 grant_step_up_required');
    w.stepUps.grant({ deviceId: 'phone', appSession: 's-phone' });
    expect(admit(w, generate, { device: 'phone', method: 'POST' }).outcome).toBe('admitted');

    // The grant is never waived: a device without secrets.configure is refused whatever it prompts.
    w.policy = DEFAULT_GATE_CONFIG;
    w.enrol('narrow', { ...FULL_DEVICE_GRANTS, secrets: { use: true, configure: false } });
    expect(admit(w, generate, { device: 'narrow', method: 'POST' }).outcome).toBe('403 grant_device_not_granted');

    // A device holding NO proof at all (unlock off for it, per-act confirmation off): the Gate holds the unlock to be the
    // step-up (access's `held`), so it is admitted here; with confirmation on it is asked, and a held proof serves it.
    w.enrol('bare');
    w.unlockOff.add('bare');
    expect(admit(w, generate, { device: 'bare', method: 'POST' }).outcome).toBe('admitted');
    w.policy = perAct;
    expect(admit(w, generate, { device: 'bare', method: 'POST' }).outcome).toBe('403 grant_step_up_required');
    w.policy = DEFAULT_GATE_CONFIG;

    // The owner's own gate: a ferret is refused before the body is read; the owner at the machine is served.
    expect(admit(w, generate, { ...ferretCall, method: 'POST' }).outcome).toBe('403 owner_only');
    expect(admit(w, generate, { bearer: ADMIN, arrival: local(), method: 'POST' }).outcome).toBe('admitted');
  });
});

describe('ferretry harness apps', () => {
  const APP_ROUTES = [
    'GET /v1/ferrets/:ferretId/apps/:sha256',
    'POST /v1/ferrets/:ferretId/apps/:sha256/call',
  ] as const;

  test('G-FYH-1 both app routes are fleet.use for a person: a locked device is refused, an unlocked one with the grant is served, a ferret is owner-only', async () => {
    for (const key of APP_ROUTES) {
      const route = await declaredRoute(key);
      expect(route.capability).toEqual(cap('fleet', 'use'));
      expect(route.caller).toBe('person');
      expect(route.unlockExempt).toBeUndefined();

      const w = world();
      w.enrol('locked', FULL_DEVICE_GRANTS, false);
      w.enrol('phone');
      w.enrol('without', { ...FULL_DEVICE_GRANTS, fleet: { use: false, configure: false } });
      expect(admit(w, route, { device: 'locked', method: route.method }).outcome).toBe('401 unlock_required');
      expect(admit(w, route, { device: 'phone', method: route.method }).outcome).toBe('admitted');
      expect(admit(w, route, { device: 'without', method: route.method }).outcome).toBe('403 grant_device_not_granted');
      expect(admit(w, route, { ...ferretCall, method: route.method }).outcome).toBe('403 owner_only');
      expect(admit(w, route, { bearer: WARDEN, arrival: carried(), method: route.method }).outcome).toBe(
        '401 unauthorized',
      );
      expect(admit(w, route, { bearer: ADMIN, arrival: local(), method: route.method }).outcome).toBe('admitted');
    }
  });
});

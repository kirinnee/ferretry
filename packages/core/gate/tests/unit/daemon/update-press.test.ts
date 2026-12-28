import { expect, test } from 'bun:test';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS } from '../../../contract/index.ts';
import {
  ADMIN,
  admit,
  carried,
  declaredRoute,
  declaredRoutes,
  FERRET_TOKEN,
  later,
  local,
  WARDEN,
  world,
} from './support.ts';

/**
 * "UPDATE NOW" ASKS NO PASSKEY, ALSO ON A LOCKED DEVICE (the owner, 2026-12-26: "it require passkey unlock -- very annoying"). The press
 * carries nothing and puts in only the newest official build, so the grant is enough. These rows run the REAL `GateAdmission` over the
 * route as the shipped manifest declares it: who gets in, who does not, and that a device gets nothing else by it.
 */
const PRESS = 'POST /v1/update-door';
const ASK_EACH_TIME = {
  ...DEFAULT_GATE_CONFIG,
  security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: true },
};
const CONFIGURE_OFF = {
  ...DEFAULT_GATE_CONFIG,
  grants: { ...DEFAULT_GATE_CONFIG.grants, fleet: { use: true, configure: false } },
};

test('a full device presses with no passkey: unlocked, locked, never unlocked, and with "ask again for each act" on', async () => {
  const route = await declaredRoute(PRESS);
  for (const policy of [DEFAULT_GATE_CONFIG, ASK_EACH_TIME]) {
    const w = world({ policy });
    w.enrol('open', FULL_DEVICE_GRANTS);
    // Locked, and as a browser that never made a passkey is: it holds no unlock and no proof.
    w.enrol('locked', FULL_DEVICE_GRANTS, false);
    for (const device of ['open', 'locked']) {
      const answered = admit(w, route, { device });
      expect([device, answered.outcome]).toEqual([device, 'admitted']);
      if (answered.decision.outcome === 'admitted')
        expect(answered.decision.standing.claimFreshStepUp?.() ?? false).toBe(false);
    }
  }
});

test('a locked device gets nothing else by a press: every other read and write stays locked, before and after it', async () => {
  const w = world();
  w.enrol('locked', FULL_DEVICE_GRANTS, false);
  const others = [
    'GET /v1/daemon/update',
    'POST /v1/daemon/update',
    'POST /v1/daemon/restart',
    'PATCH /v1/daemon/update/settings',
    'GET /v1/ferrets',
  ];
  const routes = await declaredRoutes();
  const locked = (): void => {
    for (const key of others) {
      const route = routes.get(key);
      if (route === undefined) throw new Error(`no manifest declares ${key}`);
      expect([key, admit(w, route, { device: 'locked' }).outcome]).toEqual([key, '401 unlock_required']);
    }
  };
  locked();
  expect(admit(w, await declaredRoute(PRESS), { device: 'locked' }).outcome).toBe('admitted');
  locked();
});

test('a press moves no unlock: what was left of the hours is what is left', async () => {
  const w = world();
  w.enrol('phone', FULL_DEVICE_GRANTS); // unlocked for an hour
  const read = await declaredRoute('GET /v1/daemon/update');
  expect(admit(w, await declaredRoute(PRESS), { device: 'phone' }).outcome).toBe('admitted');
  w.now = later(w.now, 59 * 60_000);
  expect(admit(w, read, { device: 'phone' }).outcome).toBe('admitted');
  expect(admit(w, await declaredRoute(PRESS), { device: 'phone' }).outcome).toBe('admitted');
  w.now = later(w.now, 60_000);
  expect(admit(w, read, { device: 'phone' }).outcome).toBe('401 unlock_required');
});

test('everybody else is refused: a ferret, the Warden, a worker, a device that only reads and chats, one that is not paired, and any device when the owner turned it off', async () => {
  const route = await declaredRoute(PRESS);
  const w = world();
  w.enrol('limited', LIMITED_DEVICE_GRANTS);
  w.enrolWorker('worker');
  for (const [who, options] of [
    ['a ferret', { bearer: FERRET_TOKEN, arrival: local(true) }],
    ['the Warden', { bearer: WARDEN, arrival: local(true) }],
    ['a worker', { device: 'worker' }],
    ['a limited device', { device: 'limited' }],
    ['a removed device', { device: 'removed' }],
    ['a member of a catalog', { member: 'member' }],
    ['nobody', { arrival: carried('relay') }],
  ] as const)
    expect([who, admit(w, route, options).decision.outcome]).toEqual([who, 'refused']);
  const off = world({ policy: CONFIGURE_OFF });
  off.enrol('full', FULL_DEVICE_GRANTS);
  expect(admit(off, route, { device: 'full' }).outcome).toBe('403 grant_not_granted');
  expect(admit(w, route, { bearer: ADMIN, arrival: local() }).outcome).toBe('admitted');
});

test('the security log keeps every press that reached the door, a refused one too, with the device; only a press that went through reads "an update was started"', async () => {
  const route = await declaredRoute(PRESS);
  const w = world();
  w.enrol('locked', FULL_DEVICE_GRANTS, false);
  for (const status of [202, 409]) {
    const { decision, call } = admit(w, route, { device: 'locked' });
    if (decision.outcome !== 'admitted') throw new Error('refused');
    w.gate.recorded({
      table: 'route',
      descriptor: route,
      request: call,
      params: new Map(),
      standing: decision.standing,
      status,
    } as never);
  }
  expect(w.recorded).toMatchObject([
    { event: 'update.started', actor: { kind: 'device', deviceId: 'locked' }, outcome: 'succeeded' },
    { event: 'security.changed', actor: { kind: 'device', deviceId: 'locked' }, outcome: 'refused' },
  ]);
});

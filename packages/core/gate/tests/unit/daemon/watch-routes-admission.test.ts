import { expect, test } from 'bun:test';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS, type CapabilityGrants } from '../../../contract/index.ts';
import { ADMIN, admit, carried, declaredRoute, FERRET_TOKEN, local, world } from './support.ts';

/**
 * E12 (loops): every watch route AS THE SHIPPED loops manifest declares it, through the real `GateAdmission`. A watch RUNS A
 * COMMAND as the lead, so what may START one and what may APPROVE one is a grant question, not a hope:
 *
 *  - GET / start / stop ask `fleet.use`. A --limited device can therefore START a watch, but the handler stores it WAITING unless
 *    the asker passes `mayApprove` (fleet.configure, plus terminal.use for a command or file probe): a start never runs
 *    anything for a caller who could not approve it (`loops/tests/unit/watch-routes.test.ts` proves the handler half);
 *  - start and approve both `consultsGrants`, so the handler is handed the grants it asks `mayApprove` with;
 *  - approve asks `fleet.configure` (a --limited device and one without it are refused before the body is read).
 */

const USE_ROUTES = ['GET /v1/watches/:task', 'POST /v1/watches/:task', 'POST /v1/watches/:task/stop'] as const;
const CONSULTS = ['POST /v1/watches/:task', 'POST /v1/watches/:task/approve'] as const;
const APPROVE = 'POST /v1/watches/:task/approve';

const NO_FLEET_USE: CapabilityGrants = {
  ...FULL_DEVICE_GRANTS,
  fleet: { use: false, configure: false },
} as CapabilityGrants;
const FLEET_USE_ONLY: CapabilityGrants = {
  ...LIMITED_DEVICE_GRANTS,
  fleet: { use: true, configure: false },
} as CapabilityGrants;

for (const key of CONSULTS)
  test(`e12 ${key} is handed the caller's grants (consultsGrants), so the handler can ask mayApprove`, async () => {
    expect((await declaredRoute(key)).consultsGrants).toBe(true);
  });

for (const key of USE_ROUTES) {
  test(`e12 ${key} asks fleet.use: a device narrowed off it is refused before the body is read; a --limited device is served`, async () => {
    const route = await declaredRoute(key);
    expect(route.capability).toMatchObject({ capability: 'fleet', axis: 'use' });
    const w = world();
    w.enrol('narrowed', NO_FLEET_USE);
    w.enrol('full', FULL_DEVICE_GRANTS);
    w.enrol('limited', FLEET_USE_ONLY);
    w.enrol('limited-pair', LIMITED_DEVICE_GRANTS);
    const refused = admit(w, route, { device: 'narrowed' });
    expect(refused.outcome).toBe('403 grant_device_not_granted');
    expect(refused.call.bodyRead()).toBe(false);
    expect(admit(w, route, { device: 'narrowed', clientAddress: '127.0.0.1' }).outcome).toBe(
      '403 grant_device_not_granted',
    );
    expect(admit(w, route, { device: 'full' }).outcome).toBe('admitted');
    expect(admit(w, route, { device: 'limited' }).outcome).toBe('admitted');
    expect(admit(w, route, { device: 'limited-pair' }).outcome).toBe('admitted');
  });

  test(`e12 ${key} is never refused to the owner's loopback admin token, and over a relay it is remote`, async () => {
    const route = await declaredRoute(key);
    const w = world();
    expect(admit(w, route, { bearer: ADMIN, arrival: local() }).outcome).toBe('admitted');
    const relayed = admit(w, route, { bearer: ADMIN, arrival: carried('relay') });
    expect(relayed.outcome).toBe('admitted');
    if (relayed.decision.outcome !== 'admitted') throw new Error('unreachable: asserted admitted above');
    expect(relayed.decision.standing.presentation).toMatchObject({ local: false });
  });
}

test('e12 a watch route gives a --limited device its use of the fleet and the grants the handler judges it by', async () => {
  const route = await declaredRoute('POST /v1/watches/:task');
  const w = world();
  w.enrol('limited-pair', LIMITED_DEVICE_GRANTS);
  const got = admit(w, route, { device: 'limited-pair' });
  if (got.decision.outcome !== 'admitted') throw new Error('a --limited device may start a (waiting) watch');
  // The handler's ONLY way to tell a device that holds fleet.configure and terminal.use from one that does not.
  const governance = got.decision.standing.governance;
  expect(governance?.governed).toBe(true);
  expect(governance?.decide({ capability: 'fleet', axis: 'configure' } as never).allowed).toBe(false);
  expect(governance?.decide({ capability: 'terminal', axis: 'use' } as never).allowed).toBe(false);
});

test(`e12 ${APPROVE} asks fleet.configure: a device without it (a --limited one included) is refused before the body is read`, async () => {
  const route = await declaredRoute(APPROVE);
  expect(route.capability).toMatchObject({ capability: 'fleet', axis: 'configure' });
  expect(route.caller).toBe('person');
  const w = world();
  w.enrol('narrowed', NO_FLEET_USE);
  w.enrol('limited', FLEET_USE_ONLY);
  w.enrol('limited-pair', LIMITED_DEVICE_GRANTS);
  w.enrol('full', FULL_DEVICE_GRANTS);
  for (const device of ['narrowed', 'limited', 'limited-pair']) {
    const refused = admit(w, route, { device });
    expect(refused.outcome).toBe('403 grant_device_not_granted');
    expect(refused.call.bodyRead()).toBe(false);
  }
  expect(admit(w, route, { device: 'full' }).outcome).toBe('admitted');
});

test(`e12 ${APPROVE} asks the live step-up of a locked device, and the admin token over a relay is remote`, async () => {
  const route = await declaredRoute(APPROVE);
  const w = world();
  w.enrol('locked', FULL_DEVICE_GRANTS, false);
  expect(admit(w, route, { device: 'locked' }).outcome).not.toBe('admitted');
  expect(admit(w, route, { bearer: ADMIN, arrival: local() }).outcome).toBe('admitted');
  expect(admit(w, route, { bearer: ADMIN, arrival: carried('relay') }).outcome).toBe('403 grant_step_up_required');
});

test('e12 a ferret credential reaches start and stop (it is a ferret, ungoverned) and never approve (a person only)', async () => {
  const w = world();
  for (const key of USE_ROUTES) {
    const route = await declaredRoute(key);
    expect(route.caller).toBe('any');
    expect(admit(w, route, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome).toBe('admitted');
  }
  const approve = await declaredRoute(APPROVE);
  expect(admit(w, approve, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome).not.toBe('admitted');
});

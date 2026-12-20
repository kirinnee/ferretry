import { expect, test } from 'bun:test';
import { cap, FULL_DEVICE_GRANTS, STEP_UP_ACTS } from '../../../../contract/index.ts';
import { admit, descriptor, FERRET_TOKEN, local, world } from '../support.ts';

/**
 * The route the just-in-time grant's yes is declared as (`packages/plugins/accounts`: caller person, `secrets.use` with the
 * `approve-sign-in-grant` act), judged by the REAL admission: the grant's own tests hand its handler a derived context, so
 * what Gate really derives for these callers is pinned here.
 */
const answer = descriptor({
  method: 'POST',
  path: '/v1/sign-in-grants/:ask/answer',
  caller: 'person',
  capability: cap('secrets', 'use', { act: STEP_UP_ACTS.approveSignInGrant }),
});

test('a governed, unlocked device is admitted with NO approve-sign-in-grant proof to claim, so the route can ask for it', () => {
  const w = world();
  w.enrol('d1', FULL_DEVICE_GRANTS, true);
  const { decision } = admit(w, answer, { device: 'd1' });
  if (decision.outcome !== 'admitted') throw new Error('Gate refused the device before the handler');
  expect(decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.approveSignInGrant)).toBe(false);
  // the unlock buys no other act's proof either, and a proof for another act never buys this one
  expect(decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.approveConnector)).toBe(false);
});

test('a ferret presenting its REAL credential from its own pane is refused as an agent', () => {
  const w = world();
  expect(admit(w, answer, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome).toBe('403 owner_only');
});

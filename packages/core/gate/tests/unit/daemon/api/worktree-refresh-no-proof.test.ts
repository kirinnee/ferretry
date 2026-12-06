import { describe, expect, test } from 'bun:test';
import { DEFAULT_GATE_CONFIG, DEFAULT_GATE_SECURITY } from '../../../../contract/index.ts';
import { admit, declaredRoute, world } from '../support.ts';

/**
 * The project page's "ferrets working" count re-reads `GET /v1/worktrees/repo` (plain, no `full`) whenever a ferret changes
 * state. From a PAIRED, governed device holding the default grants that read must admit with no step-up prompt and spend
 * no proof, under the default policy and under the strictest one (a passkey every act, single-use). The handler half
 * (an in-scope plain read claims nothing) is `core/ferrets/tests/unit/daemon/runtime/mounts/repo-list-gate.test.ts`.
 */

const SUBJECT = { deviceId: 'phone', appSession: 's-phone' };
const POLICIES = {
  'the default policy (unlock, no per-act step-up)': DEFAULT_GATE_CONFIG,
  'a passkey for every act, single-use': {
    ...DEFAULT_GATE_CONFIG,
    security: { ...DEFAULT_GATE_SECURITY, stepUpOnActions: true, stepUpWindowMinutes: 0 },
  },
};

describe('the ferrets-working refresh from a paired device holding the default grants', () => {
  for (const [name, policy] of Object.entries(POLICIES)) {
    test(`${name}: admitted, no step-up asked, the held proof stays unspent`, async () => {
      const w = world({ policy });
      w.enrol('phone');
      w.stepUps.grant(SUBJECT);
      const route = await declaredRoute('GET /v1/worktrees/repo');
      const read = admit(w, route, { device: 'phone', path: '/v1/worktrees/repo' });
      expect(read.outcome).toBe('admitted');
      expect(w.stepUps.held(SUBJECT)).toBe(true);
      // Repeating it (a burst of ferret state changes) neither asks nor spends.
      expect(admit(w, route, { device: 'phone', path: '/v1/worktrees/repo' }).outcome).toBe('admitted');
      expect(w.stepUps.held(SUBJECT)).toBe(true);
    });
  }

  test('with no proof held at all it still admits: the read never asks for one', async () => {
    const w = world({ policy: POLICIES['a passkey for every act, single-use'] });
    w.enrol('phone');
    const route = await declaredRoute('GET /v1/worktrees/repo');
    expect(admit(w, route, { device: 'phone', path: '/v1/worktrees/repo' }).outcome).toBe('admitted');
  });
});

describe('control: the same device and proof DO spend on a configure route, so the assertions above can fail', () => {
  test('POST /v1/worktrees/move under a passkey-every-act policy consumes the held proof', async () => {
    const w = world({ policy: POLICIES['a passkey for every act, single-use'] });
    w.enrol('phone');
    w.stepUps.grant(SUBJECT);
    const route = await declaredRoute('POST /v1/worktrees/move');
    expect(admit(w, route, { device: 'phone', method: 'POST', path: '/v1/worktrees/move' }).outcome).toBe('admitted');
    expect(w.stepUps.held(SUBJECT)).toBe(false);
  });
});

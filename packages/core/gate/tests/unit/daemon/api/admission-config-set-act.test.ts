/**
 * THE ONE ACT FOR A LIST OF HELD CHANGES (`GateAdmission.openConfigSetAct`, one approval): who may open it and what it asks.
 * The real passkey ceremonies of the same act are `integration/daemon/confirm-set-passkey.test.ts`; this pins the judgement
 * itself, with the real admission and standings: no standing claims nothing, a ferret or the Warden is refused, somebody at
 * the machine opens it with no touch, and a governed device is asked for a proof bound to exactly the subject named.
 */
import { describe, expect, test } from 'bun:test';
import { cap, DEFAULT_GATE_CONFIG, DEFAULT_GATE_SECURITY, FULL_DEVICE_GRANTS } from '../../../../contract/index.ts';
import { ADMIN, admit, descriptor, FERRET_TOKEN, local, world } from '../support.ts';

const route = descriptor({
  method: 'POST',
  path: '/v1/config/confirm-set',
  caller: 'person',
  capability: cap('fleet', 'configure'),
});
const SUBJECT = 'confirm-set:v1:abc';
const bodyOf = (response: { readonly body: unknown }) => JSON.parse(String(response.body)) as Record<string, any>;

describe('who may open the one act for a list', () => {
  test('a call with no standing is refused, and nothing is claimed', () => {
    const w = world();
    const opened = w.gate.openConfigSetAct({ subject: SUBJECT, actor: 'owner' as never, standing: undefined });
    expect(opened.allowed).toBe(false);
    if (!opened.allowed) expect(opened.response.status).toBe(403);
  });

  test('an agent actor is refused: the owner confirms, never a ferret or the Warden', () => {
    const w = world();
    const { decision } = admit(w, route, { bearer: ADMIN, arrival: local() });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    for (const actor of ['ferret', 'warden'] as const) {
      const opened = w.gate.openConfigSetAct({ subject: SUBJECT, actor, standing: decision.standing });
      expect(opened.allowed).toBe(false);
    }
  });

  test('a call carrying a ferret credential is refused even when it names another actor', () => {
    const w = world();
    const open = descriptor({ ...route, caller: 'any', capability: undefined });
    const { decision } = admit(w, open, { bearer: FERRET_TOKEN, arrival: local(true) });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    const opened = w.gate.openConfigSetAct({ subject: SUBJECT, actor: 'owner' as never, standing: decision.standing });
    expect(opened.allowed).toBe(false);
  });

  test('somebody at the machine opens it with no touch, and ends it', () => {
    const w = world();
    const { decision } = admit(w, route, { bearer: ADMIN, arrival: local() });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    const opened = w.gate.openConfigSetAct({ subject: SUBJECT, actor: decision.actor, standing: decision.standing });
    expect(opened.allowed).toBe(true);
    if (opened.allowed) expect(() => opened.end()).not.toThrow();
  });

  test('a governed device with the passkey for each act turned on is asked for a proof of exactly this subject', () => {
    const w = world({
      policy: { ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_SECURITY, stepUpOnActions: true } },
    });
    w.enrol('phone', FULL_DEVICE_GRANTS, true);
    // The door itself asks for nothing here: the list's act is what asks, so the device is admitted and then judged by it.
    const door = descriptor({
      method: 'POST',
      path: '/v1/config/confirm-set',
      caller: 'person',
      minimum: 'authenticated',
      consultsGrants: true,
    });
    const { decision } = admit(w, door, { device: 'phone', method: 'POST' });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    const opened = w.gate.openConfigSetAct({ subject: SUBJECT, actor: decision.actor, standing: decision.standing });
    expect(opened.allowed).toBe(false);
    if (opened.allowed) return;
    expect(opened.response.status).toBe(403);
    expect(bodyOf(opened.response).code).toBe('grant_step_up_required');
    expect(bodyOf(opened.response).demand.subject).toBe(SUBJECT);
  });
});

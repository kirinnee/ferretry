/**
 * The restart that belongs to a plugin switch: one restart, by the copy of the app that proved the switch's passkey, within
 * five minutes. Whatever else was proved, or proved elsewhere, buys no restart.
 */
import { describe, expect, test } from 'bun:test';
import type { CallStanding, ConfigAccessJudgement } from '@ferretry/kernel/contract';
import { RESTART_FOLLOWS_MS } from '../../../../daemon/lib/step-up/restart-follow-up.ts';
import { ADMIN, admit, fleetConfigure, later, local, type RequestOptions, type World, world } from '../support.ts';

const PHONE = { deviceId: 'phone', appSession: 's-phone' };

function setup(): World {
  const w = world();
  w.enrol('phone');
  w.enrol('laptop');
  return w;
}
function standingOf(w: World, options: RequestOptions = { device: 'phone' }): CallStanding {
  const { decision, outcome } = admit(w, fleetConfigure, options);
  if (decision.outcome !== 'admitted') throw new Error(`expected admitted, got ${outcome}`);
  return decision.standing;
}
const judge = (w: World, act: ConfigAccessJudgement['act'], path = 'plugins.yaml', standing = standingOf(w)) =>
  w.gate.judgeConfigAccess({ plugin: 'kernel', path, act, actor: 'owner-viewer', standing } as ConfigAccessJudgement);
/** The switch as its route does it: the writer claims the passkey only when the edit loosens. */
const switchWithPasskey = (w: World, path?: string): boolean | undefined => {
  w.stepUps.grant(PHONE);
  const verdict = judge(w, 'write', path);
  return verdict.allowed ? verdict.claimLoosening?.() : undefined;
};
const mayRestart = (w: World, options?: RequestOptions): boolean | undefined =>
  standingOf(w, options).claimRestartFollowUp?.();

describe('the restart that belongs to a plugin switch', () => {
  test('rides on the passkey of the switch, once', () => {
    const w = setup();
    expect(mayRestart(w)).toBe(false);
    expect(switchWithPasskey(w)).toBe(true);
    expect(mayRestart(w)).toBe(true);
    expect(mayRestart(w)).toBe(false);
  });

  test('two requests admitted together share one restart', () => {
    const w = setup();
    switchWithPasskey(w);
    const [first, second] = [standingOf(w), standingOf(w)];
    expect([first.claimRestartFollowUp?.(), second.claimRestartFollowUp?.()]).toEqual([true, false]);
  });

  test('rides on the Confirm of what waited in plugins.yaml too', () => {
    const w = setup();
    expect(judge(w, 'confirm').allowed).toBe(false);
    expect(mayRestart(w)).toBe(false);
    w.stepUps.grant(PHONE);
    expect(judge(w, 'confirm').allowed).toBe(true);
    expect(mayRestart(w)).toBe(true);
  });

  test('ends after five minutes', () => {
    const w = setup();
    switchWithPasskey(w);
    w.now = later(w.now, RESTART_FOLLOWS_MS);
    expect(mayRestart(w)).toBe(false);
    // A later switch opens its own, and the one that ran out is gone.
    switchWithPasskey(w);
    w.now = later(w.now, RESTART_FOLLOWS_MS - 1);
    expect(mayRestart(w)).toBe(true);
  });

  test('is of this copy of the app only: not another device, not another page of the same one', () => {
    const w = setup();
    switchWithPasskey(w);
    expect(mayRestart(w, { device: 'laptop' })).toBe(false);
    expect(mayRestart(w, { device: 'phone', appSession: 'another-page' })).toBe(false);
    expect(mayRestart(w)).toBe(true);
  });

  test('a switch that took no passkey, another file, a reading and a discard buy none', () => {
    const w = setup();
    const unproved = judge(w, 'write');
    expect(unproved.allowed && unproved.claimLoosening?.()).toBe(false);
    expect(switchWithPasskey(w, 'fleet.yaml')).toBe(true);
    expect(judge(w, 'read').allowed).toBe(true);
    expect(judge(w, 'discard').allowed).toBe(true);
    expect(mayRestart(w)).toBe(false);
  });

  test('the machine itself needs none and is given none', () => {
    const w = setup();
    const admin = { bearer: ADMIN, arrival: local() };
    const verdict = judge(w, 'write', 'plugins.yaml', standingOf(w, admin));
    expect(verdict).toEqual({ allowed: true, mayLoosen: true });
    expect(mayRestart(w, admin)).toBe(false);
  });
});

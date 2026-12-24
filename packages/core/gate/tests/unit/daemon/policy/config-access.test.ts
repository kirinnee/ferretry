import { describe, expect, test } from 'bun:test';
import type { Actor, CallStanding, ConfigAccessJudgement, ConfigAct } from '@ferretry/kernel/contract';
import { FULL_DEVICE_GRANTS, STEP_UP_ACTS } from '../../../../contract/index.ts';
import { CLIENT_HEADER, SESSION_ID_HEADER } from '../../../../daemon/lib/api/admission.ts';
import { judgeConfigAccess } from '../../../../daemon/lib/policy/config-access.ts';
import { ADMIN, admit, carried, descriptor, FERRET, FERRET_TOKEN, local, type World, world } from '../support.ts';

/** The kernel's config routes ask the fleet's `use` at the boundary, so the standing carries the grants. */
const route = descriptor({ capability: { capability: 'fleet', axis: 'use' } as never });
const subjectOf = (id: string) => ({ deviceId: id, appSession: `s-${id}` });
const atMachine = { bearer: ADMIN, arrival: local(), headers: { [CLIENT_HEADER]: 'cli' } };

/** A route that only consults the grants, so the judge's own second wall is reached (the boundary would refuse first). */
const consulting = descriptor({ consultsGrants: true });

function standingOf(w: World, options: Parameters<typeof admit>[2] = {}, routeOf: typeof route = route): CallStanding {
  const { decision, outcome } = admit(w, routeOf, options);
  if (decision.outcome !== 'admitted') throw new Error(`expected admitted, got ${outcome}`);
  return decision.standing;
}

const ask = (
  act: ConfigAct,
  actor: Actor,
  standing: CallStanding | undefined,
  path = 'machine.yaml',
): ConfigAccessJudgement => ({ plugin: 'runtimes', path, act, actor, ...(standing === undefined ? {} : { standing }) });

const claimOf = (verdict: ReturnType<typeof judgeConfigAccess>): (() => boolean) => {
  if (!verdict.allowed || verdict.claimLoosening === undefined)
    throw new Error('expected a claim for a governed caller');
  return verdict.claimLoosening;
};

const refusedWith = (
  verdict: ReturnType<typeof judgeConfigAccess>,
): { status: number; body: Record<string, unknown> } => {
  if (verdict.allowed) throw new Error('expected a refusal');
  return { status: verdict.response.status, body: JSON.parse(verdict.response.body) as Record<string, unknown> };
};

describe('R-0072 reading a file asks the FILE’s capability on `use`', () => {
  test('the owner at the machine reads; a device with the grant reads', () => {
    const w = world();
    expect(judgeConfigAccess(ask('read', 'owner-tools', standingOf(w, atMachine))).allowed).toBe(true);
    w.enrol('phone');
    expect(judgeConfigAccess(ask('read', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
  });

  test('a device the owner kept off the file’s capability is refused 403 with the grant code, naming the file', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, warden: { use: false, configure: false } });
    const warden = refusedWith(
      judgeConfigAccess(ask('read', 'owner-viewer', standingOf(w, { device: 'phone' }), 'warden.yaml')),
    );
    expect(warden.status).toBe(403);
    expect(String(warden.body.error)).toContain('warden.yaml');
    expect(String(warden.body.code)).toStartWith('grant_');
    // the fleet's files are the fleet's question, not the warden's
    expect(judgeConfigAccess(ask('read', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
  });

  test('no standing at all is refused (undetermined fails closed)', () => {
    expect(refusedWith(judgeConfigAccess(ask('read', 'owner-tools', undefined))).status).toBe(403);
  });
});

describe('R-0419 writing a file asks `configure`, then the fleet’s `use`, and says whether this call may loosen', () => {
  test('browsers.yaml additionally requires Browser configure for writes and confirms from carried devices', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, browser: { use: false, configure: false } });
    for (const act of ['write', 'confirm'] as const) {
      const verdict = judgeConfigAccess(ask(act, 'owner-viewer', standingOf(w, { device: 'phone' }), 'browsers.yaml'));
      expect(refusedWith(verdict).status).toBe(403);
    }
  });

  test('Browser configure never replaces the existing Fleet grant, and loopback stays ungoverned', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } });
    expect(
      refusedWith(judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }), 'browsers.yaml')))
        .status,
    ).toBe(403);
    expect(judgeConfigAccess(ask('write', 'owner-tools', standingOf(w, atMachine), 'browsers.yaml'))).toEqual({
      allowed: true,
      mayLoosen: true,
    });
  });

  test('a device without Fleet configure may write or remove no item a profile is made of, passkey or not', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } });
    w.stepUps.grant(subjectOf('phone'));
    for (const path of [
      'claude-code/settings/mine.yaml',
      'codex/settings/mine.yaml',
      'claude-code/hooks/mine.yaml',
      'codex/hooks/mine.yaml',
      'mcp/mine.yaml',
    ])
      for (const act of ['write', 'confirm', 'discard'] as const) {
        const refused = refusedWith(
          judgeConfigAccess(ask(act, 'owner-viewer', standingOf(w, { device: 'phone' }), path)),
        );
        expect([path, act, refused.status, refused.body.code]).toEqual([path, act, 403, 'grant_device_not_granted']);
      }
  });

  test('Browser configure permits the proposal but a loosening still needs the owner’s fresh proof', () => {
    const w = world();
    w.enrol('phone');
    const verdict = judgeConfigAccess(
      ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }), 'browsers.yaml'),
    );
    expect(verdict.allowed && verdict.mayLoosen).toBe(false);
    expect(claimOf(verdict)()).toBe(false);
  });
  test('the owner at the machine may loosen in this same act, with no proof to spend', () => {
    const w = world();
    const verdict = judgeConfigAccess(ask('write', 'owner-tools', standingOf(w, atMachine)));
    expect(verdict).toEqual({ allowed: true, mayLoosen: true });
  });

  test('a device with the grant but no passkey proved for the act may write, and its claim to loosen is refused', () => {
    const w = world();
    w.enrol('phone');
    const verdict = judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' })));
    expect(verdict.allowed && verdict.mayLoosen).toBe(false);
    expect(claimOf(verdict)()).toBe(false);
  });

  test('R-0419 G126 a device with a fresh passkey loosens by CLAIMING the proof, once (one proof, one loosening)', () => {
    const w = world();
    w.enrol('phone');
    w.stepUps.grant(subjectOf('phone'));
    const standing = standingOf(w, { device: 'phone' });
    const verdict = judgeConfigAccess(ask('write', 'owner-viewer', standing));
    // the admission snapshot is not what admits a loosening: the claim is
    expect(verdict.allowed && verdict.mayLoosen).toBe(false);
    const claim = claimOf(verdict);
    expect(claim()).toBe(true);
    expect(claim()).toBe(false);
    expect(claimOf(judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }))))()).toBe(false);
  });

  test('R-0419 G126 two writes admitted on ONE proof: exactly one of them loosens', () => {
    const w = world();
    w.enrol('phone');
    w.stepUps.grant(subjectOf('phone'));
    const first = claimOf(judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }))));
    const second = claimOf(judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }))));
    expect([first(), second()].filter(Boolean)).toHaveLength(1);
  });

  test('R-0419 G126 a write that does not loosen never asks, so it leaves the proof for a later act', () => {
    const w = world();
    w.enrol('phone');
    w.stepUps.grant(subjectOf('phone'));
    claimOf(judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }))));
    expect(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
  });

  test('a device without the file’s `configure` is refused, for warden.yaml by the warden capability', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } });
    const fleet = refusedWith(judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }))));
    expect(fleet.status).toBe(403);
    expect(String(fleet.body.error)).toContain('machine.yaml');
    // warden.yaml asks the warden capability, which this device holds
    expect(
      judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }), 'warden.yaml')).allowed,
    ).toBe(true);
  });

  test('a device the owner kept off the fleet’s `use` may change no file, warden.yaml included', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: false, configure: false } });
    const refusal = refusedWith(
      judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' }, consulting), 'warden.yaml')),
    );
    expect(refusal.status).toBe(403);
    expect(String(refusal.body.error)).toContain('agent fleet');
  });

  test('a ferret, a warden and a call that mislabels its actor are refused `owner_only`', () => {
    const w = world();
    const ferret = standingOf(w, { bearer: FERRET_TOKEN, arrival: local(true) });
    expect(refusedWith(judgeConfigAccess(ask('write', 'ferret', ferret))).body.code).toBe('owner_only');
    expect(refusedWith(judgeConfigAccess(ask('write', 'owner-tools', ferret))).body.code).toBe('owner_only');
    const named = standingOf(w, { bearer: ADMIN, arrival: local(), headers: { [SESSION_ID_HEADER]: FERRET } });
    expect(refusedWith(judgeConfigAccess(ask('write', 'owner-tools', named))).body.code).toBe('owner_only');
    expect(refusedWith(judgeConfigAccess(ask('write', 'warden', standingOf(w, atMachine)))).body.code).toBe(
      'owner_only',
    );
  });

  test('the admin token relayed from off the host is governed: no loosening without a proof', () => {
    const w = world();
    const verdict = judgeConfigAccess(
      ask(
        'write',
        'owner-tools',
        standingOf(w, { bearer: ADMIN, arrival: carried(), headers: { [CLIENT_HEADER]: 'cli' } }),
      ),
    );
    expect(verdict.allowed && verdict.mayLoosen).not.toBe(true);
  });
});

describe('R-0274 confirming a held edit is the owner’s act, with today’s step-up rule', () => {
  test('the owner at the machine confirms with nothing to spend', () => {
    const w = world();
    expect(judgeConfigAccess(ask('confirm', 'owner-tools', standingOf(w, atMachine)))).toEqual({ allowed: true });
  });

  test('a governed device needs a passkey proved for THIS act (`loosen-config`): asked for it, then claimed', () => {
    const w = world();
    w.enrol('phone');
    const without = refusedWith(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }))));
    expect(without.status).toBe(403);
    expect(without.body.code).toBe('grant_step_up_required');
    expect(without.body.demand).toEqual({ capability: 'fleet', axis: 'configure', act: STEP_UP_ACTS.loosenConfig });
    w.stepUps.grant(subjectOf('phone'));
    expect(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
    // the judge TOOK the proof: nothing is left for a second confirm
    expect(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(false);
  });

  test('R-0274 G126 a confirm and a loosening write admitted on ONE proof: exactly one takes it', () => {
    const w = world();
    w.enrol('phone');
    w.stepUps.grant(subjectOf('phone'));
    const write = judgeConfigAccess(ask('write', 'owner-viewer', standingOf(w, { device: 'phone' })));
    const confirm = judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' })));
    expect(confirm.allowed).toBe(true);
    expect(claimOf(write)()).toBe(false);
  });

  test('a ferret never confirms, and a device without `configure` for the file may not', () => {
    const w = world();
    const ferret = standingOf(w, { bearer: FERRET_TOKEN, arrival: local(true) });
    expect(refusedWith(judgeConfigAccess(ask('confirm', 'ferret', ferret))).body.code).toBe('forbidden');
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } });
    w.stepUps.grant(subjectOf('phone'));
    expect(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(false);
  });
});

describe('discarding a held edit is the owner’s act and needs no passkey: it only tightens', () => {
  test('the owner at the machine discards with nothing to spend', () => {
    const w = world();
    expect(judgeConfigAccess(ask('discard', 'owner-tools', standingOf(w, atMachine)))).toEqual({ allowed: true });
  });

  test('a governed device with the grants discards WITHOUT a passkey, and spends none it holds', () => {
    const w = world();
    w.enrol('phone');
    expect(judgeConfigAccess(ask('discard', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
    // the proof stays for the act that needs it
    w.stepUps.grant(subjectOf('phone'));
    expect(judgeConfigAccess(ask('discard', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
    expect(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(true);
  });

  test('a ferret, a warden and a call that mislabels its actor never discard', () => {
    const w = world();
    const ferret = standingOf(w, { bearer: FERRET_TOKEN, arrival: local(true) });
    const refused = refusedWith(judgeConfigAccess(ask('discard', 'ferret', ferret)));
    expect(refused.status).toBe(403);
    expect(String(refused.body.error)).toContain('cannot discard');
    expect(refusedWith(judgeConfigAccess(ask('discard', 'owner-tools', ferret))).status).toBe(403);
    expect(refusedWith(judgeConfigAccess(ask('discard', 'warden', ferret))).status).toBe(403);
  });

  test('a device without `configure` for the file, or kept off the fleet, may not discard', () => {
    const w = world();
    w.enrol('phone', { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } });
    expect(judgeConfigAccess(ask('discard', 'owner-viewer', standingOf(w, { device: 'phone' }))).allowed).toBe(false);
  });

  test('no standing, no discard', () => {
    expect(judgeConfigAccess(ask('discard', 'owner-tools', undefined)).allowed).toBe(false);
  });

  test('the host may discard a default account the host itself could never confirm', () => {
    const w = world();
    expect(judgeConfigAccess(ask('discard', 'owner-tools', standingOf(w, atMachine), 'accounts.yaml')).allowed).toBe(
      true,
    );
  });
});

describe('W0-9 an account default is a lasting act: the machine’s admin token cannot put one into effect', () => {
  const file = 'accounts.yaml';

  test('a write from the host is allowed but never loosens, and no claim is offered, so an added line is held', () => {
    const w = world();
    expect(judgeConfigAccess(ask('write', 'owner-tools', standingOf(w, atMachine), file))).toEqual({
      allowed: true,
      mayLoosen: false,
    });
    // every other file stays as it was: the host loosens
    expect(judgeConfigAccess(ask('write', 'owner-tools', standingOf(w, atMachine)))).toEqual({
      allowed: true,
      mayLoosen: true,
    });
  });

  test('a confirm from the host is refused in words saying to use the app; a paired device still needs its passkey', () => {
    const w = world();
    const host = refusedWith(judgeConfigAccess(ask('confirm', 'owner-tools', standingOf(w, atMachine), file)));
    expect(host.status).toBe(403);
    expect(String(host.body.error)).toContain('paired device');
    w.enrol('phone');
    const without = refusedWith(
      judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }), file)),
    );
    expect(without.body.code).toBe('grant_step_up_required');
    w.stepUps.grant(subjectOf('phone'));
    expect(judgeConfigAccess(ask('confirm', 'owner-viewer', standingOf(w, { device: 'phone' }), file)).allowed).toBe(
      true,
    );
  });
});

import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_SECURITY_SETTINGS,
  STEP_UP_ACTS_ALWAYS_ASK,
  STEP_UP_ACTS_EVERY_CALLER,
} from '@ferretry/core-gate/contract';
import { stepUpRoutes } from '../../../../daemon/lib/routes/step-up.ts';
import {
  ChallengeLedger,
  type PasskeyStore,
  type PasskeyVerifierPort,
  type SpentProofStepUpAct,
  StepUpRegistry,
  StepUpService,
  type StoredPasskey,
} from '../../../../daemon/lib/step-up/index.ts';
import { STEP_UP_ACTS, stepUpRidesMinute } from '../../../../daemon/lib/wire.ts';
import { respond } from '../../../support/daemon/call.ts';

/**
 * THE WALK THROUGH THE REAL ROUTE, FOR EVERY ACT (owner order 2026-12-28, point 170): one passkey, then the act with its subject
 * inside the minute. Each act every caller must prove either RIDES (the minute's yes buys the proof bound to that subject, spent once)
 * or STANDS on the always-ask list (the route refuses with its own word). There is no third kind. The walk presses; it does not read.
 */
const T0 = Date.parse('2026-12-28T19:00:00.000Z');
const ORIGIN = 'https://app.example.test';
const phoneId = `fy_device_id_${'d'.repeat(22)}`;
const phone = { deviceId: phoneId, appSession: 'app-one' } as const;
const hex = (n: number) => 'a'.repeat(n);

/** One valid subject for each act every caller must prove. */
const SUBJECTS: Readonly<Record<(typeof STEP_UP_ACTS_EVERY_CALLER)[number], string>> = {
  [STEP_UP_ACTS.revealValue]: `rv_${hex(24)}`,
  [STEP_UP_ACTS.exportAccounts]: `ax_${hex(64)}_${hex(24)}`,
  [STEP_UP_ACTS.addTwoFactorKey]: `st_${hex(24)}`,
  [STEP_UP_ACTS.approveSignInRule]: `srs_${hex(24)}`,
  [STEP_UP_ACTS.approvePasteRule]: `prs_${hex(24)}`,
  [STEP_UP_ACTS.allowProfileTargets]: `prs_${hex(24)}`,
  [STEP_UP_ACTS.approvePlugin]: `some-plugin@${hex(64)}`,
  [STEP_UP_ACTS.approveAccountDefault]: `ad_${hex(64)}`,
  [STEP_UP_ACTS.publishCode]: `pcp_${hex(24)}`,
  [STEP_UP_ACTS.approveWorkerProxy]: `wp_${hex(64)}:worker`,
  [STEP_UP_ACTS.importAccounts]: `imp_${hex(64)}`,
  [STEP_UP_ACTS.copyAccounts]: `cpa_${hex(64)}`,
};

const stored: StoredPasskey = {
  credentialId: 'AQIDBA',
  deviceId: phoneId,
  algorithm: -7,
  publicKeySpki: Buffer.from([9, 9, 9, 9]).toString('base64url'),
  signCount: 1,
  origin: ORIGIN,
  createdAt: '2026-12-28T18:00:00.000Z',
};
const store: PasskeyStore = {
  list: async id => (id === phoneId ? [stored] : []),
  holder: async id => (id === stored.credentialId ? phoneId : undefined),
  add: async () => undefined,
  updateSignCount: async () => true,
  forgetDevice: async () => undefined,
};
const signs = { count: 100 };
const nextSign = (): number => {
  signs.count += 1;
  return signs.count;
};
const verifier: PasskeyVerifierPort = {
  verifyRegistration: async () => ({ ok: false, reason: 'unused' }),
  verifyAssertion: async () => ({ ok: true, signCount: nextSign(), origin: ORIGIN }),
};

function machine() {
  const clock = { now: T0 };
  const registry = new StepUpRegistry({ nowMs: () => clock.now }, () => DEFAULT_SECURITY_SETTINGS.stepUpWindowMinutes);
  registry.open(phone);
  const service = new StepUpService({
    store,
    verifier,
    registry,
    challenges: new ChallengeLedger(),
    random: { bytes: length => new Uint8Array(length).fill(7) },
    clock: { nowMs: () => clock.now },
    devices: { device: async () => ({ name: 'Phone', createdAt: '2026-12-28T18:00:00.000Z' }) },
    allowedOrigins: () => [ORIGIN],
    relyingPartyName: 'Ferretry',
    machineName: 'studio',
    settings: () => DEFAULT_SECURITY_SETTINGS,
    audit: { record: async () => undefined },
  });
  // Every staged thing is "waiting" for this device under exactly the subject asked for.
  const routes = stepUpRoutes(
    service,
    { boundSubjectOf: id => id },
    { challengeOf: () => new Uint8Array(32).fill(5) },
    { boundSubjectOf: id => id },
    undefined,
    undefined,
    undefined,
    undefined,
    { subjectOf: subject => subject as never },
  );
  const ask = (key: string, body: unknown) => respond(routes, key, { body: JSON.stringify(body), device: phone });
  /** A real unlock (the machine asks each device to unlock on opening, and the minute lives only under a live unlock): options, then the assertion. */
  const passkey = async () => {
    expect((await ask('POST /v1/unlock/options', { origin: ORIGIN })).status).toBe(200);
    const granted = await ask('POST /v1/unlock', {
      credentialId: 'AQIDBA',
      clientDataJSON: 'Y2xpZW50',
      authenticatorData: 'YXV0aA',
      signature: 'c2ln',
    });
    expect(granted.status).toBe(200);
  };
  const minute = (act: string, subject: string) => ask('POST /v1/step-up/minute', { origin: ORIGIN, act, subject });
  return { clock, service, passkey, minute };
}

describe('the minute through the real route, for every act that every caller must prove', () => {
  it('walks the acts it is told about (zero of zero is never green)', () => {
    expect(STEP_UP_ACTS_EVERY_CALLER.length).toBeGreaterThanOrEqual(12);
    expect(Object.keys(SUBJECTS).length).toBe(STEP_UP_ACTS_EVERY_CALLER.length);
  });

  for (const act of STEP_UP_ACTS_EVERY_CALLER) {
    const subject = (SUBJECTS as Readonly<Record<string, string>>)[String(act)] as string;
    if (stepUpRidesMinute(act)) {
      it(`${act} RIDES: after a passkey its subject takes the minute's yes, once, and no other subject does`, async () => {
        const world = machine();
        await world.passkey();
        const yes = await world.minute(act, subject);
        expect(yes.status).toBe(200);
        expect(world.service.claimFresh(phone, act as SpentProofStepUpAct, `${subject.slice(0, -1)}b`)).toBe(false);
        expect(world.service.claimFresh(phone, act as SpentProofStepUpAct, subject)).toBe(true);
        expect(world.service.claimFresh(phone, act as SpentProofStepUpAct, subject)).toBe(false);
      });
      it(`${act} gets no yes before a passkey, nor once the minute is over`, async () => {
        const world = machine();
        expect((await world.minute(act, subject)).status).toBe(403);
        await world.passkey();
        world.clock.now += 60_000;
        const late = await world.minute(act, subject);
        expect(late.status).toBe(403);
        expect(JSON.parse(late.body).code).toBe('step_up_no_minute');
        expect(world.service.claimFresh(phone, act as SpentProofStepUpAct, subject)).toBe(false);
      });
    } else {
      it(`${act} STANDS ON THE LIST: even inside the minute the route refuses and nothing is granted`, async () => {
        const world = machine();
        await world.passkey();
        const refused = await world.minute(act, subject);
        expect(refused.status).toBe(403);
        expect(JSON.parse(refused.body).code).toBe('step_up_no_minute');
        expect(world.service.claimFresh(phone, act as SpentProofStepUpAct, subject)).toBe(false);
      });
    }
  }

  it('and nothing that is a rider is on the list, nor the list a rider (no third kind)', () => {
    for (const act of STEP_UP_ACTS_EVERY_CALLER)
      expect(stepUpRidesMinute(act)).toBe(!(STEP_UP_ACTS_ALWAYS_ASK as readonly string[]).includes(act));
  });
});

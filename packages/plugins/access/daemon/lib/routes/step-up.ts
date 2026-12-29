import type { OwnerValues } from '@ferretry/core-gate/contract';
/**
 * THE PASSKEY STEP-UP SURFACE (`docs/design/zero-trust.md` B2).
 *
 * Eight routes. Seven are for a paired DEVICE, inside a session its key opened: what this device holds, the
 * three ceremonies (register a passkey, unlock, step up) with their options. The eighth is the owner's
 * re-opened window. The browser runs WebAuthn; the daemon issues the challenge and verifies the answer, so
 * a relay carrying these records can neither forge an assertion nor replay one.
 *
 * NO CAPABILITY DEMAND, deliberately. These routes are how a device PROVES itself, and gating the proof
 * behind a grant would let a switched-off capability lock the owner out of the very ceremony that
 * re-opens it. What they hand out is bounded instead: a step-up is fifteen minutes for one running copy
 * of the app, it widens nothing a grant refused, and adding a passkey has its own ceremony — never a
 * step-up, and never authorized by one (see `StepUpService`).
 *
 * WHO the caller is comes from the session — `request.principal`, stamped by the kernel after the session mode verified the
 * device key — and WHERE it arrived from the boundary's own proof. Neither is ever read from a body.
 */

import {
  type ApiResponse,
  type ApiRoute,
  arrivedOnHost,
  errorResponse,
  jsonResponse,
  type MachineSkippableStepUpAct,
  PasskeyOptionsRequestSchema,
  PasskeyRegistrationOptionsSchema,
  PasskeyRegistrationSchema,
  PasskeysViewSchema,
  PasskeyViewSchema,
  PasskeyWindowOpenedSchema,
  PasskeyWindowRequestSchema,
  parseBody,
  type RouteContext,
  STEP_UP_ACTS,
  StepUpAssertionSchema,
  StepUpGrantedSchema,
  type StepUpOptionsRequest,
  StepUpOptionsRequestSchema,
  StepUpOptionsSchema,
  type StepUpRefusal,
  stepUpKeepsProof,
  stepUpRefusalCode,
  stepUpSkippableAtMachine,
  UnlockGrantedSchema,
} from '../wire.ts';
import {
  PasskeyFailureReportSchema,
  type PasskeyFailureReport,
  servedAddressWords,
  type StepUpOptions,
} from '../../../contract/index.ts';
import type { StepUpCaller, StepUpOutcome, StepUpService } from '../step-up/index.ts';
import type { SpentProofStepUpAct } from '../step-up/registry.ts';

/** The staged subjects every-caller acts bind to (Gate's stage id schemas). */
type TwoFactorStageId = `st_${string}`;
type SignInRuleStageId = `srs_${string}`;
type PasteRuleStageId = `prs_${string}`;

/**
 * The refusal a stage that is not waiting gets, per staging owner (today's `STAGE_REFUSALS.twoFactor.code`,
 * `STAGE_REFUSALS.signInRule.code` with its words, and
 * `STAGE_REFUSALS.pasteRule.code` with its words), verbatim. Accounts, Ferrets and Vault own them; a plugin
 * contract may not import theirs, so the four codes and two sentences are copied here.
 */
const STAGE_REFUSALS = {
  twoFactor: { code: 'stage_not_found' },
  signInRule: { code: 'stage_not_found', words: 'That approval timed out or was already answered. Start it again.' },
  pasteRule: {
    code: 'paste_rule_stage_not_found',
    words:
      'That paste rule is not waiting for a passkey any more: it was approved, dropped or timed out. Add it again.',
  },
} as const;

/**
 * The device and page a session's principal names: the kernel-stamped holder, and the page's own app session (the
 * span key the live-connection tracker opens), never the per-connection transcript hash `session`. It falls back to
 * `session` only for a credential that named no page.
 */
function sessionDevice(context: RouteContext): { readonly deviceId: string; readonly appSession: string } | undefined {
  const principal = context.request.principal;
  return principal?.kind === 'device'
    ? { deviceId: principal.holder, appSession: principal.appSession ?? principal.session }
    : undefined;
}

/** The status and sentence for each refusal. A sentence names the person's next step, never a value. */
const REFUSALS: Readonly<Record<StepUpRefusal, { readonly status: number; readonly message: string }>> = {
  'not-a-device': { status: 400, message: 'a passkey belongs to a paired device, and this caller is not one' },
  'origin-not-allowed': {
    status: 403,
    message: `this copy of the app is not one this machine serves; it answers only for the hosted app at ${servedAddressWords()}, so open Ferretry there`,
  },
  'registration-closed': {
    status: 403,
    message:
      'a new passkey can only be added within ten minutes of pairing, by confirming with a passkey this device already holds, or after the owner runs `fy passkey window <device>` at the machine',
  },
  'too-many-passkeys': { status: 409, message: 'this device already holds as many passkeys as it may' },
  'no-passkey': { status: 404, message: 'this copy of the app has no passkey for this machine' },
  'not-verified': { status: 401, message: 'that passkey confirmation did not check out; try again' },
  'rotation-required': {
    status: 403,
    message:
      "this device's key is due for replacement, and this machine replaces it with the next passkey confirmation",
  },
  'not-at-machine': {
    status: 403,
    message: 'only the owner at the machine can re-open a passkey window; run `fy passkey window <device>` there',
  },
  'unknown-device': { status: 404, message: 'no paired device has that id; `fy pair` lists none, so pair it first' },
  'no-minute': { status: 403, message: 'no passkey of this device stood in the last minute, so the passkey is asked' },
};

const refusal = (reason: StepUpRefusal): ApiResponse => {
  const { status, message } = REFUSALS[reason];
  return errorResponse(status, message, stepUpRefusalCode(reason));
};

const caller = (context: RouteContext): StepUpCaller => callerOf(context);

/** Who is asking, from the session and the carrier only (never a body). */
const callerOf = (context: RouteContext): StepUpCaller => {
  const { request, credential, actor } = context;
  const device = sessionDevice(context);
  return {
    ...(device === undefined ? {} : { device }),
    ...(request.transcriptHash === undefined ? {} : { transcriptHash: request.transcriptHash }),
    hostLocal: arrivedOnHost(request, credential?.tokenClass === 'admin'),
    ...(actor === undefined ? {} : { actor }),
  };
};

/**
 * One refusal, as the daemon's log hears it: WHAT was refused and for WHOM, so an owner asking "why can't my phone
 * unlock?" finds it in the log. It carries the reason word, the request and the device id — never a credential, a
 * challenge, an origin the caller chose or any part of the body.
 */
export interface PasskeyRefusalNote {
  readonly reason: StepUpRefusal;
  readonly request: string;
  readonly deviceId: string | undefined;
}

/**
 * The refusals that are an ordinary state to be in (no passkey yet, the window closed, a key due for replacement, a
 * caller that is the host and not a paired device — the panel's every read from one).
 */
const EXPECTED_REFUSALS: ReadonlySet<StepUpRefusal> = new Set([
  'no-passkey',
  'registration-closed',
  'rotation-required',
  'not-a-device',
  'no-minute',
]);

/** Whether a refusal is the machine working as designed rather than something to look at. */
export const isExpectedRefusal = (reason: StepUpRefusal): boolean => EXPECTED_REFUSALS.has(reason);

/**
 * What the step-up options need of the staged 2FA seeds: what a proof for one is bound to, or nothing when it is not
 * waiting. Absent: this daemon stages none, so it issues no challenge for `add-2fa-key`.
 */
export interface StagedSeedBinding {
  boundSubjectOf(stage: TwoFactorStageId): string | undefined;
}

/**
 * What the step-up options need of the staged standing sign-in rules: the challenge DERIVED from one's body
 * (`signInRuleChallenge(nonce, signInRuleSubject(stage, canonical))`, the nonce the rule service drew at stage time), or
 * nothing when it is not waiting FOR THIS DEVICE (`deviceId`, the session's proven device — never a body field). A
 * stage is answered only to the device it is waiting on, so another paired device that learns an `srs_` id gets no
 * challenge for it. The proof is kept bound to the stage; the challenge binds it to the bytes. Absent: this daemon
 * stages none, so it issues no challenge for `approve-sign-in-rule`.
 */
export interface StagedSignInRuleBinding {
  challengeOf(stage: SignInRuleStageId, deviceId: string): Uint8Array | undefined;
}

/**
 * What the step-up options need of the staged paste rules (owner decision !A244): what a proof for one is bound to, or
 * nothing when it is not waiting. Absent: this daemon stages none, so it issues no challenge for `approve-paste-rule`.
 */
export interface StagedPasteRuleBinding {
  boundSubjectOf(stage: PasteRuleStageId, kind: 'rule' | 'profile-targets', deviceId: string): string | undefined;
}

export function stepUpRoutes(
  service: StepUpService,
  seeds?: StagedSeedBinding,
  rules?: StagedSignInRuleBinding,
  pasteRules?: StagedPasteRuleBinding,
  /** Told every refusal a passkey route answers; the daemon logs it. Absent: nothing is said (a test, a bare embed). */
  onRefusal?: (note: PasskeyRefusalNote) => unknown,
  /**
   * Told each registration a device was ANSWERED options for (`POST /v1/passkeys/options`), so "did the press reach the
   * machine?" has an answer in the log: before this only a refusal was said, and a press that got its options and then
   * died in the browser left no trace. The same fields as a refusal note, never the options themselves.
   */
  onRegistrationAsked?: (note: Omit<PasskeyRefusalNote, 'reason'>) => void,
  /**
   * Told EVERY registration a device sent (`POST /v1/passkeys`), whatever became of it (A555 r7): `registered`, the
   * refusal's reason, or `unreadable` for a body that did not parse. With {@link onRegistrationAsked} the log answers
   * "did the browser send what it made?" — options issued and no attempt is a ceremony that died in the browser. Names
   * and ids only: never the attestation, the client data or the credential id.
   */
  onRegistrationSent?: (note: Omit<PasskeyRefusalNote, 'reason'> & { readonly outcome: string }) => void,
  onBrowserFailure?: (note: PasskeyFailureReport & { readonly deviceId: string }) => Promise<void>,
  ownerValues?: Pick<OwnerValues, 'subjectOf'>,
): readonly ApiRoute[] {
  const answer = async <T>(
    context: RouteContext,
    outcome: StepUpOutcome<T>,
    parse: (value: T) => unknown,
    status = 200,
  ): Promise<ApiResponse> => {
    if (outcome.ok) return jsonResponse(parse(outcome.value), status);
    await onRefusal?.({
      reason: outcome.refusal,
      request: `${context.request.method} ${context.request.path}`,
      deviceId: sessionDevice(context)?.deviceId ?? undefined,
    });
    return refusal(outcome.refusal);
  };
  const refusedWith = (response: ApiResponse): Staged => ({ kind: 'refused', response });
  /**
   * What an act's staged thing is, for THIS device: found once, here, for the options route and the minute's yes alike, so a
   * challenge and the minute never disagree on what an act is bound to. The act and what it is bound to travel together.
   */
  type Staged =
    | { readonly kind: 'refused'; readonly response: ApiResponse }
    | { readonly kind: 'bound'; readonly act: SpentProofStepUpAct; readonly bound: string }
    | {
        readonly kind: 'stored';
        readonly act: typeof STEP_UP_ACTS.approveSignInRule;
        readonly stage: SignInRuleStageId;
        readonly challenge: Uint8Array;
      }
    | {
        readonly kind: 'plain';
        readonly act: MachineSkippableStepUpAct | undefined;
        readonly subject: string | undefined;
      };
  const stagedFor = (context: RouteContext, body: StepUpOptionsRequest): Staged => {
    // Saving a 2FA seed binds its challenge, and so its proof, to the ONE staged save it names (its account and stage):
    // no proof stamped for the act is ever minted unbound, and only that stage's commit can spend it.
    if (body.act === STEP_UP_ACTS.addTwoFactorKey) {
      const bound = body.subject === undefined ? undefined : seeds?.boundSubjectOf(body.subject as TwoFactorStageId);
      if (bound === undefined)
        return refusedWith(
          errorResponse(
            404,
            'that 2FA key is not waiting to be saved: it was saved, dropped or timed out; stage it again',
            STAGE_REFUSALS.twoFactor.code,
          ),
        );
      return { kind: 'bound', act: body.act, bound };
    }
    // Making a paste rule, or letting rules use programs in your own profile, binds its challenge, and so its proof,
    // to the ONE staged change it names, of that kind, waiting for THIS device (secrev-1334 L1): only that stage's
    // commit can spend it, and another paired device that learns a `prs_` id gets no challenge for it.
    if (body.act === STEP_UP_ACTS.approvePasteRule || body.act === STEP_UP_ACTS.allowProfileTargets) {
      const deviceId = sessionDevice(context)?.deviceId;
      const bound =
        body.subject === undefined || deviceId === undefined
          ? undefined
          : pasteRules?.boundSubjectOf(
              body.subject as PasteRuleStageId,
              body.act === STEP_UP_ACTS.approvePasteRule ? 'rule' : 'profile-targets',
              deviceId,
            );
      if (bound === undefined)
        return refusedWith(errorResponse(404, STAGE_REFUSALS.pasteRule.words, STAGE_REFUSALS.pasteRule.code));
      return { kind: 'bound', act: body.act, bound };
    }
    // Approving a standing sign-in rule issues the challenge DERIVED from its staged body, so the assertion the
    // daemon keeps commits to those bytes. A stage that is not waiting — or a daemon that stages no rules — gets no
    // challenge at all, from anyone.
    if (body.act === STEP_UP_ACTS.approveSignInRule) {
      const stage = body.subject as SignInRuleStageId | undefined;
      const deviceId = sessionDevice(context)?.deviceId;
      const challenge = stage === undefined || deviceId === undefined ? undefined : rules?.challengeOf(stage, deviceId);
      if (stage === undefined || challenge === undefined)
        return refusedWith(errorResponse(404, STAGE_REFUSALS.signInRule.words, STAGE_REFUSALS.signInRule.code));
      return { kind: 'stored', act: body.act, stage, challenge };
    }
    if (body.act === STEP_UP_ACTS.revealValue || body.act === STEP_UP_ACTS.exportAccounts) {
      const device = sessionDevice(context)?.deviceId;
      const bound =
        device === undefined || body.subject === undefined
          ? undefined
          : ownerValues?.subjectOf(body.subject, device, body.act);
      if (bound === undefined)
        return refusedWith(
          errorResponse(
            404,
            body.act === STEP_UP_ACTS.exportAccounts
              ? 'That export expired or was already used.'
              : 'That reveal expired or was already used.',
            'stage_not_found',
          ),
        );
      return { kind: 'bound', act: body.act, bound };
    }
    const act = body.act;
    if (act === undefined || stepUpSkippableAtMachine(act)) return { kind: 'plain', act, subject: body.subject };
    // EVERY OTHER ACT EVERY CALLER MUST PROVE is bound to the one subject it was shown (approve-plugin, import-accounts, publish-code,
    // approve-account-default, approve-worker-proxy …); without one there is nothing to bind a proof to, so no challenge and no minute.
    if (stepUpKeepsProof(act) || body.subject === undefined) return refusedWith(refusal('not-verified'));
    return { kind: 'bound', act, bound: body.subject };
  };

  return [
    {
      method: 'POST',
      path: '/v1/passkeys/failure',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      unlockExempt: true,
      handle: async context => {
        const device = sessionDevice(context);
        if (device === undefined) return refusal('not-a-device');
        const report = await parseBody(context.request, PasskeyFailureReportSchema);
        await onBrowserFailure?.({ ...report, deviceId: device.deviceId });
        return jsonResponse({});
      },
    },
    {
      method: 'GET',
      path: '/v1/passkeys',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      // The panel that offers the first passkey must load on a machine that asks for one on opening.
      unlockExempt: true,
      handle: async context =>
        answer(context, await service.view(caller(context)), value => PasskeysViewSchema.parse(value)),
    },
    {
      method: 'POST',
      path: '/v1/passkeys/options',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      // Served before an unlock: a device that has just paired holds no passkey, so registering one is
      // how it gets in at all. The service's own rule (the first window, or one the owner re-opened) is
      // what bounds it, not the unlock.
      unlockExempt: true,
      handle: async context => {
        const body = await parseBody(context.request, PasskeyOptionsRequestSchema);
        const outcome = await service.registrationOptions(caller(context), body.origin);
        if (outcome.ok)
          onRegistrationAsked?.({
            request: `${context.request.method} ${context.request.path}`,
            deviceId: sessionDevice(context)?.deviceId ?? undefined,
          });
        return answer(context, outcome, value => PasskeyRegistrationOptionsSchema.parse(value));
      },
    },
    {
      method: 'POST',
      path: '/v1/passkeys',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      unlockExempt: true,
      handle: async context => {
        const sent = (outcome: string): void =>
          onRegistrationSent?.({
            request: `${context.request.method} ${context.request.path}`,
            deviceId: sessionDevice(context)?.deviceId ?? undefined,
            outcome,
          });
        let body: Parameters<StepUpService['register']>[1];
        try {
          body = await parseBody(context.request, PasskeyRegistrationSchema);
        } catch (error) {
          sent('unreadable');
          throw error;
        }
        const outcome = await service.register(caller(context), body);
        sent(outcome.ok ? 'registered' : outcome.refusal);
        return answer(context, outcome, value => PasskeyViewSchema.parse(value), 201);
      },
    },
    {
      method: 'POST',
      path: '/v1/step-up/options',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      handle: async context => {
        const body = await parseBody(context.request, StepUpOptionsRequestSchema);
        const staged = stagedFor(context, body);
        const options = (outcome: Promise<StepUpOutcome<StepUpOptions>>) =>
          outcome.then(done => answer(context, done, value => StepUpOptionsSchema.parse(value)));
        switch (staged.kind) {
          case 'refused':
            return staged.response;
          case 'bound':
            return await options(service.stepUpOptions(caller(context), body.origin, staged.act, staged.bound));
          case 'stored':
            return await options(
              service.stepUpOptions(caller(context), body.origin, staged.act, staged.stage, staged.challenge),
            );
          case 'plain':
            return await options(service.stepUpOptions(caller(context), body.origin, staged.act, staged.subject));
        }
      },
    },
    {
      // THE MINUTE'S YES (owner order 2026-12-28, point 170): inside the minute of a recent passkey, an act bound to one staged
      // subject takes a plain yes in place of the passkey. The subject is resolved EXACTLY as the options route resolves it (the
      // staged thing, for this device), and the proof it buys is bound to it as a passkey's is; only the time and the act's kind
      // come from the minute. Anything that does not ride it (an always-ask act, a stored-proof act) is refused here.
      method: 'POST',
      path: '/v1/step-up/minute',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      handle: async context => {
        const body = await parseBody(context.request, StepUpOptionsRequestSchema);
        const staged = stagedFor(context, body);
        if (staged.kind === 'refused') return staged.response;
        // Only an act bound to a staged subject can take the minute's yes; every other kind is asked with a passkey.
        if (staged.kind !== 'bound') return await answer(context, { ok: false, refusal: 'no-minute' }, () => undefined);
        return await answer(context, await service.minuteConfirm(caller(context), staged.act, staged.bound), value =>
          StepUpGrantedSchema.parse(value),
        );
      },
    },
    {
      method: 'POST',
      path: '/v1/step-up',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      handle: async context => {
        const body = await parseBody(context.request, StepUpAssertionSchema);
        return answer(context, await service.stepUp(caller(context), body), value => StepUpGrantedSchema.parse(value));
      },
    },
    // A CONFIRMATION ON OPENING (`unlockOnOpen`): the same ceremony on its own challenge, served to a
    // device the machine is otherwise refusing, so these two are the way in. Never a step-up.
    {
      method: 'POST',
      path: '/v1/unlock/options',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      unlockExempt: true,
      handle: async context => {
        const body = await parseBody(context.request, PasskeyOptionsRequestSchema);
        return answer(context, await service.unlockOptions(caller(context), body.origin), value =>
          StepUpOptionsSchema.parse(value),
        );
      },
    },
    {
      method: 'POST',
      path: '/v1/unlock',
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      unlockExempt: true,
      handle: async context => {
        const body = await parseBody(context.request, StepUpAssertionSchema);
        return answer(context, await service.unlock(caller(context), body), value => UnlockGrantedSchema.parse(value));
      },
    },
    {
      // The owner's recovery path (B4): a browser is never at the machine, so a device that missed its
      // first window or lost its authenticator would otherwise never step up again. Two layers: the
      // boundary admits only the admin token, and the service still refuses anything but the owner on
      // loopback.
      method: 'POST',
      path: '/v1/passkeys/registration-window',
      minimum: 'admin-token',
      caller: 'person',
      noStore: true,
      handle: async context => {
        const body = await parseBody(context.request, PasskeyWindowRequestSchema);
        return answer(context, await service.reopenRegistration(caller(context), body.deviceId), value =>
          PasskeyWindowOpenedSchema.parse(value),
        );
      },
    },
  ];
}

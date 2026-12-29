import { ApiError, jsonResponse, type PlainApiResponse } from '@ferretry/kernel/contract';
import { markProofClaimed } from './claimed-standings.ts';
import {
  type EveryCallerStepUpAct,
  type MachineSkippableStepUpAct,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
  type StepUpSubjectOf,
  type StoredProofStepUpAct,
} from './policy.ts';
import {
  type ApiActor,
  type AuthenticatedCredential,
  type CallerGovernance,
  type CapabilityPresentation,
  type ClaimFreshStepUp,
  isFerretCall,
} from './standing.ts';

/** The standing {@link ownerOnly} reads: who called, and whether a governed caller holds a fresh passkey proof. */
export interface OwnerOnlyCall {
  readonly credential?: AuthenticatedCredential;
  readonly actor?: ApiActor;
  readonly governance?: CallerGovernance;
  readonly presentation?: CapabilityPresentation;
  /** Takes the fresh proof atomically (Gate's `claimFreshStepUp`); read only by {@link claimOwnerOnly}. */
  readonly claimFreshStepUp?: ClaimFreshStepUp;
}

/** The `403 grant_step_up_required` a governed caller without a fresh proof is answered, demanding `fleet.configure`. */
const stepUpDemand = (act: string, stepUpAct?: MachineSkippableStepUpAct): PlainApiResponse =>
  jsonResponse(
    {
      error: `to ${act} from this device, confirm with a passkey`,
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'fleet', axis: 'configure', ...(stepUpAct === undefined ? {} : { act: stepUpAct }) },
    } satisfies StepUpRequiredBody,
    403,
  );

/**
 * {@link ownerOnly}, then — for a governed caller — the fresh proof CLAIMED before the act runs, as today's claim-first
 * routes do (`runtime/mounts/secrets.ts:831`, `context.claimFreshStepUp?.(…) === true` before the seed is saved).
 *
 * `presentation.freshStepUp` is a snapshot taken at admission, so two requests admitted on ONE proof would both pass
 * {@link ownerOnly}. The claim is atomic (Access's `claimFresh`: of concurrent acts on one proof exactly one is answered
 * `true`), so exactly one act runs and the other is answered the same `403 grant_step_up_required`. One proof admits
 * one act: there is no restore, so an act that then fails (a 409, 422 or 503, or a throw) has used the proof up, and the
 * person confirms again. A caller with no claim at all (no proved device) is refused: fail closed.
 *
 * The owner at the machine is ungoverned and claims nothing; a ferret is refused by {@link ownerOnly} first.
 *
 * `stepUpAct` NAMES the act the person's passkey is stamped with: the refusal carries it in its demand (the app proves
 * exactly that act) and the claim takes only a proof stamped with it. Without it the claim is act-less and takes only
 * an UNSTAMPED proof (Access never lets a proof given for one named act confirm another), and the refusal names none.
 * A route whose refusal names an act (its manifest's, or its own) must pass the SAME act here, or the owner proves it,
 * retries and is refused again.
 */
export function claimOwnerOnly(
  call: OwnerOnlyCall,
  act: string,
  stepUpAct?: MachineSkippableStepUpAct,
): PlainApiResponse | undefined {
  if (isFerretCall(call)) throw new ApiError(403, `a ferret cannot ${act}; the owner does`, 'forbidden');
  if (call.governance?.governed !== true) return undefined;
  const claim = call.claimFreshStepUp;
  // The CLAIM decides, not the admission snapshot (a snapshot is false once a proof is used, and a minute leaves none): this
  // route is the person's own press, so the minute of a recent passkey may stand in (`minute`).
  if (claim === undefined || claim(stepUpAct, undefined, { minute: true }) !== true)
    return stepUpDemand(act, stepUpAct);
  // Gate's config judge accepts this standing without taking a second proof (the act's own loosening write rides on
  // THIS claim): one proof, one act. The mark is Gate-private (`claimed-standings.ts`).
  markProofClaimed(claim);
  return undefined;
}

/**
 * An EVERY-CALLER act's own proof, claimed before the act writes (e.g. `approve-account-default`, `approve-plugin`).
 * Atomic like {@link claimOwnerOnly}, and bound to `subject`: a proof challenged for one default or plugin takes no
 * other. A caller that proved nothing (the machine's admin token has no device) is answered `false`, never skipped.
 * On `true` the standing is marked as having claimed its proof, so Gate's config judge lets the act's own loosening write
 * ride on THIS claim instead of asking a second passkey (the mark is Gate-private, `claimed-standings.ts`).
 */
export function claimEveryCallerProof<A extends Exclude<EveryCallerStepUpAct, StoredProofStepUpAct>>(
  call: OwnerOnlyCall,
  act: A,
  subject: StepUpSubjectOf<A>,
): boolean {
  const claim = call.claimFreshStepUp;
  if (claim?.(act, subject) !== true) return false;
  markProofClaimed(claim);
  return true;
}

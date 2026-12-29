import type {
  ClaimFreshWitness,
  StepUpSubject,
  StepUpWitness,
  StoredProofStepUpAct,
  StoredStepUpProof,
  StepUpSubjectOf,
} from '../../../contract/index.ts';
import { stepUpReturnsValue } from '../../../contract/index.ts';

/**
 * The `step-up:device` value admission asks, read live, FAIL CLOSED (§7.1): with no provider (Access off, failed at
 * build, damaged) or one that throws, nobody holds a step-up or a fresh proof, every claim is answered `false` or
 * nothing, nothing is spent, and every device must unlock before it is served. Today's boundary asked the step-up
 * service these same questions (`StepUpWitness`); the answers are Access's, the decision what to ask is Gate's.
 *
 * A TEST BUILD ASKS NO PASSKEY (`skipsPasskey`, docs/grants.md "Test builds"). Gate's one place that fact lives: with it,
 * every device counts as unlocked, stepped up AND freshly proved, so nothing asks a ceremony for a use, configure or
 * fresh-proof act, every claim (fresh or stored) is granted, and a spend is a no-op (there is nothing to spend). It is the compile-time `TRY_INSTANCE`, passed in by the composition;
 * in every other build it is `false` and each branch below is the fail-closed one it always was. A FRESH proof (an act that
 * ADDS access, or every-caller act) is skipped by the same one predicate: `freshlyHeld`, `claimFresh`,
 * `claimStoredProof` and `verifyStoredProof` all answer yes (routes still decide grants, revocation and host first).
 * THE ONE EXCEPTION is an act that returns a plaintext value (`stepUpReturnsValue`: reveal and export): its claim is always
 * the real witness's, bound to its act and staged subject, in every build.
 */
/** The stand-in a test build hands a stored-proof claim: no authenticator signed it, and ONLY a test build builds it. */
const SKIPPED_PROOF = {
  deviceId: '',
  credentialId: 'skipped',
  clientDataJSON: 'skipped',
  authenticatorData: 'skipped',
  signature: 'skipped',
} as const;

export class FailClosedStepUps implements StepUpWitness {
  constructor(
    private readonly provider: () => StepUpWitness | undefined,
    readonly skipsPasskey: boolean = false,
  ) {}

  #ask<T>(question: (witness: StepUpWitness) => T, closed: T): T {
    let witness: StepUpWitness | undefined;
    try {
      witness = this.provider();
      return witness === undefined ? closed : question(witness);
    } catch {
      return closed;
    }
  }

  held(subject: StepUpSubject): boolean {
    if (this.skipsPasskey) return true;
    return this.#ask(witness => witness.held(subject) === true, false);
  }

  freshlyHeld(subject: StepUpSubject): boolean {
    if (this.skipsPasskey) return true;
    return this.#ask(witness => witness.freshlyHeld(subject) === true, false);
  }

  unlockRequired(subject: StepUpSubject): boolean {
    if (this.skipsPasskey) return false;
    return this.#ask(witness => witness.unlockRequired(subject) !== false, true);
  }

  readonly claimFresh = ((
    subject: StepUpSubject,
    act?: never,
    bound?: string,
    notAfterMs?: number,
    spentAtAdmission?: boolean,
    minute?: boolean,
  ): boolean =>
    // A value-returning act is never covered by a skipped passkey: it asks the real witness for its bound proof.
    (this.skipsPasskey && !(act !== undefined && stepUpReturnsValue(act as never))) ||
    this.#ask(
      witness =>
        (bound === undefined
          ? witness.claimFresh(subject, act, undefined, notAfterMs, spentAtAdmission, minute)
          : (
              witness.claimFresh as (
                s: StepUpSubject,
                a: unknown,
                b: string,
                n?: number,
                p?: boolean,
                m?: boolean,
              ) => boolean
            )(subject, act, bound, notAfterMs, spentAtAdmission, minute)) === true,
      false,
    )) as ClaimFreshWitness;

  claimStoredProof<Act extends StoredProofStepUpAct>(
    subject: StepUpSubject,
    act: Act,
    stage: StepUpSubjectOf<Act>,
    expectedChallenge: Uint8Array,
  ): StoredStepUpProof | undefined {
    if (this.skipsPasskey) return { ...SKIPPED_PROOF, deviceId: subject.deviceId };
    return this.#ask(witness => witness.claimStoredProof(subject, act, stage, expectedChallenge), undefined);
  }

  async verifyStoredProof(proof: StoredStepUpProof, expectedChallenge: Uint8Array): Promise<boolean> {
    if (this.skipsPasskey) return true;
    try {
      const witness = this.provider();
      return witness === undefined ? false : (await witness.verifyStoredProof(proof, expectedChallenge)) === true;
    } catch {
      return false;
    }
  }

  spendFresh(subject: StepUpSubject): void {
    if (this.skipsPasskey) return;
    this.#ask(witness => witness.spendFresh(subject), undefined);
  }

  spend(subject: StepUpSubject): void {
    if (this.skipsPasskey) return;
    this.#ask(witness => witness.spend(subject), undefined);
  }

  rotateBy(deviceId: string): number | undefined {
    return this.#ask(witness => witness.rotateBy(deviceId), undefined);
  }
}

import type { CallStanding, ConfigWriteJudgement } from '@ferretry/kernel/contract';
import { actCovers, proofClaimed } from '../../../contract/claimed-standings.ts';
import { CAPABILITIES, isFerretCall, STEP_UP_ACTS } from '../../../contract/index.ts';

/** The file whose own capability is `warden`; every other config file is the fleet's (today's `configFileCapability`). */
const WARDEN_FILE = 'warden.yaml';

/**
 * The one file whose lines are a lasting choice made in the owner's name ("Use automatically"): an added or changed
 * default takes effect only with a fresh passkey proof, from every caller (owner ruling 2026-12-17). The machine's admin
 * token holds no passkey, so at the machine such a line is written HELD and confirmed from the app. Removing one asks nothing.
 */
export const ACCOUNT_DEFAULTS_FILE = 'accounts.yaml';

/**
 * The files that hold an always-ask thing (who may do what, which devices, the security settings, how strong a yes for a sign-in must
 * be): neither the minute of a passkey nor an act opened for something else covers a confirm or a write of one (owner order, point 170).
 * The kernel's `ALONE_FILES` (confirmed alone, never by a list) is the same two names, and a row holds them equal.
 */
export const NEVER_ON_THE_MINUTE_FILES: ReadonlySet<string> = new Set(['gate.yaml', 'accounts.yaml']);

/**
 * The proofs a loosening already spent, keyed by the standing AND its claim function: a second loosening on the same
 * call holds, whichever object (the standing, or a `{ ...standing }` copy sharing its one claim) carries it.
 */
const spent = new WeakSet<object>();

/**
 * Gate's judge of a plugin's OWN loosening config write (`Admission.judgeConfigWrite`, today's held-loosening rule,
 * `PUT /v1/config/file`): a loosening is put into effect only when THIS CALL could confirm it in the same act;
 * otherwise it is written and HELD for the owner, the tighter version in effect. An absent or throwing judge holds it
 * too (the kernel's side).
 *
 * The caller must be a person (an agent, a warden and a job never confirm), hold the `configure` grant of the file's
 * own capability and the fleet's `use` grant, and then either be at this machine (`governance.governed === false`:
 * the admin token that arrived on the host) or hold a passkey proof that already existed when its call was admitted,
 * which this loosening CLAIMS at judge time (claimed once). A proof made AFTER the admission is never taken, by the
 * call or by work it spawns, however long after: the loosening is then held and that proof stays for its own act.
 * The claim is atomic (Access's `claimFresh`), so the admission snapshot's
 * `freshStepUp` is never read: of two requests admitted on ONE proof — whatever their acts — exactly one takes it.
 * A standing whose proof an owner-only act (`claimOwnerOnly`) already claimed for THIS request is accepted without
 * a second claim, once: that claim is the act's own, and its loosening write rides on it.
 * Anything undetermined (no standing, no grant standing, a missing claim) holds.
 */
/**
 * Takes the call's one fresh passkey proof for a loosening, atomically: of two requests admitted on ONE proof exactly
 * one gets `true`. A standing that already used its proof (here, or an owner-only act) gets `false`; a standing
 * whose proof an owner-only act claimed for THIS request is accepted once without a second claim.
 */
export function claimLooseningProof(standing: CallStanding, minute = false, actCovers_ = true): boolean {
  // Inside ONE loosening act (`openLooseningAct`: an import, a clone) the proof claimed for the act covers each of its
  // loosenings until the act ends; the grants were asked above, per file, as always.
  // A file that always asks (`NEVER_ON_THE_MINUTE_FILES`) takes no cover from an act opened for something else: its own proof only.
  if (actCovers_ && actCovers(standing.claimFreshStepUp)) return true;
  if (spent.has(standing) || (standing.claimFreshStepUp !== undefined && spent.has(standing.claimFreshStepUp)))
    return false;
  // The proof is claimed by the act it is STAMPED with: `POST /v1/config/confirm` refuses naming `loosen-config`, so the
  // app proves that act and an act-less claim would never take it (Access takes a stamped proof only for the act it
  // names). An UNSTAMPED fresh proof (a passkey proved for no named act) still loosens a write directly, as before; the
  // UNLOCK on opening is not one (it leaves no fresh proof, `StepUpService.unlock` grants `fresh: false`), and a proof
  // stamped for any other act (`register-worker`, …) is taken by neither.
  const claim = standing.claimFreshStepUp;
  if (!proofClaimed(claim) && claim?.(STEP_UP_ACTS.loosenConfig, undefined, { minute }) !== true && claim?.() !== true)
    return false;
  spent.add(standing);
  if (standing.claimFreshStepUp !== undefined) spent.add(standing.claimFreshStepUp);
  return true;
}

/**
 * Whether the call in progress may put a `${secret:NAME}` reference its edit adds into effect
 * (`ConfigPort.writeAsCaller`, NN2): the SAME rule `PUT /v1/config/file` applies to an add (Appendix D G129, G131) and
 * to any other loosening — the host admin where the request ARRIVED on the host (`governance.governed === false`,
 * decided from the carrier, so a relayed loopback is governed), or a governed device that holds the file's
 * `configure` capability and the fleet's `use` AND a passkey that already existed when its call was admitted
 * (`loosen-config`), which the add CLAIMS once (claimed once, bounded by the admission instant: a passkey proved after
 * it is never taken by the call or its continuations, even after a lock and an unlock). The unlock alone is not
 * enough. When the owner asks a step-up per act
 * (`stepUpOnActions`, G79) the step-up that admitted the configure decision is spent by the add, so one step-up buys
 * one act. A ferret, a warden, a job (no standing) and anything undetermined hold. The question is SYNCHRONOUS (a
 * kernel judge that cannot answer in time is not a thing: there is nothing to time out), and it is asked of the LIVE
 * standing (`GateAdmission.judgeConfigWrite`), so a device revoked or locked since admission holds.
 */
export function judgeOwnerSecretAdd(input: ConfigWriteJudgement): 'apply' | 'hold' {
  return judgeConfirmingCaller(input, true);
}

/**
 * Whether the call in progress is a PERSON, for a def that holds something for agents (`heldForAgents`): 'apply' is a
 * person (a paired device or the host admin, whatever it may configure: the owner's own grants guard the route already),
 * 'hold' is everything else: a ferret, the Warden, a Warden remedy, a connector, a job with no call in progress or no
 * standing, a standing with no governance, an unknown token class. No passkey is asked or claimed. Unknown is an agent.
 */
export function judgeAgentCall(input: ConfigWriteJudgement): 'apply' | 'hold' {
  if (input.actor === 'ferret' || input.actor === 'warden') return 'hold';
  const standing = input.standing;
  if (standing === undefined) return 'hold';
  if (isFerretCall(standing) || standing.wardenRemedy !== undefined) return 'hold';
  // By exclusion: only a standing that POSITIVELY shows a person applies. That is the host admin where the request arrived
  // on the host (`governance.governed === false`), or a signed-in device (`tokenClass: 'device'`; a revoked or locked one
  // has no live standing at all, `GateAdmission.#liveStanding`). No governance (a route that consulted no grants), a
  // connector, a warden, a ferret, no credential or a class this function does not know all hold.
  const governance = standing.governance;
  if (governance === undefined) return 'hold';
  const credential = standing.credential;
  if (credential?.kind !== 'authenticated') return 'hold';
  if (credential.tokenClass === 'device') return 'apply';
  if (credential.tokenClass === 'admin' && governance.governed === false) return 'apply';
  return 'hold';
}

export function judgeLooseningWrite(input: ConfigWriteJudgement): 'apply' | 'hold' {
  // An added or changed account default takes effect only on its own `approve-account-default` proof, claimed by the route
  // before it writes (`claimEveryCallerProof`), whoever asks: the machine's admin token claims nothing, so it holds.
  if (input.path === ACCOUNT_DEFAULTS_FILE && !proofClaimed(input.standing?.claimFreshStepUp)) return 'hold';
  return judgeConfirmingCaller(input, input.secretAdd === true);
}

function judgeConfirmingCaller(input: ConfigWriteJudgement, secretAdd: boolean): 'apply' | 'hold' {
  if (input.actor === 'ferret' || input.actor === 'warden') return 'hold';
  const standing = input.standing;
  if (standing === undefined) return 'hold';
  if (isFerretCall(standing) || standing.wardenRemedy !== undefined) return 'hold';
  const governance = standing.governance;
  if (governance === undefined) return 'hold';
  const capability = input.path === WARDEN_FILE ? CAPABILITIES.warden : CAPABILITIES.fleet;
  const configure = governance.decide({ capability, axis: 'configure' });
  if (!configure.allowed) return 'hold';
  if (!governance.decide({ capability: CAPABILITIES.fleet, axis: 'use' }).allowed) return 'hold';
  if (!governance.governed) return 'apply';
  // A write of a file that always asks takes no cover from an act opened for something else (an import, the Warden's one press).
  if (!claimLooseningProof(standing, false, !NEVER_ON_THE_MINUTE_FILES.has(input.path))) return 'hold';
  // The add is judged against the LIVE standing. A `fleet.configure` route spends the step-up at admission (`G97`):
  // under `stepUpOnActions` with a step-up window of 0 that removes it, so the live decision finds none and the add is
  // held above; with any longer window the step-up still covers this act, the add applies, and this spend (`G79`)
  // removes nothing, as the admission's did not.
  if (secretAdd && configure.steppedUp === true) standing.spendStepUp?.();
  return 'apply';
}

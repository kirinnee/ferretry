import {
  type ApiResponse,
  type ConfigAccessJudgement,
  type ConfigAccessVerdict,
  errorResponse,
  jsonResponse,
} from '@ferretry/kernel/contract';
import {
  CAPABILITIES,
  type CapabilityName,
  grantRefusalCode,
  isFerretCall,
  OWNER_ONLY_CODE,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '../../../contract/index.ts';
import { ACCOUNT_DEFAULTS_FILE, claimLooseningProof } from './config-judge.ts';

/** The file whose own capability is `warden`; browser edits additionally ask Browser configure below. */
const WARDEN_FILE = 'warden.yaml';

/**
 * The files that hold an always-ask thing (who may do what, which devices, the security settings): a confirm of one never rides the minute
 * (owner order, point 170). `gate.yaml` is that file; `harness-ferretry.yaml` and the rest ride.
 */
export const NEVER_ON_THE_MINUTE_FILES: ReadonlySet<string> = new Set(['gate.yaml', 'accounts.yaml']);

const FLEET_USE = { capability: CAPABILITIES.fleet, axis: 'use' } as const;

const capabilityOf = (path: string): CapabilityName => (path === WARDEN_FILE ? 'warden' : 'fleet');

/** The `403 grant_step_up_required` body, naming the act when it is one confirmed on its own. */
function stepUpRefusal(message: string, capability: CapabilityName, loosen: boolean): ApiResponse {
  return jsonResponse(
    {
      error: message,
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability, axis: 'configure', ...(loosen ? { act: STEP_UP_ACTS.loosenConfig } : {}) },
    } as unknown as StepUpRequiredBody,
    403,
  );
}

const refuse = (response: ApiResponse): ConfigAccessVerdict => ({ allowed: false, response });

/**
 * Gate's judge of the kernel's config routes (`Admission.judgeConfigAccess`, today's `mounts/config-files.ts`): the
 * FILE's own capability — `warden` for `warden.yaml`, `fleet` for everything else — on the axis the act needs, never an
 * agent for an act that changes, and a loosening put into effect in the same act only for somebody at this machine or a
 * device with a fresh passkey proof that already existed when the request was admitted.
 *
 * - `read`: the file's capability on `use`.
 * - `write`: its `configure`, then the fleet's `use` (a device the owner kept off the fleet may change no file); the
 *   verdict says whether this call may put a loosening into effect (`mayLoosen`: somebody at this machine). A governed
 *   caller gets `claimLoosening` instead, which the writer asks ONLY when the text really loosens and which takes the
 *   one passkey proof atomically (G126: of two requests admitted on one proof exactly one loosens).
 * - `discard`: the same asks as `confirm` and never an agent, but no passkey of its own: it only tightens.
 * - `confirm`: the same asks, and — from a governed device — a passkey that already existed when the request was
 *   admitted (`loosen-config`), which is CLAIMED here, atomically, never read from the admission snapshot (so a confirm that finds nothing still used
 *   its proof — stricter than the snapshot-and-spend it replaces).
 *
 * `browsers.yaml` additionally requires Browser configure for every mutation, keeping all Fleet checks. Anything
 * undetermined (no standing, no grant standing) refuses. Locality is the carrier's decision, never a path or header.
 */
export function judgeConfigAccess(input: ConfigAccessJudgement): ConfigAccessVerdict {
  const { path, act } = input;
  const standing = input.standing;
  const governance = standing?.governance;
  if (standing === undefined || governance === undefined)
    return refuse(
      jsonResponse(
        {
          error:
            act === 'read'
              ? `this daemon could not check whether this caller may read ${path} on this route, which is a daemon bug (update it: fy update)`
              : `nothing was changed: this daemon could not check what this caller may do with ${path} on this route, which is a daemon bug (update it: fy update); meanwhile, at the machine, fy config confirm ${path} confirms it`,
          code: 'forbidden',
        },
        403,
      ),
    );
  if (act !== 'read' && (input.actor === 'ferret' || input.actor === 'warden' || isFerretCall(standing))) {
    return refuse(
      errorResponse(
        403,
        act === 'write'
          ? `only a person may use PUT /v1/config/file; a ferret writes a config file with config_write, where the owner turned "Ferretry settings" on`
          : act === 'discard'
            ? 'an agent cannot discard a held configuration change; the owner decides'
            : 'an agent cannot confirm a configuration change; the owner confirms it',
        act === 'write' ? OWNER_ONLY_CODE : 'forbidden',
      ),
    );
  }
  const capability = capabilityOf(path);
  const axis = act === 'read' ? 'use' : 'configure';
  const capabilities: CapabilityName[] = [capability];
  if (path === 'browsers.yaml' && act !== 'read') capabilities.push('browser');
  for (const demanded of capabilities) {
    const decision = governance.decide({ capability: CAPABILITIES[demanded], axis });
    if (!decision.allowed) {
      if (decision.refusal === 'step-up-required')
        return refuse(stepUpRefusal(`changing ${path} from this device needs a passkey confirmation`, demanded, false));
      return refuse(
        errorResponse(
          403,
          `this device may not ${act === 'read' ? 'read' : 'change'} ${path}`,
          grantRefusalCode(decision.refusal),
        ),
      );
    }
  }
  if (act === 'read') return { allowed: true };
  const fleet = governance.decide(FLEET_USE);
  if (!fleet.allowed)
    return refuse(
      errorResponse(
        403,
        `this device may not use the agent fleet, so it may not change ${path}`,
        grantRefusalCode(fleet.refusal),
      ),
    );
  if (path === ACCOUNT_DEFAULTS_FILE && !governance.governed) {
    // The host admin has no passkey to prove: it may write the file (a line it adds waits), never put a default into effect.
    if (act === 'write') return { allowed: true, mayLoosen: false };
    // Dropping a held default only tightens, so it needs no passkey.
    if (act === 'discard') return { allowed: true };
    return refuse(
      errorResponse(
        403,
        `a default account takes effect only with a passkey: confirm ${path} from the app on a paired device, not from this machine`,
        'forbidden',
      ),
    );
  }
  if (act === 'write')
    return governance.governed
      ? { allowed: true, mayLoosen: false, claimLoosening: () => claimLooseningProof(standing) }
      : { allowed: true, mayLoosen: true };
  // A discard only tightens (the version in effect stays), so it is the owner's act without a passkey of its own.
  if (
    act === 'confirm' &&
    governance.governed &&
    !claimLooseningProof(standing, !NEVER_ON_THE_MINUTE_FILES.has(path), !NEVER_ON_THE_MINUTE_FILES.has(path))
  )
    return refuse(
      stepUpRefusal(`putting this change to ${path} into effect needs a passkey confirmation for it`, capability, true),
    );
  return { allowed: true };
}

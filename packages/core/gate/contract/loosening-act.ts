import { ApiError, jsonResponse, type PlainApiResponse } from '@ferretry/kernel/contract';
import { actCovers, coverAct, markProofClaimed } from './claimed-standings.ts';
import type { OwnerOnlyCall } from './owner-only.ts';
import { STEP_UP_ACTS, STEP_UP_REQUIRED_CODE, type StepUpRequiredBody } from './policy.ts';
import { isFerretCall } from './standing.ts';

/** An open loosening act: `end` closes it (always, in a `finally`). */
export interface LooseningAct {
  /**
   * Whether a governed caller's proof covers the act RIGHT NOW (`false` at the machine, where nothing is claimed, and
   * `false` once the act ended): read from Gate's live mark every time, never copied.
   */
  readonly covered: boolean;
  end(): void;
}

/** The act could not open: what the caller is answered, before anything was written. */
export interface LooseningActRefused {
  readonly refused: PlainApiResponse;
}

/**
 * ONE request that writes several owners' files as ONE act — the first-run import and the clone — confirmed by ONE
 * passkey proof (docs/config-files.md rule 4, docs/grants.md).
 *
 * Gate's config judge spends a proof on the first loosening it lets through, so a request that writes two loosening
 * files (an import's settings, then Runtimes' set with a new instructions item) was held part-way: the first owner's
 * file landed and the rest was thrown. This claims the proof UP FRONT, before the act writes anything, and while the
 * act is open every loosening of THIS request rides on that one claim; `end` closes it, so nothing the request spawns
 * later rides on it.
 *
 * - A ferret is refused outright (an agent never confirms a loosening).
 * - Somebody at the machine (`governed: false`) claims nothing: the judge lets their loosening through anyway.
 * - A governed caller without a fresh proof PROVED FOR `loosen-config` that already existed at admission (a proof for
 *   another act, or for none, is not one) is answered
 *   `403 grant_step_up_required` with the `loosen-config` act BEFORE anything is written, so the carrier asks for the
 *   passkey and sends the same request again. An unlock alone is never a fresh proof.
 *
 * Fail closed: a governed standing with no claim function is refused. One proof is one act: an act that then fails has
 * used the proof up, as {@link claimOwnerOnly}'s does.
 * With `subject`, only a proof challenged for that immutable staged id is claimed; imports and clones omit it.
 * `summary` (daemon-made words, see {@link approvalWords}) rides in the demand so the passkey window can say WHAT it approves;
 * it is only ever carried together with a `subject` (bound to one staged change), never for an import or a clone.
 */
export function openLooseningAct(
  call: OwnerOnlyCall,
  act: string,
  subject?: string,
  summary?: string,
): LooseningAct | LooseningActRefused {
  if (isFerretCall(call)) throw new ApiError(403, `a ferret cannot ${act}; the owner does`, 'forbidden');
  if (call.governance?.governed !== true) return { covered: false, end: () => undefined };
  const claim = call.claimFreshStepUp;
  // The NAMED proof: a passkey proved for another act (or for none) never confirms an import (Access takes a stamped proof
  // only for the act it names; an unstamped claim would take any).
  if (claim?.(STEP_UP_ACTS.loosenConfig, subject) !== true)
    return {
      refused: jsonResponse(
        {
          error: `to ${act} from this device, confirm with a passkey: it changes settings that need your OK, and one passkey covers all of it`,
          code: STEP_UP_REQUIRED_CODE,
          demand: {
            capability: 'fleet',
            axis: 'configure',
            act: STEP_UP_ACTS.loosenConfig,
            ...(subject === undefined ? {} : { subject }),
            ...(subject === undefined || summary === undefined || summary === '' ? {} : { summary }),
          },
        } satisfies StepUpRequiredBody,
        403,
      ),
    };
  markProofClaimed(claim);
  const end = coverAct(claim);
  // LIVE: read from Gate's own mark each time, so an act that has ended never reports itself covered from a stale copy.
  return {
    get covered(): boolean {
      return actCovers(claim);
    },
    end,
  };
}

/** The most characters the passkey window's words may hold (`StepUpDemandSchema.summary`). */
const APPROVAL_WORDS_MAX = 256;

/**
 * The words a passkey window shows for ONE staged change: its lines (what the change is, then its first consequences), each
 * flattened to a single line (a line break, tab or control character inside a name or label becomes a space, so a name cannot
 * make a line of its own), joined by a line break, WHOLE lines only up to ${APPROVAL_WORDS_MAX} characters: a line that does not fit
 * is left out, never cut inside a word or a host. A first line that alone is too long is cut with an ellipsis. Text only.
 */
export function approvalWords(lines: readonly (string | undefined)[]): string | undefined {
  const flat = lines
    .map(line =>
      (line ?? '')
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is taken out
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, ' ')
        .replace(/ {2,}/gu, ' ')
        .trim(),
    )
    .filter(line => line !== '');
  const [first, ...rest] = flat;
  if (first === undefined) return undefined;
  let words = first.length > APPROVAL_WORDS_MAX ? `${first.slice(0, APPROVAL_WORDS_MAX - 1)}…` : first;
  for (const line of rest) {
    const next = `${words}\n${line}`;
    if (next.length > APPROVAL_WORDS_MAX) break;
    words = next;
  }
  return words;
}

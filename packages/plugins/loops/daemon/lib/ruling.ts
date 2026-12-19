/**
 * Writing a ruling (E9; pure). What a ruling "weighed" is the PROOF it was decided on, and a re-raise reopens the issue only with
 * proof no ruling on that issue has weighed. So the proof a ruling records is the ruled finding's OWN evidence, whatever evidence
 * the person ruling was given, and the PROOF of the other OPEN findings raised on the same issue (a ruling is on the issue, made
 * after those were shown). Leaving the finding's own out would let the very finding that was ruled on reopen its own dispute
 * next round as "new" proof. The finding is the one the store holds (`RoundStore.addRuling` loads it), never a copy.
 *
 * The row is locked and read whole, so it is BOUNDED: the sibling proof is copied newest first only while `evidence_seen` stays
 * under `EVIDENCE_SEEN_BUDGET`, then one marker piece says how many pieces were left out. Proof that did not fit was not weighed,
 * so it is NOT seen and re-opens the issue if raised again (fail-safe: never hold on proof the ruling did not weigh). A closed
 * (fixed or addressed) finding is not a sibling: a regression of it must open again.
 */
import {
  type Evidence,
  type Finding,
  type Ruling,
  RulingSchema,
  RulingWordsSchema,
  evidenceKey,
  proofOf,
} from '../../contract/index.ts';

/** The most bytes (as JSON text) one ruling's `evidence_seen` may hold once its own pieces are in: well under a page of rulings. */
export const EVIDENCE_SEEN_BUDGET = 64 * 1024;
/** Room kept for the marker piece, so the whole list still fits the budget. */
const MARKER_ROOM = 128;

/** What a piece costs in the stored array: its JSON text and the comma after it. */
const weigh = (piece: Evidence): number => Buffer.byteLength(JSON.stringify(piece)) + 1;

/** The piece that says how many sibling proof pieces the ruling did not copy. It is code reading, so it is never proof. */
const markerOf = (left: number): Evidence => ({ kind: 'code-reading', detail: `${String(left)} more not copied` });

/**
 * The evidence of the ruled finding then the evidence given (each exact piece once, all kept as before), then the siblings' PROOF
 * pieces newest first while the budget holds, then one marker piece when any was left out.
 */
const evidenceWeighed = (
  finding: Finding,
  siblings: readonly Finding[],
  given: readonly Evidence[],
): readonly Evidence[] => {
  const seen = new Set<string>();
  const fresh = (piece: Evidence): boolean => {
    const key = evidenceKey(piece);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const own = [...finding.evidence, ...given].filter(fresh);
  const candidates = siblings
    .flatMap(sibling => proofOf(sibling))
    .reverse()
    .filter(fresh);
  const room = EVIDENCE_SEEN_BUDGET - MARKER_ROOM - own.reduce((sum, piece) => sum + weigh(piece), 0);
  // The first piece that does not fit ends the copying: everything older than it is left out too.
  const running = candidates.reduce<number[]>((sums, piece) => [...sums, (sums.at(-1) ?? 0) + weigh(piece)], []);
  const fitting = running.findIndex(total => total > room);
  const copied = fitting === -1 ? candidates : candidates.slice(0, fitting);
  const left = candidates.length - copied.length;
  return [...own, ...copied, ...(left === 0 ? [] : [markerOf(left)])];
};

/** What the person ruling says: which finding (by its id), the round, who, why, and the evidence they were shown. */
export interface RulingRequest {
  readonly findingId: string;
  readonly round: number;
  readonly ruledBy: string;
  readonly reason: string;
  readonly given?: readonly Evidence[];
}

export interface RulingInput extends Omit<RulingRequest, 'findingId'> {
  readonly finding: Finding;
  /** Every OTHER OPEN finding raised on the same issue so far: the ruling is on the issue, so the person ruling was shown their proof (copied up to the budget). */
  readonly siblings?: readonly Finding[];
}

/** The locked ruling, parsed by the round rules' own `RulingSchema` (so a blank reason or a bad round is refused there). */
export const buildRuling = (input: RulingInput): Ruling => {
  const words = RulingWordsSchema.parse({ ruledBy: input.ruledBy, reason: input.reason, given: input.given ?? [] });
  return RulingSchema.parse({
    finding: input.finding,
    round: input.round,
    ruledBy: words.ruledBy,
    reason: words.reason,
    evidenceSeen: evidenceWeighed(input.finding, input.siblings ?? [], words.given),
  });
};

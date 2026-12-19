/**
 * Writing a ruling (E9; pure). What a ruling "weighed" is the PROOF it was decided on, and a re-raise reopens the issue only with
 * proof no ruling on that issue has weighed. So the proof a ruling records is the ruled finding's OWN evidence, the evidence of
 * every other finding already raised on the same issue (a ruling is on the issue, made after those were shown) and whatever
 * evidence the person ruling was given. Leaving the finding's own out would let the very finding that was ruled on reopen its
 * own dispute next round as "new" proof. The finding is the one the store holds (`RoundStore.addRuling` loads it), never a copy.
 */
import {
  type Evidence,
  type Finding,
  type Ruling,
  RulingSchema,
  RulingWordsSchema,
  evidenceKey,
} from '../../contract/index.ts';

/** The evidence of the ruled finding followed by the evidence given, each exact piece once, in the order first seen. */
const evidenceWeighed = (
  finding: Finding,
  siblings: readonly Finding[],
  given: readonly Evidence[],
): readonly Evidence[] => {
  const seen = new Set<string>();
  return [...finding.evidence, ...siblings.flatMap(sibling => sibling.evidence), ...given].filter(piece => {
    const key = evidenceKey(piece);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  /** Every OTHER finding raised on the same issue so far: the ruling is on the issue, so the person ruling was shown all of its proof. */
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

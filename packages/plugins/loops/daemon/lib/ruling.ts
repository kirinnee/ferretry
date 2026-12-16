/**
 * Writing a ruling (E9; pure). What a ruling "weighed" is the PROOF it was decided on, and a re-raise reopens the issue only with
 * proof no ruling on that issue has weighed. So the proof a ruling records is the ruled finding's OWN evidence plus whatever
 * evidence the person ruling was given: leaving the finding's own out would let the very finding that was ruled on reopen its
 * own dispute next round as "new" proof.
 */
import { type Evidence, type Finding, type Ruling, RulingSchema, evidenceKey } from '../../contract/index.ts';

/** The evidence of the ruled finding followed by the evidence given, each exact piece once, in the order first seen. */
const evidenceWeighed = (finding: Finding, given: readonly Evidence[]): readonly Evidence[] => {
  const seen = new Set<string>();
  return [...finding.evidence, ...given].filter(piece => {
    const key = evidenceKey(piece);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export interface RulingInput {
  readonly finding: Finding;
  readonly round: number;
  readonly ruledBy: string;
  readonly reason: string;
  readonly given?: readonly Evidence[];
}

/** The locked ruling, parsed by the round rules' own `RulingSchema` (so a blank reason or a bad round is refused there). */
export const buildRuling = (input: RulingInput): Ruling =>
  RulingSchema.parse({
    finding: input.finding,
    round: input.round,
    ruledBy: input.ruledBy,
    reason: input.reason,
    evidenceSeen: evidenceWeighed(input.finding, input.given ?? []),
  });

/**
 * THE WEIGHING. After the reviews one fresh ferret, the dampener, says of EVERY finding where it goes, and writes what the next
 * builder is told. It proposes; the program holds it to four rules (`weighingProblems`), so a real fault cannot disappear quietly:
 *  1. every finding of the round is placed exactly once, and every open need no reviewer spoke about is settled;
 *  2. a need stands on proof (a failing test, an exact input, a missed goal, a broken written rule): the reviewer's, or the one the
 *     dampener found itself for a finding that was only read in the code. Without any it is a small note;
 *  3. a PROVED finding about a goal of the plan, about security or about data is never lowered to a small note;
 *  4. a finding is merged only into one that is itself placed as a need or a note.
 * A small note never starts a round: it is listed for the owner with the result.
 */
import { z } from 'zod';
import { proofOf } from '../round/classify.ts';
import type { Finding } from '../round/finding.ts';
import { ShaSchema } from '../round/judge.ts';
import { FindingIdSchema, MAX_FINDINGS_PER_ROUND } from '../rounds.ts';

const Words = (max: number) => z.string().trim().min(1).max(max);

export const PlaceSchema = z.discriminatedUnion('place', [
  z.strictObject({
    place: z.literal('need'),
    finding: FindingIdSchema,
    /** Whom it hurts and when, in one sentence. */
    why: Words(600),
    /** What must be true in the next build, so that this is gone. The builder turns it into a test. */
    mustHold: Words(600),
    /** The proof the dampener found itself, for a finding whose reviewer had only read the code. */
    proof: z.strictObject({ kind: z.enum(['test', 'input']), detail: Words(2000) }).optional(),
    /** A tool of the quick fix makes it right (format, import order). Nothing with logic. */
    mechanical: z.literal(true).optional(),
  }),
  z.strictObject({ place: z.literal('note'), finding: FindingIdSchema, why: Words(600), line: Words(200) }),
  z.strictObject({ place: z.literal('merged'), finding: FindingIdSchema, into: FindingIdSchema }),
]);
export type Place = z.infer<typeof PlaceSchema>;

export const WeighRequestSchema = z.strictObject({
  sha: ShaSchema,
  /** The needs in the order they matter: the first is the first the builder reads. */
  places: z.array(PlaceSchema).max(MAX_FINDINGS_PER_ROUND),
  /** The open needs of earlier rounds no reviewer spoke about: is it gone from this build, and how was that seen? */
  earlier: z
    .array(z.strictObject({ finding: FindingIdSchema, gone: z.boolean(), how: Words(600) }))
    .max(MAX_FINDINGS_PER_ROUND)
    .default([]),
  /** What this build got right and the next one must keep. */
  keep: z.array(Words(300)).max(20).default([]),
});
export type WeighRequest = z.infer<typeof WeighRequestSchema>;

/** About a goal, security or data, whoever proved it. */
const aboutWhatMatters = (finding: Finding): boolean =>
  finding.lens === 'security' || finding.lens === 'data' || proofOf(finding).some(each => each.kind === 'goal');

/** Proved, and about a goal, security or data. */
export const cannotBeLowered = (finding: Finding): boolean => proofOf(finding).length > 0 && aboutWhatMatters(finding);

export const weighingProblems = (input: {
  readonly weighing: WeighRequest;
  /** Every finding of this round, as the reviewers sent them. */
  readonly findings: readonly Finding[];
  /** Open needs of earlier rounds that no reviewer of this round addressed. */
  readonly unsettled: readonly string[];
}): readonly string[] => {
  const { weighing } = input;
  const known = new Map(input.findings.map(finding => [finding.id, finding]));
  const placed = new Map<string, Place>();
  const problems: string[] = [];
  for (const place of weighing.places) {
    if (!known.has(place.finding)) problems.push(`${place.finding} is not a finding of this round`);
    else if (placed.has(place.finding)) problems.push(`${place.finding} is placed twice`);
    else placed.set(place.finding, place);
  }
  for (const id of known.keys()) if (!placed.has(id)) problems.push(`${id} has no place: need, note or merged`);
  for (const [id, place] of placed) {
    const finding = known.get(id);
    if (finding === undefined) continue;
    if (place.place === 'merged') {
      const into = placed.get(place.into);
      if (place.into === id || into === undefined || into.place === 'merged')
        problems.push(`${id} is merged into ${place.into}, which is neither a need nor a note of this round`);
      else if (into.place === 'note' && cannotBeLowered(finding))
        problems.push(
          `${id} is proved and about a goal, security or data: it cannot disappear into the small note ${place.into}`,
        );
      // A tool's green run closes a mechanical need with everything merged into it, and no reviewer looks again.
      else if (into.place === 'need' && into.mechanical === true && aboutWhatMatters(finding))
        problems.push(
          `${id} is about a goal, security or data: it cannot be merged into ${place.into}, which only tools put right`,
        );
    }
    if (place.place === 'need' && place.mechanical === true && aboutWhatMatters(finding))
      problems.push(`${id} is about a goal, security or data: no tool alone puts it right, so it is not mechanical`);
    if (place.place === 'need' && place.proof === undefined && proofOf(finding).length === 0)
      problems.push(
        `${id} has no proof: add the failing test or the exact input as its \`proof\`, or place it as a small note`,
      );
    if (place.place === 'note' && cannotBeLowered(finding))
      problems.push(`${id} is proved and about a goal, security or data: it is a need, not a small note`);
  }
  const open = new Set(input.unsettled);
  const settled = new Set<string>();
  for (const each of weighing.earlier) {
    if (!open.has(each.finding)) problems.push(`${each.finding} is not an open need nobody spoke about`);
    else if (settled.has(each.finding)) problems.push(`${each.finding} is settled twice`);
    else settled.add(each.finding);
  }
  for (const id of open)
    if (!settled.has(id)) problems.push(`${id} is an open need of an earlier round: say if it is gone`);
  return problems;
};

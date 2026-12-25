/**
 * THE ONE REVIEW a fresh builder starts from: written by the program out of the weighing, so it never says more than was weighed and
 * never grows past two pages. What does not fit is counted and read with the round's own page, never silently left out.
 */
import type { Finding } from '../round/finding.ts';
import type { RedesignRequest } from './book.ts';

/** Two pages of plain text. */
export const REVIEW_BUDGET = 12_000;

export interface OpenNeed {
  readonly finding: Finding;
  readonly round: number;
  readonly why: string;
  readonly mustHold: string;
  /** The dampener's own proof, when the reviewer had none. */
  readonly proof?: { readonly kind: string; readonly detail: string } | undefined;
}

export const reviewText = (input: {
  readonly keep: readonly string[];
  /** This round's needs first, in the dampener's order, then the older ones still open. */
  readonly needs: readonly OpenNeed[];
  /** What earlier rounds demanded and this build already had right: it must stay so. */
  readonly settled: readonly string[];
  /** Checks that were red, with the end of what they said (a round that failed before any review). */
  readonly red: readonly { readonly name: string; readonly tail: string }[];
  readonly design: RedesignRequest | undefined;
  /** Why the checkpointer said that the goals can still be reached; absent when it was not asked after that round. */
  readonly goOn?: string | undefined;
  readonly showCommand: string;
}): string => {
  const place = ({ file, line }: Finding): string =>
    file === undefined ? '' : ` (${file}${line === undefined ? '' : `:${String(line)}`})`;
  const design =
    input.design?.answer === 'new'
      ? `THE DESIGN IS NEW. Build it this way:\n${input.design.page}\nWhy: ${input.design.why}`
      : 'The approach stays as the plan has it.';
  const needs = input.needs.map(
    (need, index) =>
      `${String(index + 1)}. ${need.finding.text}${place(need.finding)}\n   Why it matters: ${need.why}\n   Must hold: ${need.mustHold}\n   Shown by: ${[...(need.proof === undefined ? [] : [need.proof]), ...need.finding.evidence].map(each => `${each.kind}: ${each.detail}`).join(' | ')}`,
  );
  const red = input.red.map(check => `- ${check.name}\n${check.tail}`);
  const hold = [...input.keep, ...input.settled].map(each => `- ${each}`);
  const goOn =
    input.goOn === undefined
      ? []
      : [`THE GOALS CAN STILL BE REACHED, as another ferret judged after the last round: ${input.goOn}`];
  let left = REVIEW_BUDGET - design.length - goOn.join('').length;
  let cut = 0;
  /** Needs first, then red checks, then what must stay: when room runs out, the least weighty is what is only counted. */
  const fit = (lines: readonly string[]): readonly string[] =>
    lines.filter(line => {
      if (line.length > left) {
        cut += 1;
        return false;
      }
      left -= line.length;
      return true;
    });
  const [keptNeeds, keptRed, keptHold] = [fit(needs), fit(red), fit(hold)];
  return [
    design,
    ...goOn,
    ...(keptNeeds.length === 0 ? [] : [`WHAT WAS WRONG, the weightiest first:\n${keptNeeds.join('\n')}`]),
    ...(keptRed.length === 0 ? [] : [`CHECKS THAT STAYED RED:\n${keptRed.join('\n')}`]),
    ...(keptHold.length === 0 ? [] : [`WHAT WAS RIGHT AND MUST STAY RIGHT:\n${keptHold.join('\n')}`]),
    ...(cut === 0 ? [] : [`${String(cut)} more did not fit here: read them with \`${input.showCommand}\`.`]),
  ].join('\n\n');
};

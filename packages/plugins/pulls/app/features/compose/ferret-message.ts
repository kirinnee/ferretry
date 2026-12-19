/**
 * What a quote sent to a ferret says, and which ferret it goes to. PURE: text in, text out. The quote is a stranger's
 * words (a description, a comment, a diff line) and goes into a message as plain text, cleaned and bounded by `quoteOf`
 * the same way a quote into a comment is; the pull request's address is only ever an `https://github.com` one.
 */
import type { FerretChoicesAnswer } from '../../../contract/index.ts';
import { safeGithubUrl } from '../threads/place.ts';
import { type DiffRange, quoteOf } from './quote.ts';

/** The most characters one message to a ferret carries (a quote is at most 4,000; the rest is the person's note). */
export const MAX_FERRET_MESSAGE = 20_000;

/**
 * The start of a message: where the quote is from (`octo/demo#7` and its link), then the quote itself (a diff selection
 * headed by `path:line`), then a blank line to write the note on.
 */
export function ferretMessage(from: {
  readonly repo: string;
  readonly number: number;
  readonly pullUrl: string;
  readonly selected: string;
  readonly range?: DiffRange;
}): string {
  const quote = quoteOf(from.selected, from.range);
  if (quote === '') return '';
  const link = safeGithubUrl(from.pullUrl);
  const where = `${from.repo}#${String(from.number)}${link === undefined ? '' : ` ${link}`}`;
  return `About ${where}\n\n${quote}\n\n`;
}

/**
 * The ferret a message goes to, from the choices read: the one the person picked while it is still on the list, else the
 * one working on the pull request's branch (named only when it is the only one), else nobody yet (the person picks).
 */
export function chosenFerret(answer: FerretChoicesAnswer, picked: string | undefined): string | undefined {
  if (picked !== undefined && answer.ferrets.some(ferret => ferret.id === picked)) return picked;
  return answer.preferred;
}

/** Said under a ferret in the picker: whether it is on this branch and whether it is busy. */
export function ferretNote(ferret: FerretChoicesAnswer['ferrets'][number]): string {
  return [ferret.onBranch ? 'on this branch' : undefined, ferret.working ? 'working' : undefined]
    .filter((part): part is string => part !== undefined)
    .join(', ');
}

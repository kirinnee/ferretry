/**
 * What a quote sent to a ferret says, and which ferret it goes to. PURE: text in, text out. The quote is a stranger's
 * words (a description, a comment, a diff line) and goes into a message as plain text, cleaned and bounded by `ferretQuoteOf`
 * the same way a quote into a comment is; the pull request's address is only ever an `https://github.com` one.
 */
import type { FerretChoicesAnswer } from '../../../contract/index.ts';
import { safeGithubUrl } from '../threads/place.ts';
import { type DiffRange, ferretQuoteOf } from './quote.ts';

/** The most characters one message to a ferret carries (a quote is at most 4,000; the rest is the person's note). */
export const MAX_FERRET_MESSAGE = 20_000;

/**
 * The start of a message: where the quote is from (our reference, with the file and lines of a diff selection, and the pull
 * request's link), then the quote itself, then a blank line to write the note on.
 */
export function ferretMessage(from: {
  readonly repo: string;
  readonly number: number;
  readonly pullUrl: string;
  readonly selected: string;
  readonly range?: DiffRange;
}): string {
  const link = safeGithubUrl(from.pullUrl);
  const quote = ferretQuoteOf(from.selected, { repo: from.repo, number: from.number }, from.range, link);
  return quote === '' ? '' : `${quote}\n\n`;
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

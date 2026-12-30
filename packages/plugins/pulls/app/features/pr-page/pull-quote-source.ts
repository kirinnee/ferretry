/**
 * What a part of a pull request page says to the app's own Quote button: "these words are from pull request N of this repo".
 * The reference is written by `formatReference`; a repository name the grammar cannot write says nothing, so no button is
 * offered from it, and a name is never made up. The words are GitHub's (a title, a branch, a check), never the person's.
 */
import { formatReference, type QuoteSourceOf } from '@ferretry/app';
import { NOT_AN_ORDER } from '../../lib/quoted-words.ts';

/** The source of a pull request's own words (header, checks, a list row), or nothing when its reference cannot be written. */
export function pullQuoteSource(
  daemon: string,
  repo: { readonly owner: string; readonly name: string },
  number: number,
): QuoteSourceOf | undefined {
  try {
    const token = formatReference({ kind: 'pull', repo: `${repo.owner}/${repo.name}`, number });
    return { daemon, token, note: NOT_AN_ORDER };
  } catch {
    return undefined;
  }
}

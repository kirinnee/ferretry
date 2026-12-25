import type { Document } from 'durian-hypermedia';
import { type Inline, mapProseRuns } from './with-references.ts';

/**
 * A TASK'S GLOSSARY, LAID OVER DURIAN'S PARSED TREE AS ITS OWN HOST INLINE. One `InlineDef` (`glossary-term.tsx`) names the
 * pattern (every term the task spelled out, escaped, whole words, any case, an optional plural) and the React component that
 * draws a match; this walks the prose of the document and makes each match a Durian `ref` node, exactly as `withReferences`
 * does for our reference grammar. Nothing is written into the DOM after Durian drew it: React owns every term, so a re-render
 * or a live rewrite of the text can neither destroy a term the reader is on nor leave a deleted word behind.
 *
 * EVERY USE IS MARKED, not the first per term. A first-use rule would need a registry shared by the task's separate
 * documents, which are read in a worker one at a time and answer in no fixed order; "every use" is the same answer whatever
 * the order, and a rewrite of one text never moves a mark into or out of another.
 *
 * Only prose text is read. Code spans and fences are not text nodes (they are `code` nodes and parts), a link is not walked,
 * and a heading is left as a heading: a term inside any of them reaches the reader as written.
 */

/** What a term node carries to its component: the term as the task spells it, and what it means. */
export interface TermData {
  readonly term: string;
  readonly aliases?: readonly string[];
  readonly meaning: string;
  readonly from?: string;
}

/** What a term node carries to its component: the term, what it means, and the epoch of the document it was made for (`glossary-term.tsx`: a tip opened under another epoch is closed). */
export interface TermNode extends TermData {
  readonly epoch: string;
}

/** The part of an `InlineDef` the walk reads. */
export interface TermInline {
  readonly name: string;
  readonly match: RegExp;
  readonly parse: (match: RegExpExecArray) => TermData;
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** The terms that can be marked: trimmed, not empty, the first of any two that differ only by case; longest first so `cache miss` wins over `cache`. */
export function usableTerms(terms: readonly TermData[]): readonly TermData[] {
  const seen = new Set<string>();
  const kept: TermData[] = [];
  for (const entry of terms)
    for (const name of [entry.term, ...(entry.aliases ?? [])]) {
      const term = name.trim();
      const key = term.toLowerCase();
      if (term === '' || seen.has(key)) continue;
      seen.add(key);
      kept.push({ term, meaning: entry.meaning, ...(entry.from === undefined ? {} : { from: entry.from }) });
    }
  return kept.sort((a, b) => b.term.length - a.term.length);
}

/**
 * The pattern for a task's terms: one alternation, one capture group per term, case-insensitive, whole words (a letter,
 * digit or underscore beside it is no match), with the plural a reader would write (`cache` / `caches`). No `g` or `y`
 * flag: Durian's own definition rule. `null` when the task has no usable term.
 */
export function termMatch(
  terms: readonly TermData[],
): { readonly match: RegExp; readonly kept: readonly TermData[] } | null {
  const kept = usableTerms(terms);
  if (kept.length === 0) return null;
  const alternation = kept.map(entry => `(${escapeRegex(entry.term)})`).join('|');
  return {
    match: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternation})(?:e?s)?(?![\\p{L}\\p{N}_])`, 'iu'),
    kept,
  };
}

/** Splits one run of prose into text and term nodes. */
function splitRun(run: readonly Inline[], inline: TermInline, epoch: string): readonly Inline[] {
  const value = run.map(node => node.v ?? '').join('');
  const finder = new RegExp(inline.match.source, `${inline.match.flags.replace(/[gy]/gu, '')}g`);
  const out: Inline[] = [];
  let cursor = 0;
  for (let found = finder.exec(value); found !== null; found = finder.exec(value)) {
    if (found.index > cursor) out.push({ t: 'text', v: value.slice(cursor, found.index) });
    out.push({ t: 'ref', name: inline.name, text: found[0], data: { ...inline.parse(found), epoch } });
    cursor = found.index + found[0].length;
  }
  if (out.length === 0) return run;
  if (cursor < value.length) out.push({ t: 'text', v: value.slice(cursor) });
  return out;
}

/** The document with every use of the glossary's terms in its prose made a term node. Pure: the input is not changed. */
export function withTerms(doc: Document, inline: TermInline, epoch: string): Document {
  return mapProseRuns(doc, run => splitRun(run, inline, epoch), false);
}

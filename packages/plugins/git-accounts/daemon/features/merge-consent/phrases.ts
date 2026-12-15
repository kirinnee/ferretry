/**
 * Reads a repository's CLAUDE.md (or AGENTS.md) for a standing "ferrets may merge". Pure: text in, one line or nothing out.
 *
 * It fails CLOSED, because a ferret can edit this file and a loose reading would let a stray sentence be a yes:
 * - a line counts only when it plainly gives leave (`you may merge`, `ferrets may merge`, `may merge pull requests`, …);
 * - a line with any condition in it (`only`, `if`, `when`, `after`, `unless`, `ask`, `approval`, …) does not count, since
 *   nothing here can check the condition. Ferrets that need one are asked each time instead;
 * - ANY line about merging that says no (`never merge`, `may not merge`, `do not merge`, `don't merge`) vetoes the whole
 *   file, wherever it is;
 * - text inside a code fence or an HTML comment is an example or a note, never a rule.
 */

export interface ConsentLine {
  /** 1-based line number in the file. */
  readonly line: number;
  /** The line as written, trimmed and cut to 300 characters. */
  readonly text: string;
}

const GRANT = [/^(?:you|ferrets?|agents?|AI|Claude|Codex|assistants?)\s+may\s+merge\b/iu] as const;

const NEGATION =
  /\b(?:never|not|no|cannot|can't|cant|don't|dont|doesn't|won't|mustn't|shouldn't|forbid\w*|prohibit\w*|disallow\w*)\b|n't\b/iu;
const MERGING = /\bmerg(?:e|es|ed|ing)\b/iu;
const CONDITION =
  /\b(?:only|unless|if|when|whenever|after|before|once|until|provided|except|ask|asks|approval|approve[sd]?|permission|confirm\w*|review\w*|green|passing|ci|checks?|with|without|but)\b/iu;

/** The line number and text a file's rule is, after the code fences and comments are taken out. */
function rules(text: string): readonly (ConsentLine & { readonly original: string })[] {
  const out: (ConsentLine & { readonly original: string })[] = [];
  let fence: string | undefined;
  let comment = false;
  let quote = false;
  const lines = text.split(/\r?\n/u);
  for (let at = 0; at < lines.length; at += 1) {
    const raw = lines[at] as string;
    if (/^\s*>/u.test(raw)) {
      quote = true;
      continue;
    }
    if (quote) {
      if (raw.trim() === '') quote = false;
      else continue;
    }
    if (/^(?: {4}|\t)/u.test(raw)) continue;
    const opener = /^\s*(`{3,}|~{3,})/u.exec(raw);
    if (fence !== undefined) {
      if (
        opener !== null &&
        (opener[1] as string).startsWith(fence[0] as string) &&
        (opener[1] as string).length >= fence.length
      )
        fence = undefined;
      continue;
    }
    if (opener !== null) {
      fence = opener[1] as string;
      continue;
    }
    let kept = raw;
    if (comment) {
      const end = kept.indexOf('-->');
      if (end < 0) continue;
      comment = false;
      kept = kept.slice(end + 3);
    }
    kept = kept.replace(/<!--.*?-->/gu, '');
    const open = kept.indexOf('<!--');
    if (open >= 0) {
      comment = true;
      kept = kept.slice(0, open);
    }
    // Markdown dressing: list marks, quotes, headings, emphasis, code ticks and links' brackets.
    const plain = kept
      .replace(/^\s*(?:[-*+>]\s+|\d+[.)]\s+|#{1,6}\s+)+/u, '')
      .replace(/[*_`~]/gu, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
      .trim();
    if (plain !== '') out.push({ line: at + 1, text: plain, original: raw.trim().slice(0, 300) });
  }
  return out;
}

/** What one file says about ferrets merging: a line that says no (which beats everything), and the first plain grant. */
export interface MergeLines {
  readonly veto: boolean;
  readonly grant?: ConsentLine;
}

export function readMergeLines(text: string): MergeLines {
  const lines = rules(text);
  const veto = lines.some(entry => MERGING.test(entry.text) && NEGATION.test(entry.text));
  const grant = lines.find(entry => GRANT.some(pattern => pattern.test(entry.text)) && !CONDITION.test(entry.text));
  return { veto, ...(grant === undefined ? {} : { grant: { line: grant.line, text: grant.original } }) };
}

/**
 * The first line that gives ferrets standing leave to merge, or `undefined` (no such line, or a line that says no).
 * A veto anywhere in the file wins over a grant.
 */
export function standingMergeLine(text: string): ConsentLine | undefined {
  const read = readMergeLines(text);
  return read.veto ? undefined : read.grant;
}

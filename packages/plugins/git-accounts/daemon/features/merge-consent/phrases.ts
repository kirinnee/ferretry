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

/** One Markdown line with its containers (quote marks, list marks, indentation) peeled off. */
interface Peeled {
  /** Whether a block quote mark was among the containers, at any depth (`> `, `- > `, `1. > `, …). */
  readonly quoted: boolean;
  /** The column the first container or word starts at. */
  readonly indent: number;
  /** Each list mark met: where it stands and where its item's content starts. */
  readonly marks: readonly { readonly col: number; readonly content: number }[];
  /** The line's own text once every container is off. */
  readonly text: string;
  /** Indented code inside a list mark: more than four spaces after it. */
  readonly code: boolean;
}

const LIST_MARK = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/u;

/** Peels quote marks, list marks and indentation, in any order and depth, so a rule is judged by its own text and its containers. */
function peel(raw: string): Peeled {
  let pos = 0;
  let col = 0;
  let quoted = false;
  let code = false;
  let indent = -1;
  const marks: { col: number; content: number }[] = [];
  const spaces = (): number => {
    const from = col;
    while (raw[pos] === ' ' || raw[pos] === '\t') {
      col += raw[pos] === '\t' ? 4 - (col % 4) : 1;
      pos += 1;
    }
    return col - from;
  };
  for (;;) {
    spaces();
    if (indent < 0) indent = col;
    const rest = raw.slice(pos);
    if (rest.startsWith('>')) {
      quoted = true;
      pos += 1;
      col += 1;
      if (raw[pos] === ' ') {
        pos += 1;
        col += 1;
      }
      continue;
    }
    const mark = LIST_MARK.exec(rest);
    if (mark === null) break;
    const markCol = col;
    pos += mark[0].length;
    col += mark[0].length;
    const gap = spaces();
    // A mark followed by five or more spaces starts the item with an indented code block.
    marks.push({ col: markCol, content: col - (gap >= 5 ? gap - 1 : 0) });
    if (gap >= 5) {
      code = true;
      break;
    }
  }
  return { quoted, indent: Math.max(indent, 0), marks, text: raw.slice(pos), code };
}

const FENCE_OPENER = /^(`{3,}|~{3,})/u;
const FENCE_CLOSER = /^(`{3,}|~{3,})\s*$/u;
const HEADING = /^#{1,6}\s+/u;

/** The line number and text a file's rule is, after code (fenced or indented, in lists or not), quotes and comments are taken out. */
function rules(text: string): readonly (ConsentLine & { readonly original: string })[] {
  const out: (ConsentLine & { readonly original: string })[] = [];
  let fence: string | undefined;
  let comment = false;
  let quote = false;
  /** The content column of each list item still open, innermost last. */
  let items: number[] = [];
  const lines = text.split(/\r?\n/u);
  for (let at = 0; at < lines.length; at += 1) {
    const raw = lines[at] as string;
    if (raw.trim() === '') {
      quote = false;
      continue;
    }
    const line = peel(raw);
    const body = line.text.trimStart();
    if (fence !== undefined) {
      const closer = FENCE_CLOSER.exec(body);
      if (
        closer !== null &&
        line.marks.length === 0 &&
        (closer[1] as string).startsWith(fence[0] as string) &&
        (closer[1] as string).length >= fence.length
      )
        fence = undefined;
      continue;
    }
    // A list item ends where a line no longer reaches its content column; a lazy line only ever shrinks the nesting,
    // which makes MORE lines code, never fewer.
    const first = line.marks[0];
    items = items.filter(content => (first === undefined ? line.indent : first.col) >= content);
    const base = items.length === 0 ? 0 : (items[items.length - 1] as number);
    const indentedCode = line.code || (first === undefined ? line.indent >= base + 4 : first.col >= base + 4);
    for (const mark of line.marks) items.push(mark.content);
    const opener = FENCE_OPENER.exec(body);
    if (opener !== null && !indentedCode) {
      fence = opener[1] as string;
      quote = line.quoted;
      continue;
    }
    if (!line.quoted && (line.marks.length > 0 || HEADING.test(body))) quote = false;
    if (line.quoted) {
      quote = true;
      continue;
    }
    if (quote || indentedCode) continue;
    let kept = line.text;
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
    // Markdown dressing that is left: headings, emphasis, code ticks and links' brackets.
    const plain = kept
      .replace(HEADING, '')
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

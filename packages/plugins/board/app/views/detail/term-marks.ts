/**
 * THE GLOSSARY'S MARKS, MADE ON WHAT IS ON SCREEN. A term of a task is drawn with a dotted underline the first time any
 * text on the task uses it, as a link to `#fy-term-<n>` that `TermLayer` answers with the meaning. The mark is put on the
 * RENDERED text nodes, after the document was drawn, and never into the source: a term inside a fence's info line or its
 * code, or a word the Durian reader would take for markup, must reach the reader exactly as written, and what a document
 * is compared by ("changed since you last read it") is its source and nothing a glossary added.
 *
 * Only the task's own prose gets a mark (inside `.fy-work-prose`, outside the Terms table and the changed-since view; a
 * heading, a badge or a label is never marked): a text node inside code, a code block, a link, a button, a Durian part (a terminal, a chart) or
 * the term's own tip is left alone. A text node is SPLIT, never replaced, so the node the renderer made stays in its place
 * holding what comes before the term and the renderer's own later update of it still lands. `clearTermMarks` puts back
 * what it split; the layer runs it before every new pass.
 */

import type { BoardTerm } from '../../../contract/index.ts';

const TERM_HREF = '#fy-term-';

/** The task's own prose is what a term is marked in: the Work renderer's box, and nothing around it. */
const PROSE = '.fy-work-prose';

/** Chrome that draws prose of its own but is not the task's text: the Terms table and the "changed since" banner and diff. */
const CHROME = '[data-section="terms"], [data-work-changed]';

/** Text that is not prose: a term is never marked inside it. */
const NOT_PROSE = 'a, button, code, pre, kbd, samp, textarea, script, style, svg, [data-dh-part], .fy-term-tip';

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const termPattern = (term: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(${escapeRegex(term.trim())}(?:e?s)?)(?![\\p{L}\\p{N}_])`, 'iu');

interface Made {
  /** The renderer's own node, left holding the text before the term. */
  readonly node: Text;
  readonly before: string;
  /** Everything the node held before it was split. */
  readonly whole: string;
  readonly link: HTMLAnchorElement;
  readonly rest: Text;
}

const made = new WeakMap<Element, Made[]>();

/** The prose text nodes under `root`, in reading order. */
const proseNodes = (root: Element): Text[] => {
  const found: Text[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text;
    const parent = text.parentElement;
    if (text.data.trim() === '' || parent === null) continue;
    if (parent.closest(PROSE) !== null && parent.closest(NOT_PROSE) === null && parent.closest(CHROME) === null) {
      found.push(text);
    }
  }
  return found;
};

/** Takes back every mark `markTerms` made under `root`. */
export const clearTermMarks = (root: Element): void => {
  for (const mark of (made.get(root) ?? []).reverse()) {
    // The renderer may have rewritten its node meanwhile; then its text is the truth and only the pieces we added go.
    if (mark.node.data === mark.before) mark.node.data = mark.whole;
    mark.link.remove();
    mark.rest.remove();
  }
  made.delete(root);
};

/** Marks the first use of each term in the prose under `root`, in reading order. Clears the earlier marks first. */
export const markTerms = (root: Element, terms: readonly BoardTerm[]): void => {
  clearTermMarks(root);
  const done: Made[] = [];
  terms.forEach((entry, index) => {
    if (entry.term.trim() === '') return;
    const pattern = termPattern(entry.term);
    for (const node of proseNodes(root)) {
      const found = pattern.exec(node.data);
      if (found === null) continue;
      const whole = node.data;
      const before = whole.slice(0, found.index);
      const matched = node.splitText(found.index);
      const rest = matched.splitText(found[0].length);
      const link = root.ownerDocument.createElement('a');
      link.setAttribute('href', `${TERM_HREF}${String(index)}`);
      matched.replaceWith(link);
      link.append(matched);
      done.push({ node, before, whole, link, rest });
      return;
    }
  });
  if (done.length > 0) made.set(root, done);
};

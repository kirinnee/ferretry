/**
 * WHERE MARKED WORDS STAND IN A DRAWN PAGE. A comment keeps the words as the reader saw them and which of the places with these words it was;
 * here they are found again, whatever the page is drawn from (a bold word, a link, a line that breaks elsewhere change nothing). Spaces and line
 * breaks count as one space, because a browser gives marked words with its own line breaks between two paragraphs.
 */

/** The drawn text as one line, and where each of its letters stands. */
interface Drawn {
  readonly text: string;
  readonly at: readonly { readonly node: Text; readonly offset: number }[];
  /** Where the words behind the drawings begin. */
  readonly behind: number;
}

/** What stands in a page but is not a word of it: our own numbers and buttons beside the text. */
const NOT_WORDS = '[data-not-words]';
/** What stands behind a drawing (`page-body.tsx`). It is folded or open, so its words are counted after all words of the page: a place in the text stays. */
const SOURCE = '[data-source]';

const drawn = (root: Element): Drawn => {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const behind: Text[] = [];
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null)
    (node.parentElement?.closest(SOURCE) == null ? nodes : behind).push(node);
  const at: { node: Text; offset: number }[] = [];
  let text = '';
  let block: Element | null = null;
  let from = 0;
  for (const [index, node] of [...nodes, ...behind].entries()) {
    if (index === nodes.length) from = text.length;
    const parent = node.parentElement;
    if (parent === null || parent.closest(NOT_WORDS) !== null) continue;
    // Two paragraphs have a break between them that stands in no text node.
    const own = parent.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, pre, dt, dd, figcaption, blockquote, div');
    if (own !== block && text !== '' && !text.endsWith(' ')) {
      text += ' ';
      at.push({ node, offset: 0 });
    }
    block = own;
    for (let offset = 0; offset < node.data.length; offset += 1) {
      const letter = node.data[offset] ?? '';
      const space = /\s/u.test(letter);
      if (space && (text === '' || text.endsWith(' '))) continue;
      text += space ? ' ' : letter;
      at.push({ node, offset });
    }
  }
  return { text, at, behind: behind.length === 0 ? text.length : from };
};

const oneLine = (words: string): string => words.replace(/\s+/gu, ' ').trim();

const placesOf = (text: string, words: string): readonly number[] => {
  const places: number[] = [];
  if (words === '') return places;
  for (let from = text.indexOf(words); from !== -1; from = text.indexOf(words, from + 1)) places.push(from);
  return places;
};

/** The `nth` place of `words` in the page (from 0), or `null` when they are not there any more. */
export const findWords = (root: Element, words: string, nth = 0): Range | null => {
  const page = drawn(root);
  const asked = oneLine(words);
  const from = placesOf(page.text, asked)[nth];
  if (from === undefined) return null;
  const start = page.at[from];
  const end = page.at[from + asked.length - 1];
  if (start === undefined || end === undefined) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
};

/** Marked words as a comment keeps them: which words, and which of the places with these words. `null` when nothing of the page is marked. */
export const wordsAt = (root: Element, marked: Range): { readonly quote: string; readonly nth: number } | null => {
  const page = drawn(root);
  const touched = page.at.flatMap(({ node, offset }, index) =>
    marked.comparePoint(node, offset) === 0 && marked.comparePoint(node, offset + 1) === 0 ? [index] : [],
  );
  // Marks that run over a drawing keep the words of the page; what stands behind the drawing is not between them.
  const words = touched.filter(index => index < page.behind);
  const inside = words.some(index => page.text[index] !== ' ') ? words : touched;
  const first = inside.find(index => page.text[index] !== ' ');
  const last = inside.findLast(index => page.text[index] !== ' ');
  if (first === undefined || last === undefined) return null;
  const quote = page.text.slice(first, last + 1);
  return { quote, nth: placesOf(page.text, quote).indexOf(first) };
};

/** The heading the first of the marked words stands under (or in), as it is seen; `null` above the first one. */
export const headingOver = (root: Element, marked: Range): string | null => {
  let over: string | null = null;
  for (const heading of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    if (!heading.contains(marked.startContainer) && marked.comparePoint(heading, 0) >= 0) break;
    over = oneLine(heading.textContent ?? '') || over;
  }
  return over;
};

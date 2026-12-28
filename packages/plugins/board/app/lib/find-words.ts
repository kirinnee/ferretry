/**
 * WHERE MARKED WORDS STAND IN A DRAWN PAGE. A comment keeps the words as the reader saw them and which of the places with these words it was;
 * here they are found again, whatever the page is drawn from (a bold word, a link, a line that breaks elsewhere change nothing). Spaces and line
 * breaks count as one space, because a browser gives marked words with its own line breaks between two paragraphs.
 */

/** The drawn text as one line, and where each of its letters stands. */
interface Drawn {
  readonly text: string;
  readonly at: readonly { readonly node: Text; readonly offset: number }[];
}

/** What stands in a page but is not a word of it: our own numbers and buttons beside the text. */
const NOT_WORDS = '[data-not-words]';

const drawn = (root: Element): Drawn => {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const at: { node: Text; offset: number }[] = [];
  let text = '';
  let block: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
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
  return { text, at };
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
  const inside = page.at.flatMap(({ node, offset }, index) =>
    marked.comparePoint(node, offset) === 0 && marked.comparePoint(node, offset + 1) === 0 ? [index] : [],
  );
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

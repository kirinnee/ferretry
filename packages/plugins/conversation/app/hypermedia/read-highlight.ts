/**
 * PAINT THE WORDS ALREADY SAID, with no change to the page's text. The CSS Custom Highlight API marks a text range from the
 * outside (`::highlight(fy-voice-read)` in `hypermedia.css`), so the line's own text node is never split or rewritten and a
 * screen reader reads it as it always did. Where the browser has no such API (before Chrome 105 / Safari 17.2) nothing is
 * painted, and the line stays at full strength rather than dim for ever.
 *
 * One range is painted at a time (one voice, one place): the name holds a single highlight, and a line takes it back only
 * from itself, so a line going away never clears the mark of the line that has it now.
 */

const READ_HIGHLIGHT = 'fy-voice-read';

interface HighlightRegistry {
  set(name: string, highlight: unknown): unknown;
  get(name: string): unknown;
  delete(name: string): unknown;
}

const registry = (): HighlightRegistry | undefined => {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const supported = typeof (globalThis as { Highlight?: unknown }).Highlight === 'function';
  return supported && css?.highlights !== undefined ? css.highlights : undefined;
};

/** Whether this browser can paint the words said. */
export const canPaintRead = (): boolean => registry() !== undefined;

/** Paints the first `charEnd` characters of `node`'s text; returns how to take the paint off again. */
export function paintRead(node: Element, charEnd: number): () => void {
  const highlights = registry();
  const text = node.firstChild;
  if (highlights === undefined || text === null || text.nodeType !== 3) return () => undefined;
  try {
    const range = node.ownerDocument.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.max(0, Math.min(charEnd, text.textContent?.length ?? 0)));
    const Painted = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => object }).Highlight;
    const mine = new Painted(range);
    highlights.set(READ_HIGHLIGHT, mine);
    return () => {
      if (highlights.get(READ_HIGHLIGHT) === mine) highlights.delete(READ_HIGHLIGHT);
    };
  } catch {
    return () => undefined;
  }
}

import type { MouseEvent } from 'react';

/** What answers a press itself, anywhere in a letter. */
const CONTROLS = 'a, button, summary, input, select, textarea, label';

/**
 * Whether a press in the words of a letter is not for the letter: it landed on something that has its own answer, or it ends a text selection. In an
 * OPEN letter every drawn part is such a thing (a chart's marks, a stage that is dragged); at rest a part is two cut lines, and a press opens it.
 */
export const pressIsElsewhere = (event: MouseEvent<HTMLElement>, open: boolean): boolean =>
  (event.target as HTMLElement).closest(open ? `${CONTROLS}, [data-dh-part]` : CONTROLS) !== null ||
  (globalThis.getSelection?.()?.toString() ?? '') !== '';

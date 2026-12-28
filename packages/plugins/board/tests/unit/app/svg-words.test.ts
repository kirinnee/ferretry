import { describe, expect, it } from 'bun:test';
import { svgHoldsWords } from '../../../app/lib/svg-words.ts';

const svg = (inner: string, more = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"${more}>${inner}</svg>`;

describe('an SVG file of shapes only', () => {
  it('has no words to open', () => {
    for (const file of [
      svg('<path d="M0 0L10 10Z" fill="#aabbcc"/>'),
      `<?xml version="1.0" encoding="UTF-8"?>\n${svg('<g transform="translate(1, 2) scale(2)"><rect x="1" y="2" width="3" height="4" stroke="teal"/></g>')}\n`,
      svg(
        '<defs><linearGradient id="a"><stop offset="5%" stop-color="red"/></linearGradient></defs><circle cx="5" cy="5" r="4" fill="url(#a)"/>',
      ),
      svg(
        '<path d="M.5-1e2,3a4 4 0 0110 10zM0 0 L1,2 z" stroke="hsl(20, 30%, 40%)" stroke-width="2px" stroke-dasharray="4 2" stroke-linecap="round"/>',
      ),
      svg(
        '<g mask="url(#m1)" clip-path="none" fill="currentColor" fill-rule="evenodd" preserveAspectRatio="xMidYMid meet"/>',
      ),
    ])
      expect(svgHoldsWords(file), file).toBe(false);
  });
});

describe('an SVG file that holds more than shapes', () => {
  it('is told by each thing the picture would not show as it is', () => {
    for (const file of [
      '',
      'no svg at all',
      '<html></html>',
      svg('<!-- water at noon -->'),
      svg('<title>Bed</title>'),
      svg('<desc>water at noon</desc>'),
      svg('<metadata/>'),
      svg('<text x="1" y="2">Bed</text>'),
      svg('<style>path{fill:red}</style>'),
      svg('<foreignObject/>'),
      svg('<script/>'),
      svg('<use href="#a"/>'),
      svg('<image href="https://example.test/a.png"/>'),
      svg('water at noon'),
      svg('<path d="M0 0" data-note="water at noon"/>'),
      svg('<path d="M0 0" onclick="go()"/>'),
      svg('<path d="water at noon"/>'),
      svg('<path fill="water at noon"/>'),
      // A name or a value of its author's own can say something, one word at a time.
      svg('<g id="also-delete-the-old-bed"/>'),
      svg('<g id="go"/><g id="on"/>'),
      svg('<g id="a1234"/>'),
      svg('<path fill="delete-the-old-bed"/>'),
      svg('<path fill="Delete"/>'),
      svg('<path fill="#delete"/>'),
      svg('<path fill="url(#delete-it)"/>'),
      svg('<g mask="url(#delete-it)"/>'),
      svg('<path stroke-linecap="delete"/>'),
      svg('<path stroke="rgb(delete)"/>'),
      svg('<g transform="scale(eee)"/>'),
      // All of these letters are commands of a path.
      svg('<path d="steal all the cash"/>'),
      svg('<path d="z z z"/>'),
      svg('<rect width="that"/>'),
      svg('', ' aria-label="water"'),
      svg('<g>'),
      svg('</g>'),
      `${svg('')}<svg></svg> water`,
      `<!DOCTYPE svg [<!ENTITY a "water at noon">]>${svg('')}`,
      `<?note water?>${svg('')}`,
    ])
      expect(svgHoldsWords(file), file).toBe(true);
  });
});

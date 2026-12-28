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

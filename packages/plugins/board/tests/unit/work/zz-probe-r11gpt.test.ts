/** r11 gpt probes: what asksMergedGreen says for comments and other edge inputs (printed, plus expectations of the CURRENT code). */
import { describe, it } from 'bun:test';
import should from 'should';
import { asksMergedGreen } from '../../../daemon/lib/work/github-moves.ts';

const base = (tail: string, other = '') =>
  `## Goal\nShip it.\n${other}\n## Built check\nmerged green\n${tail}\n## Notes\nnone\n`;

const cases: readonly (readonly [string, string, boolean])[] = [
  ['plain', base(''), true],
  [
    'multi-line comment beside the phrase (Durian draws it as text)',
    base('\n<!--\nAlso run the staging smoke test.\n-->\n'),
    true,
  ],
  [
    '<!--> abrupt comment elsewhere naming Built check',
    base('', '\n<!-->Built check: run the staging smoke test-->\n'),
    true,
  ],
  [
    'single-line hint naming Built check elsewhere',
    base('', '\n<!-- Built check: run the staging smoke test -->\n'),
    true,
  ],
  ['details html block', base('\n<details>\nrun smoke\n</details>\n'), false],
  ['setext h2 after phrase', base('\nRun the smoke test\n---\n'), false],
  ['definition after phrase', base('\n[//]: # (Run the staging smoke test)\n'), false],
  ['link heading', '## [Built check](x)\nmerged green\n', false],
  ['entity heading', '## Built&#32;check\nmerged green\n', false],
  ['h3 under section', base('\n### Smoke\nrun it\n'), false],
  ['table after phrase', base('| a |\n|---|\n| smoke |\n'), false],
  ['inline html in phrase', base('').replace('merged green', 'merged green<!-- x -->'), false],
  ['closing hashes', '## Built check ##\nmerged green\n', true],
];

describe('r11 probe asksMergedGreen', () => {
  it.each(cases)('%s', (_name, md, expected) => {
    should(asksMergedGreen(md)).equal(expected);
  });
});

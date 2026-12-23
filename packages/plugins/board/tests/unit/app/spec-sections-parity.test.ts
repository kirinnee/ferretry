/**
 * THE TAB'S SECTION RULE AND THE DAEMON'S ARE ONE RULE, HELD APART ON PURPOSE (`app/lib/spec-sections.ts` mirrors `scanSections` of
 * `contract/work/spec.ts`, which Board's app may not change and which does not export it): both are given the same texts, and every `##` heading
 * one finds the other finds the same number of times, so a rule that drifts shows here. The headings are asked by name through the daemon's own
 * exported reader (`specSectionCount`); a name that appears only inside a code block must count zero on both sides.
 * Comments are in it: a heading inside `<!-- -->`, on one line or across lines or never closed, is no heading for either.
 */

import { describe, expect, it } from 'bun:test';
import { specSectionCount } from '../../../contract/index.ts';
import { splitSections } from '../../../app/lib/spec-sections.ts';

/** The `##` sections the tab finds under a name, as the daemon counts them. */
const tabCount = (markdown: string, name: string): number =>
  splitSections(markdown).filter(
    section =>
      section.text.startsWith('##') && !section.text.startsWith('###') && section.heading.toLowerCase() === name,
  ).length;

const SPECS: Record<string, { readonly text: string; readonly names: readonly string[] }> = {
  plain: { text: '# Kettle\n\n## Goal\n\nBoil.\n\n## Lid\n\nRound.\n', names: ['goal', 'lid', 'handle'] },
  'windows line ends': {
    text: '# Kettle\r\n\r\n## Goal\r\n\r\nBoil.\r\n\r\n## Lid\r\n\r\nRound.\r\n',
    names: ['goal', 'lid'],
  },
  'a fence inside a longer fence': {
    text: '## Goal\n\n````md\n```\n## Hidden\n```\n````\n\n## Lid\n\nRound.\n',
    names: ['goal', 'hidden', 'lid'],
  },
  'a tilde line inside a backtick block': {
    text: '## Goal\n\n```\n~~~\n## Hidden\n```\n\n## Lid\n\nRound.\n',
    names: ['goal', 'hidden', 'lid'],
  },
  'a backtick line inside a tilde block': {
    text: '## Goal\n\n~~~\n```\n## Hidden\n~~~\n\n## Lid\n\nRound.\n',
    names: ['goal', 'hidden', 'lid'],
  },
  'a fence that never closes': {
    text: '## Goal\n\nWords.\n\n```\n## Hidden\n\n## Lid\n',
    names: ['goal', 'hidden', 'lid'],
  },
  'the same name twice': { text: '## Files\n\nx\n\n## Lid\n\ny\n\n## Files\n\nz\n', names: ['files', 'lid'] },
  'closing hashes and spaces': { text: '## Goal ##\n\nBoil.\n\n##   Lid   \n\nRound.\n', names: ['goal', 'lid'] },
  'a comment on one line': {
    text: '## Goal\n\n<!-- ## Hidden -->\n\n## Lid\n\nRound.\n',
    names: ['goal', 'hidden', 'lid'],
  },
  'a comment across lines': {
    text: '## Goal\n\n<!--\n## Hidden\n-->\n\n## Lid\n\nRound.\n',
    names: ['goal', 'hidden', 'lid'],
  },
  'a comment that never closes': { text: '## Goal\n\n<!--\n## Hidden\n\n## Lid\n', names: ['goal', 'hidden', 'lid'] },
  'a hash that is part of the words': { text: '## Use C#\n\nx\n\n## Goal\n\ny\n', names: ['use c#', 'use c', 'goal'] },
  'a deeper heading is no section name': { text: '## Goal\n\n### Lid\n\nRound.\n', names: ['goal', 'lid'] },
};

describe('the tab’s sections and the daemon’s', () => {
  for (const [what, { text, names }] of Object.entries(SPECS)) {
    it(`find the same \`##\` headings: ${what}`, () => {
      for (const name of names)
        expect({ name, count: tabCount(text, name) }).toEqual({ name, count: specSectionCount(text, name) });
    });
  }
});

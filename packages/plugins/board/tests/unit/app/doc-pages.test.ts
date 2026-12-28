import { describe, expect, it } from 'bun:test';
import {
  changedParts,
  knownLink,
  groupPages,
  MOST_HITS,
  pageOfLink,
  readingOrder,
  searchPages,
} from '../../../app/lib/doc-pages.ts';
import { GARDEN, manyPages } from '../../support/app/garden-pages.ts';

/** The pages of a document as plain values: their order, the links between them and what a search finds. */

const page = (id: string, markdown?: string, title = id) => ({
  id,
  title,
  ...(markdown === undefined ? {} : { markdown }),
});

describe('groupPages and readingOrder', () => {
  it('keep the groups in the order they first appear, and read the list from top to bottom', () => {
    const pages = [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B', group: 'One' },
      { id: 'c', title: 'C', group: 'Two' },
      { id: 'd', title: 'D', group: 'One' },
    ];
    expect(groupPages(pages).map(group => [group.name, group.pages.map(each => each.id)])).toEqual([
      [undefined, ['a']],
      ['One', ['b', 'd']],
      ['Two', ['c']],
    ]);
    expect(readingOrder(pages).map(each => each.id)).toEqual(['a', 'b', 'd', 'c']);
  });
});

describe('pageOfLink', () => {
  const pages = [page('rain'), page('too-dry')];
  it('reads a page of this document, with the heading or without', () => {
    expect(pageOfLink('rain.md', pages)).toEqual({ page: 'rain' });
    expect(pageOfLink('./too-dry.dh.md', pages)).toEqual({ page: 'too-dry' });
    expect(pageOfLink('rain.md#how-we-know', pages)).toEqual({ page: 'rain', heading: 'how-we-know' });
    expect(pageOfLink('rain.md#%D0%BA%D0%B0%D0%BA', pages)).toEqual({ page: 'rain', heading: 'как' });
    expect(pageOfLink('rain.md#100%', pages)).toEqual({ page: 'rain', heading: '100%' });
    expect(pageOfLink('rain.md# ', pages)).toEqual({ page: 'rain' });
  });

  it('names nothing outside the document', () => {
    for (const href of [
      '../rain.md',
      '../other/rain.md',
      'other/rain.md',
      '/rain.md',
      '//evil.example/rain.md',
      'https://example.com/rain.md',
      'javascript:alert(1)//rain.md',
      'file:rain.md',
      'rain',
      'rain.html',
      'rain.md?x=1',
      'Rain.md',
      'rain%2e%2e.md',
      'a\\rain.md',
      'snow.md',
      '',
    ])
      expect(pageOfLink(href, pages), href).toBeNull();
  });
});

describe('knownLink', () => {
  const pages = [
    page('when', 'x'),
    page('rain', '# Rain\n\n## How we **know**\n\nTwo forecasts.'),
    { id: 'dry', title: 'Too dry' },
  ];
  it.each(['rain.md', './rain.md', 'rain.md#how-we-know', 'rain.dh.md#How%20we%20know', 'dry.md'])('keeps %s', href => {
    expect(knownLink(href, pages)).toBe(true);
  });
  it.each([
    'rain.md#and-delete-the-peas',
    'rain.md#how-we-know-and-delete-the-peas',
    'rain.md#how-we-know?!',
    'rain.md#%20',
    'rain.md#how%EF%B8%8F-we-know',
    'rain.md#how%CD%8F-we-know',
    'rain.md#how%F3%A0%84%81-we-know',
    'rain.md#!!',
    'dry.md#a-page-not-read-yet',
    'snow.md',
    '../rain.md',
    'https://example.com/rain.md',
  ])('does not keep %s', href => {
    expect(knownLink(href, pages)).toBe(false);
  });
});

describe('searchPages', () => {
  it('finds big and small letters alike, one line for each heading, and names the page and the heading', () => {
    const hits = searchPages(GARDEN, 'LIKELY');
    expect(hits.map(hit => [hit.page, hit.heading?.id])).toEqual([
      ['when', 'When a bed is skipped'],
      ['rain', 'How we know'],
    ]);
    // A link is found and shown as its words, never as its address.
    expect(searchPages(GARDEN, 'rain.md')).toEqual([]);
    expect(hits[0]?.line).toEqual({
      before: 'A bed is skipped when rain is ',
      found: 'likely',
      after: ' today. How we know that is on Rain.',
    });
  });

  it('finds a page by its name once, also when its text has not come yet', () => {
    expect(searchPages([page('rain', undefined, 'Rain')], 'rain')).toEqual([{ page: 'rain', title: 'Rain' }]);
    // The first heading that says the page's name is the page, not a second place.
    expect(searchPages([page('rain', '# Rain\n\nRain counts.', 'Rain')], 'rain')).toEqual([
      { page: 'rain', title: 'Rain' },
    ]);
  });

  it('finds the words of a heading, and tells the second of two alike', () => {
    const text = '# Beds\n\n## Example\n\none\n\n## Example\n\ntwo lamps\n';
    expect(searchPages([page('beds', text, 'Beds')], 'example').map(hit => hit.heading)).toEqual([
      { id: 'Example', nth: 0 },
      { id: 'Example', nth: 1 },
    ]);
    expect(searchPages([page('beds', text, 'Beds')], 'lamps')[0]?.heading).toEqual({ id: 'Example', nth: 1 });
  });

  it('takes a # inside a code block for code, and searches the code', () => {
    const text = 'intro\n\n~~~sh\n# not a heading\nwater --now\n~~~\n\n```\n~~~\nlast\n```\nend';
    const [hit] = searchPages([page('a', text)], 'water');
    expect(hit?.heading).toBeUndefined();
    expect(hit?.line?.found).toBe('water');
  });

  it('reads the words as words: signs of a pattern and several spaces', () => {
    expect(searchPages([page('a', 'costs (about)  3.5 hours')], '(about) 3.5')).toHaveLength(1);
    expect(searchPages([page('a', 'costs 3x5')], '3.5')).toEqual([]);
    expect(searchPages([page('a', 'x')], '   ')).toEqual([]);
  });

  it('cuts a long line at words round what was found', () => {
    const [hit] = searchPages([page('a', `${'left '.repeat(40)}lantern ${'right '.repeat(40)}`)], 'lantern');
    expect(hit?.line?.before).toMatch(/^…left/u);
    expect(hit?.line?.after).toMatch(/right…$/u);
    expect(`${hit?.line?.before ?? ''}${hit?.line?.after ?? ''}`.length).toBeLessThan(150);
  });

  it('reads a line of any length at once', () => {
    const LONG = 100_000;
    const wide = ' '.repeat(LONG);
    const text = [
      `## Rain${wide}counts`,
      'It rains.',
      `| a${wide}b |`,
      '['.repeat(LONG),
      `## Dry${wide}#`,
      'It is dry.',
    ].join('\n');
    expect(searchPages([page('a', text)], 'it is dry')[0]?.heading?.id).toBe('Dry');
    expect(changedParts(text, text.replace('is dry', 'was dry'))).toEqual([{ from: { id: 'Dry', nth: 0 }, to: null }]);
  });

  it('reads the headings of a page whose lines end as Windows writes them', () => {
    const hit = searchPages([page('a', '# Page a\r\n\r\n## Rain\r\n\r\nTwo forecasts.\r\n')], 'forecasts')[0];
    expect(hit?.heading).toEqual({ id: 'Rain', nth: 0 });
    expect(hit?.line).toEqual({ before: 'Two ', found: 'forecasts', after: '.' });
  });

  it('stops at the most places it shows', () => {
    const text = Array.from({ length: 90 }, (_, index) => `## Part ${String(index)}\n\nwater\n`).join('\n');
    expect(searchPages([page('a', text)], 'water')).toHaveLength(MOST_HITS);
    expect(searchPages(manyPages(40), 'lantern').map(hit => hit.page)).toEqual(['page-40']);
  });
});

describe('the parts of a page that changed', () => {
  const at = (id: string, nth = 0) => ({ id, nth });

  it('run from their heading to the next one, neighbours as one', () => {
    const before = '# Rain\n\nOne.\n\n## A\n\nOne.\n\n## B\n\nOne.\n\n## C\n\nOne.';
    expect(changedParts(before, before)).toEqual([]);
    expect(changedParts(before, before.replace('## B\n\nOne', '## B\n\nTwo'))).toEqual([
      { from: at('B'), to: at('C') },
    ]);
    expect(
      changedParts(before, '# Rain\n\nOne.\n\n## A\n\nTwo.\n\n## New\n\nOne.\n\n## B\n\nOne.\n\n## C\n\nTwo.'),
    ).toEqual([
      { from: at('A'), to: at('B') },
      { from: at('C'), to: null },
    ]);
  });

  it('begin at the top where the page has no heading yet, and tell the second of two alike', () => {
    expect(changedParts('One.\n\n## A\n\nOne.', 'Two.\n\n## A\n\nOne.')).toEqual([{ from: null, to: at('A') }]);
    const twice = '# X\n\n## A\n\nOne.\n\n# Y\n\n## A\n\nOne.';
    expect(changedParts(twice, `${twice} Two.`)).toEqual([{ from: at('A', 1), to: null }]);
  });
});

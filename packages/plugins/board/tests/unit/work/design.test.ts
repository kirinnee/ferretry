import { describe, expect, test } from 'bun:test';
import {
  DESIGN_LIMITS,
  designBytes,
  DesignContentSchema,
  DesignPageIdSchema,
  designPath,
  DesignPicturePathSchema,
  pictureLines,
} from '../../../contract/index.ts';

const sha = (digit: string): string => digit.repeat(64);
const page = (id: string, extra: object = {}) => ({ id, title: `The ${id}`, sha: sha('a'), bytes: 10, ...extra });
const content = (pages: readonly object[], pictures: readonly object[] = []) =>
  DesignContentSchema.safeParse({ pages, pictures });
const picture = (path: string, extra: object = {}) => ({ path, sha: sha('b'), bytes: 10, type: 'png', ...extra });

describe('a page’s name', () => {
  test.each(['rain', 'a', '1-overview', 'x'.repeat(64)])('%s is one', id => {
    expect(DesignPageIdSchema.safeParse(id).success).toBe(true);
  });
  test.each(['', 'Rain', '-rain', 'rain-', 'rain.md', 'a/b', '..', 'x'.repeat(65), 'spec'])('%p is none', id => {
    expect(DesignPageIdSchema.safeParse(id).success).toBe(false);
  });
});

describe('the lines of a page that show a picture', () => {
  test.each([
    ['no picture', '# A\n[x](y.md) and !important <images>\n', []],
    ['as Markdown, with and without an address', '![a](b)\n\ntext ![a][b] and ![a]\r\n![a\nb](c)', [1, 3, 4]],
    ['as HTML', '<img src="x">\n<IMG\nsrc="x">\n<img/>', [1, 2, 4]],
    [
      'as HTML with no quotes, and one inside a link',
      '<img src=pictures/x.svg>\n[![a](x)](y)\n![a](https://example.com/x.png)',
      [1, 2, 3],
    ],
    ['its address further down', '![a][b]\n\n[b]: pictures/x.svg\n', [1]],
    [
      'a link to a picture, and a ! that is a word',
      '[the plan](https://example.com/x.png)\nLook! [a](b.md) \\![a](b.md)\n',
      [],
    ],
    ['a backslash before a backslash changes nothing', '\\\\![a](b)\n', [1]],
    ['in a list, a quote and a table', '- ![a](b)\n> ![a](b)\n\n| a | b |\n| - | - |\n| ![a](b) | x |', [1, 2, 6]],
    ['in code it is none', '`![a](b)`\n\n````md\n```\n![a](b)\n<img src="x">\n```\n````\n', []],
    ['three marks in one line open no block', '```x``` y\n![a](b)\n', [2]],
    ['a block that ended', '```\n![a](b)\n```\n![a](b)', [4]],
  ] as const)('%s', (_name, text, lines) => {
    expect(pictureLines(text)).toEqual([...lines]);
  });
});

describe('a picture’s way', () => {
  test.each(['pictures/bed.png', 'bed.png', 'pictures/a b/bed_1-2.png'])('%s stays in the folder', path => {
    expect(DesignPicturePathSchema.safeParse(path).success).toBe(true);
  });
  test.each([
    '../bed.png',
    'pictures/../../bed.png',
    '/etc/bed.png',
    '.hidden/bed.png',
    'a\\b.png',
    'https://x/y.png',
    'a//b',
  ])('%s is refused', path => {
    expect(DesignPicturePathSchema.safeParse(path).success).toBe(false);
  });
});

describe('one version whole', () => {
  test('pages in groups and their pictures', () => {
    const read = content(
      [
        page('start'),
        page('rain', { group: 'Water' }),
        page('tank', { group: 'Water' }),
        page('beds', { group: 'Earth' }),
      ],
      [picture('pictures/bed.png')],
    );
    expect(read.success).toBe(true);
  });
  test('no page, two pages of one name, two pictures of one name', () => {
    expect(content([]).success).toBe(false);
    expect(content([page('rain'), page('rain')]).success).toBe(false);
    expect(content([page('rain')], [picture('a.png'), picture('a.png')]).success).toBe(false);
  });
  test('a group that comes twice', () => {
    expect(
      content([page('a', { group: 'Water' }), page('b', { group: 'Earth' }), page('c', { group: 'Water' })]).success,
    ).toBe(false);
    expect(content([page('a'), page('b', { group: 'Earth' }), page('c')]).success).toBe(false);
  });
  test('a title is one line', () => {
    expect(content([page('rain', { title: 'two\nlines' })]).success).toBe(false);
  });
  test('a field nobody knows is refused', () => {
    expect(content([page('rain', { note: 'x' })]).success).toBe(false);
  });
});

describe('how large it may be', () => {
  test('a part named twice counts once', () => {
    expect(designBytes({ pages: [{ sha: sha('a'), bytes: 10 }], pictures: [{ sha: sha('a'), bytes: 10 }] })).toBe(10);
  });
  test('all parts together have a limit', () => {
    const large = Array.from({ length: 7 }, (_, at) =>
      picture(`p${String(at)}.png`, { sha: sha(String(at)), bytes: DESIGN_LIMITS.pictureBytes }),
    );
    expect(content([page('rain')], large.slice(0, 6)).success).toBe(true);
    expect(content([page('rain')], large).success).toBe(false);
  });
  test('a page and a picture have one of their own', () => {
    expect(content([page('rain', { bytes: DESIGN_LIMITS.pageBytes + 1 })]).success).toBe(false);
    expect(content([page('rain')], [picture('a.png', { bytes: DESIGN_LIMITS.pictureBytes + 1 })]).success).toBe(false);
  });
});

test('the way to a design', () => {
  expect(designPath('C12')).toBe('/v1/board/tasks/C12/design');
  expect(designPath('C12', `/parts/${sha('a')}`)).toBe(`/v1/board/tasks/C12/design/parts/${sha('a')}`);
});

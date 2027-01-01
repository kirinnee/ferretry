import { describe, expect, test } from 'bun:test';
import { DESIGN_LIMITS, PICTURE_ALONE } from '../../../contract/index.ts';
import { pagesYaml, readDesignFolder } from '../../../cli/lib/design-folder.ts';

/** A folder in memory: text files with their words, pictures with a size alone. */
const read = (files: Readonly<Record<string, string | number>>, task?: string) =>
  readDesignFolder(
    Object.entries(files).map(([path, held]) => ({
      path,
      bytes: typeof held === 'number' ? held : new TextEncoder().encode(held).byteLength,
    })),
    new Map(Object.entries(files).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    task,
  );

describe('a folder that is good', () => {
  test('its pages in the order of pages.yaml, with their titles, groups and the pictures they show', () => {
    const found = read({
      'overview.md': '# The garden\n\nSee [rain](rain.md#how-we-know).\n\n![the bed](pictures/bed 1.png)\n',
      'rain.dh.md': 'intro\n\n# Rain #\n\n![rain](./pictures/rain.svg)\n',
      'tank.md': '# Tank\n\n[out](https://example.com) [here](#top) [mail](mailto:a@example.com)\n',
      'pages.yaml': 'pages:\n  - overview\n  - group: Water\n    pages: [rain, tank]\n',
      'pictures/bed 1.png': 10,
      'pictures/rain.svg': 10,
    });
    expect(found.faults).toEqual([]);
    expect(found.warnings).toEqual([]);
    expect(found.pages.map(({ id, title, group }) => ({ id, title, group }))).toEqual([
      { id: 'overview', title: 'The garden', group: undefined },
      { id: 'rain', title: 'Rain', group: 'Water' },
      { id: 'tank', title: 'Tank', group: 'Water' },
    ]);
    expect(found.pictures).toEqual(['pictures/bed 1.png', 'pictures/rain.svg']);
  });
  test('without pages.yaml: by name', () => {
    expect(read({ 'b.md': '# B', 'a.md': '# A' }).pages.map(page => page.id)).toEqual(['a', 'b']);
  });
  test('what stands in code is no link and no title', () => {
    const found = read({
      'a.md': '```md\n# No\n![x](nowhere.png)\n```\n# Yes\n\n`[x](gone.md)` and ``a ` [y](gone.md)``\n',
    });
    expect(found.faults).toEqual([]);
    expect(found.pages[0]?.title).toBe('Yes');
  });
  test('a page that draws in Mermaid is said with what to write instead, and the folder is good', () => {
    const found = read({ 'a.md': '# A\n\n```mermaid\nA-->B\n```\n', 'b.md': '# B\n\nNo `mermaid` here.\n' });
    expect(found.faults).toEqual([]);
    expect(found.warnings).toEqual(['a.md: Mermaid shows as code here. Write it as graph, sequence, state or chart.']);
  });
  test('a long page and other files are said, not refused', () => {
    const found = read({ 'a.md': `# A\n${'x'.repeat(60 * 1024)}`, 'notes.txt': 5, 'old.csv': 5 });
    expect(found.faults).toEqual([]);
    expect(found.warnings.join('\n')).toContain('is long for one page');
    expect(found.warnings.join('\n')).toContain('no page shows notes.txt, old.csv');
  });
});

describe('every fault is named, all in one answer', () => {
  test('with its file and line', () => {
    const { faults } = read(
      {
        'a.md':
          'no title\n\n[x](gone.md)\n![y](pictures/gone.png)\n![z](https://example.com/z.png)\n![w](../out.png)\n&C12/gone and &C12/spec and &C13/other\n',
        'Bad Name.md': '# X',
        'spec.md': '# X',
        'empty.md': ' ',
      },
      'C12',
    );
    const all = faults.join('\n');
    expect(all).toContain('a.md: start the page with its title');
    expect(all).toContain('a.md:3: the link goes to gone.md');
    expect(all).toContain('a.md:4: there is no picture pictures/gone.png');
    expect(all).toContain('a.md:5: the picture https://example.com/z.png is not in this folder');
    expect(all).toContain('a.md:6: the picture ../out.png is outside');
    expect(all).toContain('a.md:7: &C12/gone is no page');
    expect(all).not.toContain('C13');
    expect(all).not.toContain('&C12/spec');
    expect(all).toContain('Bad Name.md: a page is named with');
    expect(all).toContain('spec.md: spec is the name');
    expect(all).toContain('empty.md: the page is empty');
  });
  test.each([
    ['in a line of words', 'See ![x](p.svg) here.', 3],
    ['in a list', '- one\n- ![x](p.svg)', 4],
    ['in a table', '| a | b |\n| - | - |\n| ![x](p.svg) | y |', 5],
    ['on lines that touch', '![x](p.svg)\n![y](p.svg)', 3],
    ['with a title', '![x](p.svg "the plan")', 3],
    ['as HTML', '<img src="p.svg">', 3],
    ['by a name further down', '![x][p]\n\n[p]: p.svg', 3],
    ['by a name the page does not know', '![x](p.svg?x=1)', 3],
    ['in a comment', '<!--\n\n![x](p.svg)\n\n-->', 5],
  ] as const)('a picture its reader would not see is named: %s', (_name, text, line) => {
    const { faults } = read({ 'a.md': `# A\n\n${text}\n`, 'b.md': '# B\n\n![x](p.svg)\n', 'p.svg': 5 });
    expect(faults).toContain(`a.md:${String(line)}: ${PICTURE_ALONE}`);
    expect(faults.every(fault => fault.startsWith('a.md:'))).toBe(true);
  });
  test('a picture no page shows is one more', () => {
    expect(read({ 'a.md': '# A', 'pictures/old.png': 5 }).faults).toEqual([
      'pictures/old.png: no page shows this picture: show it on a page, or take the file away',
    ]);
  });
  test.each([
    ['pages: [a, a]', 'a is named twice'],
    ['pages: [a, b]', 'there is no page b.md'],
    ['pages: [c]', 'the page a is not in the list'],
    ['what: 1', 'write "pages:"'],
    ['pages: [', 'pages.yaml:1'],
    ['pages:\n  - group: W\n    pages: [a]\n  - c\n  - group: W\n    pages: [d]', 'the group W is named twice'],
    ['pages:\n  - a\n  - group: W\n    pages: [c]\n  - d', 'the pages without a group stand together'],
  ])('pages.yaml %p', (yaml, words) => {
    expect(read({ 'a.md': '# A', 'c.md': '# C', 'd.md': '# D', 'pages.yaml': yaml }).faults.join('\n')).toContain(
      words,
    );
  });
  test('nothing here, two files for one page, and what is too large', () => {
    expect(read({}).faults[0]).toContain('there is no page here');
    expect(read({ 'a.md': '# A', 'a.dh.md': '# A' }).faults[0]).toContain('two files for the page a');
    expect(read({ 'a.md': 'x'.repeat(DESIGN_LIMITS.pageBytes + 1) }).faults[0]).toContain('split it');
    expect(read({ 'a.md': '# A\n\n![x](p.png)', 'p.png': DESIGN_LIMITS.pictureBytes + 1 }).faults[0]).toContain(
      'a picture is at most 4 MB',
    );
    const seven = Object.fromEntries(
      Array.from({ length: 7 }, (_, at) => [`p${String(at)}.png`, DESIGN_LIMITS.pictureBytes]),
    );
    const page = `# A\n\n${Object.keys(seven)
      .map(path => `![x](${path})`)
      .join('\n\n')}`;
    expect(read({ 'a.md': page, ...seven }).faults.join('\n')).toContain('a design is at most 25 MB');
    const many = Object.fromEntries(
      Array.from({ length: DESIGN_LIMITS.pages + 1 }, (_, at) => [`p${String(at)}.md`, '# P']),
    );
    expect(read(many).faults[0]).toContain('at most 100');
    const small = Object.fromEntries(
      Array.from({ length: DESIGN_LIMITS.pictures + 1 }, (_, at) => [`p${String(at)}.png`, 1]),
    );
    const shown = Object.keys(small).map(path => `![x](${path})`);
    expect(read({ 'a.md': `# A\n\n${shown.join('\n\n')}`, ...small }).faults.join('\n')).toContain('at most 200');
  });
  test('a link that is no address at all is named as it stands', () => {
    expect(read({ 'a.md': '# A\n[x](%zz.md)' }).faults.join('\n')).toContain('the link goes to %zz.md');
  });
});

test('pages.yaml written from a version is read back as it was', () => {
  const pages = [
    { id: 'overview' },
    { id: 'rain', group: 'Water: "all"' },
    { id: 'tank', group: 'Water: "all"' },
    { id: 'yes', group: 'Earth' },
  ];
  const files = Object.fromEntries(pages.map(page => [`${page.id}.md`, '# T']));
  const found = read({ ...files, 'pages.yaml': pagesYaml(pages) });
  expect(found.faults).toEqual([]);
  expect(found.pages.map(({ id, group }) => (group === undefined ? { id } : { id, group }))).toEqual(pages);
});

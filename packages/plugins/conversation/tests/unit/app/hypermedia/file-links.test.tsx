/**
 * LINKS INSIDE A FILE THAT NAME ANOTHER FILE (`./other.md`, `../x.ts#L10`, `other.md#heading`). A file's text is drawn with a
 * `fileKey`; its relative links are read from the folder of that file, are links only once the file is PROVED (the surface's own
 * folder listing, the same proof as an `@file`), and open through the surface's own opener with the line the fragment names.
 * Outside a file (a chat message) the same words stay text.
 */
import { describe, expect, it } from 'bun:test';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { fileKeyPath, fileLinkCandidates, relativeFileLink } from '../../../../app/hypermedia/file-link.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fileUrlPolicy, hypermediaUrlPolicy } from '../../../../app/hypermedia/url-policy.ts';
import { inShell } from './surface-fixture.tsx';

describe('relativeFileLink', () => {
  it('reads a link from the folder of the file it stands in', () => {
    expect(relativeFileLink('docs/a/b.md', './c.md')).toEqual({ path: 'docs/a/c.md' });
    expect(relativeFileLink('docs/a/b.md', 'c.md')).toEqual({ path: 'docs/a/c.md' });
    expect(relativeFileLink('docs/a/b.md', '../x.ts')).toEqual({ path: 'docs/x.ts' });
    expect(relativeFileLink('README.md', 'docs/x.md')).toEqual({ path: 'docs/x.md' });
    expect(relativeFileLink('docs/a/b.md', 'with%20space.md')).toEqual({ path: 'docs/a/with space.md' });
  });

  it('reads #L10 and #L10-L20 as lines, and any other fragment as a heading of the file', () => {
    expect(relativeFileLink('a.md', 'x.ts#L10')).toEqual({ path: 'x.ts', line: 10 });
    expect(relativeFileLink('a.md', 'x.ts#L10-L20')).toEqual({ path: 'x.ts', line: 10, endLine: 20 });
    expect(relativeFileLink('a.md', 'x.ts#L20-L10')).toEqual({ path: 'x.ts', line: 20 });
    expect(relativeFileLink('a.md', 'x.ts#L0')).toEqual({ path: 'x.ts' });
    expect(relativeFileLink('a.md', 'other.md#heading')).toEqual({ path: 'other.md', heading: 'heading' });
    expect(relativeFileLink('a.md', 'other.md#My%20Heading')).toEqual({ path: 'other.md', heading: 'My Heading' });
    expect(relativeFileLink('a.md', 'other.md#')).toEqual({ path: 'other.md' });
  });

  it('names nothing outside the project, and nothing that is not a path', () => {
    for (const href of [
      '../x.md',
      'a/../../x.md',
      '/etc/passwd',
      '//evil.example/x',
      'https://example.com/x.md',
      'mailto:a@b.c',
      'javascript:alert(1)',
      '#only-a-heading',
      '?q=1',
      'a\\b.md',
      'a%00b.md',
      '%zz.md',
      'dir/',
      '',
    ])
      expect(relativeFileLink('a.md', href)).toBeNull();
    expect(relativeFileLink('docs/a.md', '../../x.md')).toBeNull();
  });
});

describe('fileKeyPath', () => {
  it('is the path of a file key, masked or not, and nothing for any other key', () => {
    expect(fileKeyPath('file:docs/a.md')).toBe('docs/a.md');
    expect(fileKeyPath('file:docs/a.md:masked')).toBe('docs/a.md');
    expect(fileKeyPath(undefined)).toBeNull();
    expect(fileKeyPath('agenda:A1:why')).toBeNull();
    expect(fileKeyPath('file:../x.md')).toBeNull();
  });
});

describe('fileLinkCandidates', () => {
  it('lists the files an inline link and a reference definition may point at', () => {
    const text = 'See [a](./a.md) and [b](../b.ts#L3), [c][x].\n\n[x]: sub/c.md\n[web](https://example.com)';
    expect(fileLinkCandidates('docs/index.md', text)).toEqual(['docs/a.md', 'b.ts', 'docs/sub/c.md']);
  });
});

describe('fileLinkCandidates, the forms a link is written in', () => {
  it('reads a target with parentheses, an angle-bracket target, an escape, a character reference and a definition in a quote', () => {
    const text = [
      '[page](./app/(auth)/page.tsx) and [doc](<./my file.md>) and [u](./foo\\_bar.md) and [amp](./a&amp;b.md)',
      '',
      '> [x]: ./quoted.md',
      '- [y]: <./listed one.md>',
    ].join('\n');
    expect(fileLinkCandidates('README.md', text)).toEqual([
      'app/(auth)/page.tsx',
      'my file.md',
      'foo_bar.md',
      'a&b.md',
      'quoted.md',
      'listed one.md',
    ]);
  });

  it('reads a link that stands right after an escaped, literal opener', () => {
    expect(fileLinkCandidates('a.md', String.raw`See \]([docs](docs.md))`)).toContain('docs.md');
    expect(fileLinkCandidates('a.md', String.raw`two \\](x.md)`)).toContain('x.md');
  });

  it('reads a link inside a short target, and an opener the words left alone, and passes a long target once', () => {
    expect(fileLinkCandidates('a.md', 'See ]([docs](docs.md))')).toContain('docs.md');
    expect(fileLinkCandidates('a.md', 'the code `](` then [docs](docs.md)')).toContain('docs.md');
    expect(fileLinkCandidates('a.md', `[a](b](${'c'.repeat(300)}.md)`).length).toBeLessThan(3);
    expect(fileLinkCandidates('a.md', '[a](one.md) then [b](<two.md>) and [c](three.md)')).toEqual([
      'one.md',
      'two.md',
      'three.md',
    ]);
  });

  it('asks about at most 100 files, and reads a text of nothing but openers in one pass', () => {
    const many = Array.from({ length: 150 }, (_, i) => `[f](./f${String(i)}.md)`).join(' ');
    expect(fileLinkCandidates('a.md', many)).toHaveLength(100);
    const hostile = '[\n'.repeat(150_000) + ']('.repeat(50_000) + '[x]: '.repeat(10_000);
    expect(fileLinkCandidates('a.md', hostile).length).toBeLessThanOrEqual(100);
  });
});

describe('fileUrlPolicy', () => {
  it('lets a relative path through, and everything the message door refuses stays refused', () => {
    expect(fileUrlPolicy('./a.md', 'link')).toBe('./a.md');
    expect(fileUrlPolicy('../x.ts#L10', 'link')).toBe('../x.ts#L10');
    expect(fileUrlPolicy('other.md#h', 'link')).toBe('other.md#h');
    expect(fileUrlPolicy('https://example.com', 'link')).toBe('https://example.com');
    expect(fileUrlPolicy('#heading', 'link')).toBe('#heading');
    for (const href of ['/d/x', '//evil', 'javascript:x', 'data:text/html,x', 'a\\b', 'a\u0000b', ''])
      expect(fileUrlPolicy(href, 'link')).toBeNull();
    expect(fileUrlPolicy('./a.png', 'image')).toBeNull();
  });

  it('is not the message door: a chat message never links a relative path', () => {
    expect(hypermediaUrlPolicy('./a.md', 'link')).toBeNull();
  });
});

const surfaceOf = (
  present: readonly string[],
  opened: Array<{ path: string; line?: number; endLine?: number; heading?: string }>,
) =>
  ({
    resolveFilePaths: async candidates =>
      new Map(candidates.filter(path => present.includes(path)).map(path => [path, path])),
    onCodeReferenceOpen: reference => void opened.push({ ...reference }),
  }) satisfies ReferenceSurface;

const settle = async () =>
  await interact(async () => {
    for (let spin = 0; spin < 8; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });

const drawFile = async (text: string, surface: ReferenceSurface, fileKey: string | undefined) => {
  const mounted = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={surface}>
        <HypermediaProse text={text} {...(fileKey === undefined ? {} : { fileKey })} />
      </ReferenceSurfaceProvider>,
    ) as never,
  );
  await settle();
  return mounted;
};

const TEXT =
  'Read [other](./other.md), [code](../src/x.ts#L10-L12) and [gone](./gone.md) or [site](https://example.com).';

describe('a relative link in a file', () => {
  it('is a link only for a file the listing proved, opens it with its lines, and says so for one that is not there', async () => {
    const opened: Array<{ path: string; line?: number; endLine?: number }> = [];
    const view = await drawFile(TEXT, surfaceOf(['docs/other.md', 'src/x.ts'], opened), 'file:docs/index.md');
    const links = [...view.container.querySelectorAll('a')].map(a => a.textContent);
    expect(links).toEqual(['other', 'code', 'site']);
    const missing = view.container.querySelector('.fy-file-link-missing');
    expect(missing?.textContent).toContain('gone');
    expect(missing?.textContent).toContain("can't open");
    expect(missing?.getAttribute('title')).toContain('docs/gone.md');

    await interact(() => (view.container.querySelectorAll('a')[1] as HTMLAnchorElement).click());
    await interact(() => (view.container.querySelectorAll('a')[0] as HTMLAnchorElement).click());
    expect(opened).toEqual([{ path: 'src/x.ts', line: 10, endLine: 12 }, { path: 'docs/other.md' }]);
    await view.unmount();
  });

  it('opens a link with a heading with that heading, for another file and for the same file', async () => {
    const opened: Array<{ path: string; line?: number; endLine?: number; heading?: string }> = [];
    const view = await drawFile(
      'See [a](./other.md#intro), [b](./index.md#top) and [c](./other.md).',
      surfaceOf(['docs/other.md', 'docs/index.md'], opened),
      'file:docs/index.md',
    );
    for (const link of [...view.container.querySelectorAll('a')])
      await interact(() => (link as HTMLAnchorElement).click());
    expect(opened).toEqual([
      { path: 'docs/other.md', heading: 'intro' },
      { path: 'docs/index.md', heading: 'top' },
      { path: 'docs/other.md' },
    ]);
    await view.unmount();
  });

  it('leaves a name the grammar will not write as a link as its words', async () => {
    const opened: Array<{ path: string; line?: number; endLine?: number }> = [];
    const view = await drawFile(
      'A [dotted](./notes.) and [ok](./ok.md).',
      surfaceOf(['notes.', 'ok.md'], opened),
      'file:README.md',
    );
    expect([...view.container.querySelectorAll('a')].map(a => a.textContent)).toEqual(['ok']);
    expect(view.container.querySelector('.fy-file-link-missing')).toBeNull();
    await view.unmount();
  });

  it('stays text where the surface can open nothing, and for a link that leaves the project', async () => {
    const view = await drawFile(
      'A [up](../../x.md) and [here](./other.md).',
      { resolveFilePaths: async c => new Map(c.map(path => [path, path])) },
      'file:a.md',
    );
    expect(view.container.querySelectorAll('a')).toHaveLength(0);
    expect(view.container.querySelector('.fy-file-link-missing')).toBeNull();
    expect(view.container.textContent).toContain('A up and here.');
    await view.unmount();
  });

  it('is the words alone in a chat message, even for a file that exists', async () => {
    const opened: Array<{ path: string }> = [];
    const view = await drawFile('A [word](./other.md) here.', surfaceOf(['other.md'], opened), undefined);
    expect(view.container.querySelectorAll('a')).toHaveLength(0);
    expect(view.container.textContent).toContain('A word here.');
    await view.unmount();
  });
});

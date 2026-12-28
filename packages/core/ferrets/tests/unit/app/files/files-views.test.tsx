import { beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseUnifiedDiff } from '../../../../app/features/files/files-model.ts';
import type { FsChange, FsEntry, FsFile } from '../../../../app/features/files/wire.ts';
import {
  BrowseList,
  ChangeIndicator,
  DiffBody,
  Failed,
  FileBody,
  Loading,
  Note,
  OpenFileTabs,
  SourceLines,
} from '../../../../app/features/files/files-views.tsx';
import { langFromPath } from '../../../../app/features/files/seams.tsx';
import { diffView } from '@ferretry/app/diff';
import { settleUntil } from '@ferretry/app/testing';
import { interact, mount, must } from '../support/dom.ts';

const byLabel = (container: HTMLElement, label: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[aria-label="${label}"]`), `an element labelled ${label}`);

const listing = (entries: readonly FsEntry[], extra: { truncated?: boolean } = {}) => ({
  root: '/work',
  path: '',
  entries: [...entries],
  ...extra,
});

describe('the Files notes', () => {
  it('carries a tone only when there is one, and states its retry', async () => {
    const view = await mount(
      <>
        <Note>plain</Note>
        <Note tone="warn" role="status">
          warned
        </Note>
        <Loading what="the ferret’s root" kind="bar" />
        <Failed what="the diff" error="offline" onRetry={() => {}} />
      </>,
    );
    const notes = view.container.querySelectorAll('.kt-fs-note');
    expect(notes[0]?.getAttribute('data-tone')).toBeNull();
    expect(notes[1]?.getAttribute('data-tone')).toBe('warn');
    expect(view.container.textContent).toContain('Loading the ferret’s root…');
    expect(view.container.textContent).toContain('Could not load the diff: offline');
    expect(must(view.container.querySelector('[role="alert"]'), 'the alert')).toBeDefined();
    await view.unmount();
  });

  it('retries on demand', async () => {
    let retried = 0;
    const view = await mount(<Failed what="the diff" error="offline" onRetry={() => (retried += 1)} />);
    await interact(() => byLabel(view.container, 'Retry loading the diff').click());
    expect(retried).toBe(1);
    await view.unmount();
  });
});

describe('the change indicator', () => {
  const render = (change: FsChange) => mount(<ChangeIndicator change={change} />);

  it('shows both counts and repeats the whole status in its accessible name', async () => {
    const view = await render({ path: 'a.ts', status: ' M', additions: 4, deletions: 2 });
    const marker = must(view.container.querySelector('.kt-fs-change'), 'the marker');
    expect(marker.getAttribute('role')).toBe('img');
    expect(marker.getAttribute('aria-label')).toBe('Modified (unstaged) · +4 · −2');
    expect(marker.textContent).toBe('+4−2');
    await view.unmount();
  });

  it('marks an untracked file as added even when git reported no counts', async () => {
    const view = await mount(<ChangeIndicator change={{ path: 'new.ts', status: '??' }} />);
    expect(must(view.container.querySelector('.kt-fs-change'), 'the marker').textContent).toBe('+');
    expect(must(view.container.querySelector('.kt-fs-change-dot'), 'the dot').getAttribute('data-tone')).toBe('accent');
    await view.unmount();
  });

  it('marks a deletion with a bare minus when the count is unknown', async () => {
    const view = await mount(<ChangeIndicator change={{ path: 'gone.ts', status: 'D ' }} />);
    expect(must(view.container.querySelector('.kt-fs-change'), 'the marker').textContent).toBe('−');
    await view.unmount();
  });

  it('shows no counts at all for a plain modification git did not measure', async () => {
    const view = await mount(<ChangeIndicator change={{ path: 'a.ts', status: ' M' }} />);
    expect(must(view.container.querySelector('.kt-fs-change'), 'the marker').textContent).toBe('');
    await view.unmount();
  });
});

describe('the directory listing', () => {
  it('offers folders, files and their change markers, and never a control that only refuses', async () => {
    const actions: string[] = [];
    const view = await mount(
      <BrowseList
        listing={listing([
          { name: 'src', type: 'dir' },
          { name: 'index.ts', type: 'file', size: 2_048 },
          { name: 'secrets.env', type: 'file', denied: true },
          { name: 'node_modules', type: 'dir', ignored: true },
          { name: 'outside', type: 'symlink', escapes: true },
        ])}
        dir="app"
        changes={new Map([['app/index.ts', { path: 'app/index.ts', status: ' M', additions: 1, deletions: 0 }]])}
        onEnter={path => actions.push(`enter:${path}`)}
        onOpenFile={path => actions.push(`open:${path}`)}
      />,
    );
    expect(view.container.querySelectorAll('li')).toHaveLength(6);
    // Refused rows are inert divs, not disabled buttons.
    expect(view.container.querySelectorAll('[data-inert="true"]')).toHaveLength(3);
    expect(view.container.textContent).toContain('not served — denylisted (secrets policy)');
    expect(view.container.textContent).toContain('symlink leaves this ferret’s folder — not served');
    expect(view.container.textContent).toContain('gitignored — content is not served');

    await interact(() => byLabel(view.container, 'Up to the ferret’s root').click());
    await interact(() => byLabel(view.container, 'Open folder src').click());
    await interact(() => byLabel(view.container, 'Open file index.ts, 2.0 KB, Modified (unstaged) · +1').click());
    expect(actions).toEqual(['enter:', 'enter:app/src', 'open:app/index.ts']);
    await view.unmount();
  });

  it('drops the up row at the root and says a folder is empty rather than looking broken', async () => {
    const view = await mount(<BrowseList listing={listing([])} dir="" onEnter={() => {}} onOpenFile={() => {}} />);
    expect(view.container.querySelector('[aria-label^="Up to"]')).toBeNull();
    expect(view.container.textContent).toContain('This folder is empty.');
    await view.unmount();
  });

  it('says outright when the daemon capped the listing', async () => {
    const view = await mount(
      <BrowseList
        listing={listing([{ name: 'a.ts', type: 'file' }], { truncated: true })}
        dir=""
        onEnter={() => {}}
        onOpenFile={() => {}}
      />,
    );
    expect(view.container.textContent).toContain('Listing truncated by the daemon');
    // A file with no reported size gets no size clause in its name.
    expect(view.container.querySelector('[aria-label="Open file a.ts"]')).not.toBeNull();
    await view.unmount();
  });
});

describe('the diff body', () => {
  beforeEach(() => diffView.forget());

  it('numbers both sides, signs additions and removals, and leaves headers unnumbered', async () => {
    const parsed = parseUnifiedDiff(
      [
        'diff --git a/a.ts b/a.ts',
        '@@ -1,3 +1,3 @@',
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
        '',
        '\\ No newline at end of file',
      ].join('\n'),
    );
    const view = await mount(<DiffBody parsed={parsed} path="a.txt" />);
    const rows = [...view.container.querySelectorAll('[data-diff-line]')];
    expect(rows.map(row => row.getAttribute('data-diff-line'))).toEqual(['context', 'del', 'add', 'context']);
    const numbers = (row: Element | undefined) =>
      [...(row?.querySelectorAll('[data-gutter]') ?? [])].map(each => each.textContent);
    expect(rows.map(numbers)).toEqual([
      ['1', '1'],
      ['2', ''],
      ['', '2'],
      ['3', '3'],
    ]);
    expect(rows.map(row => row.querySelector('.fy-diff-sign')?.textContent)).toEqual([' ', '−', '+', ' ']);
    // An empty line holds a space, so a copy keeps it; Git's word about the last line stands beside it, not in it.
    expect(rows[3]?.querySelector('[data-diff-text]')?.textContent).toBe(' ');
    expect(rows[3]?.textContent).toContain('no newline at end of file');
    expect(view.container.querySelector('[data-diff-hunk]')?.textContent).toBe('@@ -1,3 +1,3 @@');
    // Git's own plumbing is never shown.
    expect(view.container.textContent).not.toContain('diff --git');
    await view.unmount();
  });

  it('colours the code of each row by syntax when it knows the language, and changes nothing else', async () => {
    const parsed = parseUnifiedDiff(
      // The last rows are a multi-line string with a blank row inside: that row must keep its space, or a copy drops the line.
      ['@@ -1,2 +1,5 @@', ' const a = 1;', '-const b = "x";', '+const b = "y";', '+const c = `x', '+', '+y`;'].join(
        '\n',
      ),
    );
    const plain = await mount(<DiffBody parsed={parsed} path="notes" />);
    const coloured = await mount(<DiffBody parsed={parsed} path="a.ts" />);
    expect(plain.container.querySelectorAll('.hljs-keyword')).toHaveLength(0);
    const rows = (view: typeof plain) => [...view.container.querySelectorAll('[data-diff-line]')];
    expect(coloured.container.querySelectorAll('.hljs-keyword').length).toBeGreaterThanOrEqual(3);
    // Same rows, same text, same signs and numbers: only spans are added.
    expect(rows(coloured).map(row => row.textContent)).toEqual(rows(plain).map(row => row.textContent));
    await plain.unmount();
    await coloured.unmount();
  });

  it('says what changed about the file itself, and draws the hunks of a merge, whose header has another form', async () => {
    const parsed = parseUnifiedDiff(
      ['diff --cc a.txt', 'old mode 100644', 'new mode 100755', '@@@ -1,1 -1,1 +1,2 @@@', '  both', '++mine'].join(
        '\n',
      ),
    );
    const view = await mount(<DiffBody parsed={parsed} path="a.txt" />);
    expect([...view.container.querySelectorAll('.kt-fs-diff-note')].map(each => each.textContent)).toContain(
      'new mode 100755',
    );
    expect(view.container.querySelectorAll('[data-diff-line]')).toHaveLength(2);
    await interact(() => diffView.set({ wrap: false }));
    expect(view.container.querySelectorAll('[data-diff-line]')).toHaveLength(2);
    await view.unmount();
  });

  it('reads the device’s one choice: wrap off keeps every line on its own row', async () => {
    const view = await mount(
      <DiffBody parsed={parseUnifiedDiff(['@@ -1,1 +1,1 @@', '-a', '+b'].join('\n'))} path="a.txt" />,
    );
    expect(view.container.querySelector('[data-diff-pane]')).toBeNull();
    await interact(() =>
      must(view.container.querySelector<HTMLInputElement>('input[type="checkbox"]'), 'Wrap').click(),
    );
    expect(view.container.querySelectorAll('[data-diff-pane] [data-diff-line]')).toHaveLength(2);
    await view.unmount();
  });
});

describe('the source-line view', () => {
  it('states a single highlighted line and marks it current', async () => {
    const view = await mount(
      <SourceLines content={'one\ntwo\nthree'} html={null} selection={{ line: 2, column: 5 }} />,
    );
    expect(view.container.textContent).toContain('Line 2, column 5 highlighted.');
    const current = must(view.container.querySelector('[aria-current="location"]'), 'the current line');
    expect(current.getAttribute('data-line')).toBe('2');
    expect(current.getAttribute('data-column')).toBe('5');
    await view.unmount();
  });

  it('clamps a range that runs past the end of the file and says so', async () => {
    const view = await mount(<SourceLines content={'one\ntwo'} html={null} selection={{ line: 1, endLine: 9 }} />);
    expect(view.container.textContent).toContain('Lines 1–9 requested; this file ends at line 2.');
    expect(must(view.container.querySelector('[data-highlighted="true"]'), 'the band').getAttribute('data-lines')).toBe(
      '2',
    );
    await view.unmount();
  });

  it('refuses to invent a line that does not exist', async () => {
    const view = await mount(<SourceLines content={'only one line'} html={null} selection={{ line: 7 }} />);
    const rail = must(view.container.querySelector('.kt-fs-location'), 'the location rail');
    expect(rail.getAttribute('data-tone')).toBe('warn');
    expect(rail.textContent).toContain('Line 7 does not exist; this file has 1 line.');
    await view.unmount();
  });

  it('says "lines" in the plural for a longer file', async () => {
    const view = await mount(<SourceLines content={'a\nb\nc'} html={null} selection={{ line: 9 }} />);
    expect(must(view.container.querySelector('.kt-fs-location'), 'the rail').textContent).toContain('has 3 lines.');
    await view.unmount();
  });

  it('paints highlighter markup line by line when there is any', async () => {
    const view = await mount(
      <SourceLines
        content={'const a = 1;\nconst b = 2;'}
        html={'<span class="hljs-keyword">const</span> a = 1;\n<span class="hljs-keyword">const</span> b = 2;'}
        lang="ts"
        selection={{ line: 1 }}
      />,
    );
    expect(view.container.querySelectorAll('.hljs-keyword').length).toBeGreaterThan(0);
    expect(must(view.container.querySelector('code'), 'a code cell').className).toContain('language-ts');
    await view.unmount();
  });
});

const file = (overrides: Partial<FsFile> = {}): FsFile => ({
  path: 'src/a.ts',
  size: 12,
  content: 'const a = 1;',
  ...overrides,
});

describe('the file body', () => {
  it('shows the daemon’s refusal instead of a blank pane', async () => {
    const view = await mount(<FileBody file={file({ binary: true, content: undefined })} path="a.bin" />);
    expect(view.container.textContent).toContain('This file is binary');
    await view.unmount();
  });

  it('says a file is empty rather than rendering an empty code block', async () => {
    const view = await mount(<FileBody file={file({ content: '' })} path="empty.ts" />);
    expect(view.container.textContent).toContain('This file is empty.');
    await view.unmount();
  });

  it('renders a Markdown file as Markdown, and as numbered source lines the moment a line is selected', async () => {
    const view = await mount(<FileBody file={file({ content: '# Title\n\nbody' })} path="README.md" />);
    expect(view.container.querySelector('.kt-fs-md')).not.toBeNull();
    expect(must(view.container.querySelector('.kt-fs-md h1'), 'the heading').textContent).toBe('Title');

    await view.render(<FileBody file={file({ content: '# Title\n\nbody' })} path="README.md" raw />);
    expect(view.container.querySelector('.kt-fs-md')).toBeNull();
    expect(must(view.container.querySelector('pre'), 'the raw source').textContent).toBe('# Title\n\nbody');

    await view.render(
      <FileBody file={file({ content: '# Title\n\nbody' })} path="README.md" selection={{ line: 1 }} />,
    );
    expect(view.container.querySelector('.kt-fs-md')).toBeNull();
    expect(view.container.querySelector('.kt-fs-location')).not.toBeNull();
    await view.unmount();
  });

  it('numbers every source view in one hidden gutter beside the code, sized for the last number', async () => {
    const text = `${Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
    const view = await mount(<FileBody file={file({ content: text })} path="notes.txt" raw />);
    const nums = must(view.container.querySelector('.kt-fs-nums'), 'the gutter');
    expect(nums.getAttribute('aria-hidden')).toBe('true');
    expect(nums.textContent?.split('\n')).toHaveLength(120);
    expect(nums.textContent?.endsWith('\n120')).toBeTrue();
    expect(view.container.querySelector('.kt-fs-grid')?.getAttribute('style')).toContain('--kt-fs-digits: 3');
    expect(must(view.container.querySelector('pre'), 'the code').textContent).toBe(text);
    await view.unmount();
  });

  it('draws a masked Markdown file as Markdown from the masked text, says so, and lets no mask act as markup', async () => {
    const text = '# Title\n\nkey: ********\n\n********\n\n**bold** [docs](https://example.test/********)\n';
    const view = await mount(<FileBody file={file({ content: text, redacted: true })} path="README.md" />);
    const body = must(view.container.querySelector('.kt-fs-md'), 'the rendered body');
    expect(must(body.querySelector('h1'), 'the heading').textContent).toBe('Title');
    expect(view.container.textContent).toContain('private values masked — this is not the file');
    // A run of stars that stood where a value was is a mask: never a rule, an emphasis, or a part of a link's words.
    expect(body.querySelector('hr')).toBeNull();
    expect(body.textContent).toContain('key: ∗∗∗∗∗∗∗∗');
    expect(body.textContent).not.toContain('********');
    expect(body.querySelector('strong')?.textContent).toBe('bold');
    expect(view.container.querySelector('pre')).toBeNull();
    await view.unmount();
  });

  it('draws an ignored Markdown file with the note above the text, beside the masked note when both apply', async () => {
    const text = '# Plan\n\nkey: ********\n';
    const ignored = await mount(<FileBody file={file({ content: '# Plan\n', ignored: true })} path="docs/PLAN.md" />);
    expect(ignored.container.textContent).toContain('Ignored by git');
    expect(ignored.container.textContent).not.toContain('private values masked');
    expect(must(ignored.container.querySelector('.kt-fs-md h1'), 'the heading').textContent).toBe('Plan');
    expect(ignored.container.querySelector('[role="status"]')?.nextElementSibling?.className).toContain('kt-fs-md');
    await ignored.unmount();
    const both = await mount(<FileBody file={file({ content: text, ignored: true, redacted: true })} path="PLAN.md" />);
    const notes = [...both.container.querySelectorAll('[role="status"]')].map(note => note.textContent);
    expect(notes).toEqual(['Ignored by git', 'private values masked — this is not the file']);
    await both.unmount();
    // The source view carries the note too; a file the daemon refused says why and has no note.
    const source = await mount(<FileBody file={file({ content: 'x\n', ignored: true })} path="PLAN.md" raw />);
    expect(source.container.textContent).toContain('Ignored by git');
    await source.unmount();
    const refused = await mount(<FileBody file={file({ ignored: true, content: undefined })} path="PLAN.md" />);
    expect(refused.container.textContent).toContain('This file is gitignored');
    expect(refused.container.textContent).not.toContain('Ignored by git');
    await refused.unmount();
  });

  it('keeps an fy-render fence in a Markdown file as code: no door is lent to a file', async () => {
    const text = '# T\n\n```fy-render\n{"kind":"svg","src":"<svg/>"}\n```\n';
    const view = await mount(<FileBody file={file({ content: text })} path="NOTES.md" />);
    expect(view.container.querySelector('.kt-fs-md img, .kt-fs-md iframe')).toBeNull();
    expect(view.container.querySelector('.kt-fs-md')?.textContent).toContain('"kind":"svg"');
    await view.unmount();
  });

  it('keeps the touch-target rule off the heading anchor, so a heading starts where the text does', () => {
    const css = readFileSync(new URL('../../../../app/features/files/files.css', import.meta.url), 'utf8');
    const rules = css.split('\n').filter(line => line.includes('.kt-fs-md :is(.md, .fy-hm) a[href]'));
    expect(rules.length).toBeGreaterThanOrEqual(2);
    for (const rule of rules) expect(rule).toContain(':not(.h-anchor)');
  });

  it('keeps the source view of a masked Markdown file exactly as the daemon sent it', async () => {
    const view = await mount(
      <FileBody file={file({ content: 'key: ****\n****\n', redacted: true })} path="README.md" raw />,
    );
    expect(view.container.querySelector('.kt-fs-md')).toBeNull();
    expect(must(view.container.querySelector('pre'), 'the source').textContent).toBe('key: ****\n****\n');
    await view.unmount();
  });

  it('draws a Markdown file over the parse limit as text the page never parses, and loses none of it', async () => {
    const big = `# Big\n\n${'word *x* '.repeat(15_000)}\n`;
    const view = await mount(<FileBody file={file({ content: big })} path="BIG.md" />);
    expect(view.container.querySelector('.kt-fs-md em')).toBeNull();
    expect(view.container.querySelector('.kt-fs-md')?.textContent).toContain(big.trim());
    await view.unmount();
  });

  it('highlights recognised code, and shows it as escaped plain text when raw', async () => {
    const view = await mount(<FileBody file={file()} path="src/a.ts" />);
    expect(view.container.querySelector('code.hljs.language-typescript')).not.toBeNull();
    expect(view.container.querySelectorAll('.hljs-keyword').length).toBeGreaterThan(0);
    expect(must(view.container.querySelector('pre'), 'the block').textContent).toBe('const a = 1;');

    await view.render(<FileBody file={file()} path="src/a.ts" raw />);
    expect(view.container.querySelector('code')).toBeNull();
    expect(must(view.container.querySelector('pre'), 'the raw block').textContent).toBe('const a = 1;');
    await view.unmount();
  });

  it('colours a file and a diff whose language comes late (Kotlin) when it is here, with the same text before and after', async () => {
    const parsed = parseUnifiedDiff(['@@ -1,1 +1,1 @@', '-val a = 1', '+val a = 2'].join('\n'));
    const view = await mount(
      <>
        <FileBody file={file({ content: 'val a = 1' })} path="src/A.kt" />
        <DiffBody parsed={parsed} path="src/A.kt" />
      </>,
    );
    const text = view.container.textContent;
    const coloured = (part: string) => view.container.querySelectorAll(`${part} .hljs-keyword`).length;
    await settleUntil(
      () => coloured('.kt-fs-pre') === 1 && coloured('[data-diff-line]') === 2,
      () => `the colours of both: ${view.container.innerHTML}`,
      interact,
    );
    expect(view.container.textContent).toBe(text);
    await view.unmount();
  });

  it('never interprets a file’s text as markup', async () => {
    const view = await mount(
      <FileBody file={file({ content: '<img src=x onerror=alert(1)><b>hi</b>' })} path="src/a.ts" />,
    );
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.querySelector('b')).toBeNull();
    expect(view.container.textContent).toContain('<img src=x onerror=alert(1)><b>hi</b>');
    await view.unmount();
  });

  it('falls back to plain text for a language the highlighter does not know', async () => {
    const view = await mount(<FileBody file={file({ content: 'plain words' })} path="notes.txt" />);
    expect(view.container.querySelector('code')).toBeNull();
    expect(view.container.textContent).toContain('plain words');
    await view.unmount();
  });
});

describe('langFromPath', () => {
  it('names a registered language for a known extension and Dockerfile, and nothing otherwise', () => {
    expect(langFromPath('src/a.ts')).toBe('typescript');
    expect(langFromPath('README.MD')).toBe('markdown');
    expect(langFromPath('deploy/Dockerfile')).toBe('dockerfile');
    expect(langFromPath('notes.txt')).toBeUndefined();
    expect(langFromPath('LICENSE')).toBeUndefined();
    expect(langFromPath(undefined)).toBeUndefined();
  });
});

describe('the open-file rail', () => {
  it('S-0167 activates and closes by full path while showing only the base name', async () => {
    const actions: string[] = [];
    const view = await mount(
      <OpenFileTabs
        tabs={[
          { path: 'packages/pwa/src/components/files-tab.tsx', view: 'normal' },
          { path: 'README.md', view: 'raw' },
        ]}
        activePath="README.md"
        onActivate={path => actions.push(`show:${path}`)}
        onClose={path => actions.push(`close:${path}`)}
      />,
    );
    const rail = must(view.container.querySelector('.kt-fs-tabs'), 'the rail');
    expect(rail.getAttribute('role')).toBe('toolbar');
    expect(rail.getAttribute('aria-label')).toBe('Open files');
    expect(view.container.textContent).toContain('files-tab.tsx');
    expect(view.container.textContent).not.toContain('packages/pwa/src/components/files-tab.tsx');
    expect(byLabel(view.container, 'Show README.md').getAttribute('aria-pressed')).toBe('true');

    await interact(() => byLabel(view.container, 'Show packages/pwa/src/components/files-tab.tsx').click());
    await interact(() => byLabel(view.container, 'Close README.md').click());
    expect(actions).toEqual(['show:packages/pwa/src/components/files-tab.tsx', 'close:README.md']);
    await view.unmount();
  });
});

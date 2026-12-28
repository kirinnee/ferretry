import { afterEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { ensureDom, interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { PART_CHARS } from '../../../app/features/diff/file-parts.ts';
import { PullFilesView, CommittedMarkdown } from '../../../app/features/diff/index.ts';
import { RenderedDiff } from '../../../app/features/diff/rendered-diff.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import type { PullContentAnswer, PullFile } from '../../../contract/index.ts';

const REPO = { provider: 'github', owner: 'octo', name: 'widgets' } as const;
const P = '11111111-1111-4111-8111-111111111111';
const FILES = 'GET /v1/pulls/:project/:repo/:number/files';
const CONTENT = 'GET /v1/pulls/:project/:repo/:number/content';
const PATCH = '@@ -1,2 +1,2 @@\n keep\n-old line\n+new line';

const md = (path: string, status: PullFile['status'], extra: Partial<PullFile> = {}): PullFile => ({
  path,
  status,
  additions: 1,
  deletions: 1,
  patch: PATCH,
  ...extra,
});
const FILE_LIST: PullFile[] = [
  md('docs/guide.md', 'modified'),
  md('docs/new.md', 'added', { deletions: 0 }),
  md('docs/gone.md', 'removed', { additions: 0 }),
  md('docs/moved.md', 'renamed', { previousPath: 'docs/was.md' }),
  { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: PATCH },
];

const text = (value: string): PullContentAnswer => ({ kind: 'text', text: value, sha: 'c'.repeat(40) });

interface Asked {
  readonly side: string;
  readonly path: string;
}
/** A fake daemon: the files route answers `files`; the content route answers from `texts` keyed `side:path`. */
function fakeClient(
  texts: Readonly<Record<string, PullContentAnswer>>,
  asked: Asked[] = [],
  files: readonly PullFile[] = FILE_LIST,
): PullsClient {
  return {
    call: (async (route: string, init?: { query?: Record<string, string> }) => {
      if (route === FILES) return { files, truncated: false, unreadable: 0, fromCache: false };
      if (route !== CONTENT) throw new Error(`unexpected ${route}`);
      const side = init?.query?.side ?? '';
      const path = init?.query?.path ?? '';
      asked.push({ side, path });
      const found = texts[`${side}:${path}`];
      if (found === undefined) throw new Error('GitHub does not have that');
      return found;
    }) as PullsClient['call'],
  };
}

const viewport = (width: number): void => {
  ensureDom();
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    { width, height: 900 },
  );
};

/**
 * Says how wide the rendered box measures, and tells the view (it listens for `resize`). The box's own width is what the view
 * reads, so it is set on exactly that element and not on the window: another file in the same process can never change it.
 */
let original: (() => DOMRect) | undefined;
let putRectBack: (() => void) | undefined;
const resizeTo = async (width: number): Promise<void> => {
  ensureDom();
  original ??= HTMLElement.prototype.getBoundingClientRect;
  putRectBack ??= rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  const keep = original;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.hasAttribute('data-rendered-file')
      ? ({ width, height: 400, top: 0, left: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
      : keep.call(this);
  };
  await interact(() => {
    window.dispatchEvent(new Event('resize'));
  });
};

const view = (client: PullsClient) => <PullFilesView client={client} number={7} project={P} repo={REPO} />;
const ready = async (container: HTMLElement): Promise<void> =>
  await settleUntil(() => container.querySelector('[data-pulls-files="ready"]') !== null, 'the files', interact);
const card = (container: HTMLElement, path: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[data-diff-file="${path}"]`), `card ${path}`);
const choose = async (container: HTMLElement, path: string, choice: 'raw' | 'rendered'): Promise<void> => {
  const button = must(
    card(container, path).querySelector<HTMLElement>(`[data-diff-view-toggle] [data-diff-view="${choice}"]`),
    choice,
  );
  await interact(() => button.click());
};
const sidesOf = (root: Element): string[] =>
  [...root.querySelectorAll('[data-rendered-side]')].map(side => side.getAttribute('data-rendered-side') ?? '');

afterEach(() => {
  putRectBack?.();
  putRectBack = undefined;
  original = undefined;
  try {
    window.localStorage.clear();
  } catch {
    // no DOM yet
  }
});

const TEXTS = {
  'head:docs/guide.md': text('# Guide\n\nNew words with a [link](https://example.com/x).'),
  'base:docs/guide.md': text('# Guide\n\nOld words.'),
  'head:docs/new.md': text('# Brand new'),
  'base:docs/gone.md': text('# Going away'),
  'head:docs/moved.md': text('# Moved here'),
  'base:docs/was.md': text('# Was there'),
};

describe('Markdown in the Files tab', () => {
  it('a changed Markdown file shows its raw diff first, offers Raw diff / Rendered, and reads nothing until asked', async () => {
    viewport(1280);
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(TEXTS, asked)));
    await ready(container);
    const guide = card(container, 'docs/guide.md');
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();
    expect(guide.querySelector('[data-rendered-file]')).toBeNull();
    const pressed = [...guide.querySelectorAll('[data-diff-view-toggle] button')].map(
      b => `${b.textContent}:${b.getAttribute('aria-pressed')}`,
    );
    expect(pressed).toEqual(['Raw diff:true', 'Rendered:false']);
    expect(card(container, 'src/a.ts').querySelector('[data-diff-view-toggle]')).toBeNull();
    expect(asked).toEqual([]);
    await unmount();
  });

  it('Rendered draws the old and the new file side by side on a wide screen, old first; Raw diff brings the diff back', async () => {
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(TEXTS, asked)));
    await ready(container);
    await resizeTo(1280);
    await choose(container, 'docs/guide.md', 'rendered');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-diff]') !== null, 'the rendered diff', interact);
    expect(guide.querySelector('[data-diff-body]')).toBeNull();
    expect(guide.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('split');
    expect(sidesOf(guide)).toEqual(['old', 'new']);
    expect(guide.querySelector('[data-rendered-side="old"]')?.textContent).toContain('Old words.');
    expect(guide.querySelector('[data-rendered-side="new"]')?.textContent).toContain('New words');
    expect(asked.sort((a, b) => a.side.localeCompare(b.side))).toEqual([
      { side: 'base', path: 'docs/guide.md' },
      { side: 'head', path: 'docs/guide.md' },
    ]);
    await choose(container, 'docs/guide.md', 'raw');
    expect(guide.querySelector('[data-rendered-file]')).toBeNull();
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();
    await unmount();
  });

  it('below 768 px the two versions stack, the new one first', async () => {
    const { container, unmount } = await mount(view(fakeClient(TEXTS)));
    await ready(container);
    await resizeTo(390);
    await choose(container, 'docs/guide.md', 'rendered');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-diff]') !== null, 'the rendered diff', interact);
    expect(guide.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('stacked');
    expect(sidesOf(guide)).toEqual(['new', 'old']);
    await unmount();
  });

  it('an added file shows only its new text, a deleted one only its old, a renamed one reads the old text under its old name', async () => {
    viewport(1280);
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(TEXTS, asked)));
    await ready(container);
    for (const path of ['docs/new.md', 'docs/gone.md', 'docs/moved.md']) await choose(container, path, 'rendered');
    await settleUntil(
      () => container.querySelectorAll('[data-rendered-diff]').length === 3,
      'three rendered files',
      interact,
    );
    expect(sidesOf(card(container, 'docs/new.md'))).toEqual(['new']);
    expect(sidesOf(card(container, 'docs/gone.md'))).toEqual(['old']);
    expect(sidesOf(card(container, 'docs/moved.md'))).toEqual(['old', 'new']);
    expect(card(container, 'docs/moved.md').textContent).toContain('Was there');
    expect(asked.map(a => `${a.side}:${a.path}`).sort()).toEqual([
      'base:docs/gone.md',
      'base:docs/was.md',
      'head:docs/moved.md',
      'head:docs/new.md',
    ]);
    await unmount();
  });

  it('the choice belongs to one file and is not kept: another file stays raw, and a fresh view starts raw again', async () => {
    viewport(1280);
    const first = await mount(view(fakeClient(TEXTS)));
    await ready(first.container);
    await choose(first.container, 'docs/guide.md', 'rendered');
    expect(card(first.container, 'docs/new.md').querySelector('[data-diff-body]')).not.toBeNull();
    expect(card(first.container, 'docs/new.md').querySelector('[data-rendered-file]')).toBeNull();
    await first.unmount();
    const second = await mount(view(fakeClient(TEXTS)));
    await ready(second.container);
    expect(card(second.container, 'docs/guide.md').querySelector('[data-diff-body]')).not.toBeNull();
    await second.unmount();
  });

  it('a file too large to render says so and the raw diff is one press away; a failed read says what failed', async () => {
    viewport(1280);
    const texts = {
      ...TEXTS,
      'head:docs/guide.md': { kind: 'too_large', size: 2_000_000 } as PullContentAnswer,
    };
    const { container, unmount } = await mount(view(fakeClient(texts)));
    await ready(container);
    await choose(container, 'docs/guide.md', 'rendered');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-notice]') !== null, 'the notice', interact);
    expect(guide.querySelector('[data-rendered-notice]')?.textContent).toBe('Too large to render — raw diff only.');
    expect(guide.querySelector('[data-rendered-side]')).toBeNull();
    await choose(container, 'docs/guide.md', 'raw');
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();

    await unmount();

    const failing = await mount(view(fakeClient({})));
    await ready(failing.container);
    await choose(failing.container, 'docs/guide.md', 'rendered');
    const bad = card(failing.container, 'docs/guide.md');
    await settleUntil(() => bad.querySelector('[data-rendered-notice]') !== null, 'the failure', interact);
    expect(bad.querySelector('[data-rendered-notice]')?.textContent).toBe('GitHub does not have that');
    await failing.unmount();
  });

  it('draws Markdown as Markdown: a link opens safely, raw HTML and script never become elements', async () => {
    viewport(1280);
    const texts = {
      ...TEXTS,
      'head:docs/guide.md': text(
        '# Hi\n\n[docs](https://example.com/x)\n\n<script>window.__ran = 1</script>\n\n<b onclick="x()">raw</b>',
      ),
    };
    const { container, unmount } = await mount(view(fakeClient(texts)));
    await ready(container);
    await choose(container, 'docs/guide.md', 'rendered');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-diff]') !== null, 'rendered', interact);
    const side = must(guide.querySelector('[data-rendered-side="new"]'), 'new side');
    expect(side.querySelector('strong')?.textContent).toBe('Hi');
    const link = must(side.querySelector('a[href="https://example.com/x"]'), 'the link');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    expect(side.querySelector('script')).toBeNull();
    expect(side.querySelector('[onclick]')).toBeNull();
    expect((window as unknown as { __ran?: number }).__ran).toBeUndefined();
    await unmount();
  });
});

describe('a file of a pull request is drawn like its comments', () => {
  const FILE = [
    'Ask :lead about &F12 and [the book](https://example.com/book), then [the next page](../next.md) and [home](/d/desk).',
    '',
    '![a boat](https://example.com/boat.png) and a \u202Eword\u2060',
    '',
    '<!-- a note for whoever reads the file -->',
    '',
    '```fy-render html',
    '<script>window.__ran = 1</script>',
    '```',
  ].join('\n');
  /** A chat around the page, with doors of its own. */
  const doors: ReferenceSurface = {
    agentReferenceResolver: () => ({ daemonId: 'd1', sessionId: 's1', name: 'lead' }),
    taskReferenceResolver: () => true,
    onTaskOpen: () => undefined,
    onNavigate: () => undefined,
    fences: { draw: () => <iframe title="drawn" /> },
  };
  const read = (root: Element): void => {
    const said = root.textContent ?? '';
    expect(root.querySelector('img, iframe, script, a[data-fy-reference]')).toBeNull();
    // The one link is the outside one, and its address stands beside its words; the other two are words.
    expect([...root.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual([
      'https://example.com/book',
    ]);
    for (const words of [
      ':lead about &F12',
      'the book (https://example.com/book)',
      'the next page',
      'home',
      'a boat',
      '<!-- a note for whoever reads the file -->',
      '<script>window.__ran = 1</script>',
      'U+202E',
      'U+2060',
    ])
      expect(said).toContain(words);
    expect(said).not.toMatch(/[\u202E\u2060]/u);
  };

  it('in both versions of a changed file, and in one that did not change', async () => {
    const both = await mount(
      <ReferenceSurfaceProvider surface={doors}>
        <RenderedDiff newText={FILE} oldText={FILE} width={1000} />
      </ReferenceSurfaceProvider>,
    );
    for (const name of ['old', 'new'])
      read(must(both.container.querySelector(`[data-rendered-side="${name}"] [data-pull-file-text]`), name));
    await both.unmount();
    const whole = await mount(
      <ReferenceSurfaceProvider surface={doors}>
        <CommittedMarkdown contentOf={async () => text(FILE)} path="README.md" />
      </ReferenceSurfaceProvider>,
    );
    await settleUntil(() => whole.container.querySelector('[data-pull-file-text]') !== null, 'the file', interact);
    read(must(whole.container.querySelector('[data-pull-file-text]'), 'the file'));
    await whole.unmount();
  });

  it('says how much of a long one stands there, and goes on to its last word by a press', async () => {
    const line = 'watered\n\n';
    const long = `${line.repeat(Math.ceil((PART_CHARS * 2) / line.length))}the end`;
    const all = long.length.toLocaleString('en-US');
    const shown = await mount(<RenderedDiff newText={long} oldText="short" width={1000} />);
    const more = () => shown.container.querySelectorAll('[data-pull-file-more]');
    expect(more()).toHaveLength(1);
    expect(more()[0]?.textContent).toBe(`The first 29,997 of ${all} characters of this file.Show more`);
    expect(shown.container.textContent).not.toContain('the end');
    for (const last of [false, true]) {
      await interact(() => must(more()[0]?.querySelector('button'), 'Show more').click());
      expect(shown.container.textContent?.includes('the end')).toBe(last);
    }
    expect(more()).toHaveLength(0);
    await shown.unmount();
  });
});

describe('RenderedDiff, the seam', () => {
  it('takes only the two texts and a width: split from 768 px, stacked with the new first below, one side alone when the other is absent', async () => {
    const wide = await mount(<RenderedDiff newText="after" oldText="before" width={768} />);
    expect(wide.container.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('split');
    expect(sidesOf(wide.container)).toEqual(['old', 'new']);
    await wide.unmount();
    const narrow = await mount(<RenderedDiff newText="after" oldText="before" width={767} />);
    expect(narrow.container.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('stacked');
    expect(sidesOf(narrow.container)).toEqual(['new', 'old']);
    await narrow.unmount();
    const added = await mount(<RenderedDiff newText="after" oldText={undefined} width={1400} />);
    expect(sidesOf(added.container)).toEqual(['new']);
    expect(added.container.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('stacked');
    await added.unmount();
  });
});

describe('a Markdown file the PR does not change', () => {
  it('is drawn whole from the head commit; one that is not there says so', async () => {
    const asked: Asked[] = [];
    const contentOf = async (side: 'base' | 'head', path: string): Promise<PullContentAnswer> => {
      asked.push({ side, path });
      return path === 'README.md' ? text('# Readme\n\nHello.') : { kind: 'absent' };
    };
    const shown = await mount(<CommittedMarkdown contentOf={contentOf} path="README.md" />);
    await settleUntil(() => shown.container.querySelector('strong') !== null, 'the heading', interact);
    expect(shown.container.querySelector('strong')?.textContent).toBe('Readme');
    expect(asked).toEqual([{ side: 'head', path: 'README.md' }]);
    await shown.unmount();
    const missing = await mount(<CommittedMarkdown contentOf={contentOf} path="gone.md" />);
    await settleUntil(() => missing.container.querySelector('[data-rendered-notice]') !== null, 'the notice', interact);
    expect(missing.container.querySelector('[data-rendered-notice]')?.textContent).toContain('not there');
    await missing.unmount();
  });
});

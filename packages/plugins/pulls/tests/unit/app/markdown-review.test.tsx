import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { diffView } from '@ferretry/app/ui';
import { ensureDom, interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { PART_CHARS } from '../../../app/features/diff/file-parts.ts';
import { PullFilesView, CommittedMarkdown } from '../../../app/features/diff/index.ts';
import { readOnce } from '../../../app/features/diff/read-once.ts';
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
/** Code or Rendered, over all the files. */
const choose = async (container: HTMLElement, choice: 'code' | 'drawn'): Promise<void> => {
  const button = must(container.querySelector<HTMLElement>(`[data-diff-bar] [data-segment="${choice}"]`), choice);
  await interact(() => button.click());
};
const sidesOf = (root: Element): string[] =>
  [...root.querySelectorAll('[data-rendered-side]')].map(side => side.getAttribute('data-rendered-side') ?? '');

// Everything is near: what is read when is judged where a test moves the screen itself (the app's own `drawn.test.tsx`).
let putObserverBack: (() => void) | undefined;
beforeEach(() => {
  diffView.forget();
  putObserverBack = rememberOwn(globalThis, 'IntersectionObserver');
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
});

afterEach(() => {
  putObserverBack?.();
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
  it('a changed Markdown file shows its code first, Rendered is offered for all of them, and nothing is read until asked', async () => {
    viewport(1280);
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(TEXTS, asked)));
    await ready(container);
    const guide = card(container, 'docs/guide.md');
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();
    expect(guide.querySelector('[data-rendered-file]')).toBeNull();
    const offered = [...container.querySelectorAll('[aria-label="How to show Markdown and pictures"] button')].map(
      b => `${b.textContent}:${b.getAttribute('aria-checked')}`,
    );
    expect(offered).toEqual(['Code:true', 'Rendered:false']);
    expect(asked).toEqual([]);
    await unmount();
    const plain = await mount(view(fakeClient(TEXTS, asked, [FILE_LIST[4] as PullFile])));
    await ready(plain.container);
    expect(plain.container.querySelector('[data-segment="drawn"]'), 'nothing here can be drawn').toBeNull();
    await plain.unmount();
  });

  it('Rendered draws the old and the new file side by side on a wide screen, old first; Code brings the diff back, and nothing is read twice', async () => {
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(TEXTS, asked, [FILE_LIST[0] as PullFile])));
    await ready(container);
    await resizeTo(1280);
    await choose(container, 'drawn');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-diff]') !== null, 'the rendered diff', interact);
    expect(guide.querySelector('[data-diff-body]')).toBeNull();
    expect(guide.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('split');
    expect(sidesOf(guide)).toEqual(['old', 'new']);
    await interact(() => diffView.set({ split: false }));
    expect(guide.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff'), 'Unified').toBe('stacked');
    await interact(() => diffView.set({ split: true }));
    expect(guide.querySelector('[data-rendered-side="old"]')?.textContent).toContain('Old words.');
    expect(guide.querySelector('[data-rendered-side="new"]')?.textContent).toContain('New words');
    expect(asked.sort((a, b) => a.side.localeCompare(b.side))).toEqual([
      { side: 'base', path: 'docs/guide.md' },
      { side: 'head', path: 'docs/guide.md' },
    ]);
    await choose(container, 'code');
    expect(guide.querySelector('[data-rendered-file]')).toBeNull();
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();
    await choose(container, 'drawn');
    await settleUntil(() => guide.querySelector('[data-rendered-diff]') !== null, 'rendered again', interact);
    expect(asked).toHaveLength(2);
    await unmount();
  });

  it('the viewer stands under the row of its file: no frame of ours round it, and no switch of ours over it when every file is one', async () => {
    viewport(1280);
    const only = await mount(view(fakeClient(TEXTS, [], [FILE_LIST[0] as PullFile])));
    await ready(only.container);
    const guide = card(only.container, 'docs/guide.md');
    const ours = (root: Element) =>
      [...root.querySelectorAll('[data-diff-bar] [data-segment]')].map(each => each.textContent);
    expect(guide.classList.contains('border')).toBe(true);
    expect(ours(only.container)).toEqual(['Code', 'Rendered', 'Split', 'Unified']);
    await choose(only.container, 'drawn');
    expect(guide.classList.contains('border')).toBe(false);
    expect(must(guide.querySelector('header'), 'the row').classList.contains('border')).toBe(true);
    expect(ours(only.container)).toEqual(['Code', 'Rendered']);
    await only.unmount();
    const beside = await mount(view(fakeClient(TEXTS)));
    await ready(beside.container);
    expect(card(beside.container, 'src/a.ts').classList.contains('border')).toBe(true);
    expect(ours(beside.container), 'a file of code still needs them').toEqual(['Code', 'Rendered', 'Split', 'Unified']);
    await beside.unmount();
  });

  it('where there is no room for two the versions stack, Before first as beside each other, and the numbers of a file stand right under its name', async () => {
    viewport(390);
    const { container, unmount } = await mount(view(fakeClient(TEXTS)));
    await ready(container);
    await resizeTo(390);
    await choose(container, 'drawn');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-diff]') !== null, 'the rendered diff', interact);
    expect(guide.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('stacked');
    expect(sidesOf(guide)).toEqual(['old', 'new']);
    const name = must(guide.querySelector<HTMLElement>('header > button'), 'the name of the file');
    expect(name.querySelector('[data-diff-numbers]')?.textContent).toStartWith('Modified');
    await interact(() => viewport(1280));
    expect(guide.querySelector('[data-diff-numbers]'), 'in the line of the name where there is room').toBeNull();
    expect(guide.querySelector('header')?.textContent).toContain('Modified');
    await unmount();
  });

  it('an added file shows only its new text, a deleted one only its old, a renamed one reads the old text under its old name', async () => {
    viewport(1280);
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(TEXTS, asked)));
    await ready(container);
    await choose(container, 'drawn');
    await settleUntil(
      () => container.querySelectorAll('[data-rendered-diff]').length === 4,
      'the rendered files',
      interact,
    );
    expect(sidesOf(card(container, 'docs/new.md'))).toEqual(['new']);
    expect(sidesOf(card(container, 'docs/gone.md'))).toEqual(['old']);
    expect(sidesOf(card(container, 'docs/moved.md'))).toEqual(['old', 'new']);
    expect(card(container, 'docs/moved.md').textContent).toContain('Was there');
    expect(asked.map(a => `${a.side}:${a.path}`).sort()).toEqual([
      'base:docs/gone.md',
      'base:docs/guide.md',
      'base:docs/was.md',
      'head:docs/guide.md',
      'head:docs/moved.md',
      'head:docs/new.md',
    ]);
    await unmount();
  });

  it('the choice is one for every file and is kept; a line somebody goes to is shown as code until the next choice', async () => {
    viewport(1280);
    const first = await mount(view(fakeClient(TEXTS)));
    await ready(first.container);
    await choose(first.container, 'drawn');
    expect(first.container.querySelectorAll('[data-rendered-file]')).toHaveLength(4);
    expect(card(first.container, 'src/a.ts').querySelector('[data-diff-body]')).not.toBeNull();
    await first.unmount();
    const reach = { path: 'docs/guide.md', side: 'right', line: 2 } as const;
    const second = await mount(
      <PullFilesView client={fakeClient(TEXTS)} number={7} project={P} reach={reach} repo={REPO} />,
    );
    await ready(second.container);
    const guide = card(second.container, 'docs/guide.md');
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();
    expect(second.container.querySelectorAll('[data-rendered-file]')).toHaveLength(3);
    await choose(second.container, 'code');
    await choose(second.container, 'drawn');
    expect(guide.querySelector('[data-rendered-file]')).not.toBeNull();
    await second.unmount();
  });

  it('a file too large to render says so and its code is one press away; a failed read says what failed', async () => {
    viewport(1280);
    const texts = {
      ...TEXTS,
      'head:docs/guide.md': { kind: 'too_large', size: 2_000_000 } as PullContentAnswer,
    };
    const { container, unmount } = await mount(view(fakeClient(texts)));
    await ready(container);
    await choose(container, 'drawn');
    const guide = card(container, 'docs/guide.md');
    await settleUntil(() => guide.querySelector('[data-rendered-notice]') !== null, 'the notice', interact);
    expect(guide.querySelector('[data-rendered-notice]')?.textContent).toBe(
      'Too large to render. Choose Code to read its changes.',
    );
    expect(guide.querySelector('[data-rendered-side]')).toBeNull();
    await choose(container, 'code');
    expect(guide.querySelector('[data-diff-body]')).not.toBeNull();

    await unmount();

    const failing = await mount(view(fakeClient({})));
    await ready(failing.container);
    await choose(failing.container, 'drawn');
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
    await choose(container, 'drawn');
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

describe('pictures in the Files tab', () => {
  const picture = (width: number): PullContentAnswer => ({
    kind: 'picture',
    type: 'image/svg+xml',
    base64: btoa(`<svg width="${String(width)}" height="10"/>`),
  });
  const PICTURES: PullFile[] = [
    {
      path: 'img/boat.png',
      status: 'modified',
      additions: 0,
      deletions: 0,
      url: 'https://github.com/octo/widgets/blob/x/img/boat.png',
    },
    { path: 'img/new.svg', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+<svg/>' },
    { path: 'img/here.gif', status: 'renamed', previousPath: 'img/there.gif', additions: 0, deletions: 0 },
  ];
  const ANSWERS = {
    'base:img/boat.png': picture(10),
    'head:img/boat.png': picture(20),
    'head:img/new.svg': picture(30),
    'base:img/there.gif': { kind: 'too_large' } as PullContentAnswer,
    'head:img/here.gif': picture(40),
  };

  it('are words until Rendered is chosen, then each version is drawn, the old one read under its old name', async () => {
    viewport(1280);
    const asked: Asked[] = [];
    const { container, unmount } = await mount(view(fakeClient(ANSWERS, asked, PICTURES)));
    await ready(container);
    const boat = card(container, 'img/boat.png');
    expect(boat.querySelector('[data-diff-hollow="picture"]')?.textContent).toContain(
      'A picture has no lines to show.',
    );
    expect(card(container, 'img/new.svg').querySelector('[data-diff-body]'), 'an SVG has lines').not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(asked).toEqual([]);

    await interact(() => must(boat.querySelector<HTMLElement>('[data-diff-hollow] button'), 'Show Rendered').click());
    await settleUntil(() => container.querySelectorAll('img').length === 4, 'the pictures', interact);
    expect([...container.querySelectorAll('img')].map(each => `${each.alt} ${each.getAttribute('width')}`)).toEqual([
      'Before: img/boat.png 10',
      'After: img/boat.png 20',
      'After: img/new.svg 30',
      'After: img/here.gif 40',
    ]);
    const said = card(container, 'img/here.gif').querySelector('[data-picture-notice]');
    expect(said?.textContent).toContain('img/there.gif is too large to show here.');
    expect(asked.map(a => `${a.side}:${a.path}`).sort()).toEqual(Object.keys(ANSWERS).sort());
    await unmount();
  });

  it('one that shows its code because a link led to a line of it is drawn by its own button', async () => {
    viewport(1280);
    diffView.set({ drawn: true });
    const reach = { path: 'img/boat.png', side: 'right', line: undefined } as const;
    const { container, unmount } = await mount(
      <PullFilesView client={fakeClient(ANSWERS, [], PICTURES)} number={7} project={P} reach={reach} repo={REPO} />,
    );
    await ready(container);
    const boat = card(container, 'img/boat.png');
    await interact(() => must(boat.querySelector<HTMLElement>('[data-diff-hollow] button'), 'Show Rendered').click());
    await settleUntil(() => boat.querySelectorAll('img').length === 2, 'the pictures', interact);
    await unmount();
  });

  it('are read three at a time, and a failed one is asked again', async () => {
    let under = 0;
    let most = 0;
    const asked: string[] = [];
    const read = readOnce(async (side, path) => {
      asked.push(`${side}:${path}`);
      under += 1;
      most = Math.max(most, under);
      await Bun.sleep(1);
      under -= 1;
      if (asked.length === 1) throw new Error('no');
      return { kind: 'absent' };
    });
    await expect(read('head', 'a.png')).rejects.toThrow('no');
    const names = Array.from({ length: 20 }, (_, at) => `${String(at)}.png`);
    await Promise.all([read('head', 'a.png'), read('head', 'a.png'), ...names.map(name => read('base', name))]);
    expect(most).toBe(3);
    expect(asked.filter(each => each === 'head:a.png')).toHaveLength(2);
    expect(asked).toHaveLength(22);
    await read('base', '19.png');
    expect(asked, 'one of the last few is held').toHaveLength(22);
    await read('base', '0.png');
    expect(asked, 'one of long ago is not').toHaveLength(23);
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
  it('takes only the two texts, a layout and a width: split from 560 px, stacked below, Before first in both, one side alone when the other is absent', async () => {
    const wide = await mount(<RenderedDiff newText="after" oldText="before" width={560} />);
    expect(wide.container.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('split');
    expect(sidesOf(wide.container)).toEqual(['old', 'new']);
    await wide.unmount();
    const narrow = await mount(<RenderedDiff newText="after" oldText="before" width={559} />);
    expect(narrow.container.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('stacked');
    expect(sidesOf(narrow.container)).toEqual(['old', 'new']);
    await narrow.unmount();
    const chosen = await mount(<RenderedDiff mode="unified" newText="after" oldText="before" width={560} />);
    expect(chosen.container.querySelector('[data-rendered-diff]')?.getAttribute('data-rendered-diff')).toBe('stacked');
    await chosen.unmount();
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

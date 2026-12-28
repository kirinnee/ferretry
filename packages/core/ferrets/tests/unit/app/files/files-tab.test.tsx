import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { diffView } from '@ferretry/app/ui';
import { WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import { readFilesTabState, resetFilesTabStates } from '../../../../app/features/files/files-tab-model.ts';
import { FilesTab } from '../../../../app/features/files/files-tab.tsx';
import type { FsChanges, FsFile, FsListing } from '../../../../app/features/files/wire.ts';
import type { FerretsClient } from '../../../../app/lib/client.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { scopeOf } from './support/fs-client.ts';

interface DaemonFixture {
  changes?: FsChanges | Error;
  /** `root` and `path` are the daemon's to state, so the route fills them in from the request. */
  listings?: Record<string, Omit<FsListing, 'root' | 'path'>>;
  /** `size` defaults to the length of the served content, as a real daemon would state it. */
  files?: Record<string, (Omit<FsFile, 'size'> & { size?: number }) | Error>;
  diffs?: Record<string, string | Error>;
}

let fixture: DaemonFixture = {};
/** Every read the pane made, as the URL the same read had before the half had a client: path, then `?path=`. */
let asked: string[] = [];
/** A test that needs the daemon to answer something the fixture cannot: it sees the URL and may throw. */
let override: ((url: string) => unknown) | null = null;

const urlOf = (
  route: string,
  init?: { readonly params?: Readonly<Record<string, string>>; readonly query?: Readonly<Record<string, string>> },
): string => {
  const path = route.replace(/^GET /u, '').replace(':ferretId', init?.params?.ferretId ?? '');
  const query = new URLSearchParams(init?.query).toString();
  return query === '' ? path : `${path}?${query}`;
};

/** Answers every daemon read the pane can make, from `fixture`. */
const answer = (url: string): unknown => {
  const parsed = new URL(url, 'https://files.example.test');
  const path = parsed.searchParams.get('path') ?? '';
  if (parsed.pathname.endsWith('/fs/changes')) {
    if (fixture.changes instanceof Error) throw fixture.changes;
    return fixture.changes ?? { repo: false, changes: [] };
  }
  if (parsed.pathname.endsWith('/fs/file')) {
    const found = fixture.files?.[path];
    if (found instanceof Error) throw found;
    const served = found ?? { path, content: `contents of ${path}` };
    return { size: (served.content ?? '').length, ...served };
  }
  if (parsed.pathname.endsWith('/fs/diff')) {
    const found = fixture.diffs?.[path];
    if (found instanceof Error) throw found;
    return found === undefined || found === '' ? undefined : found;
  }
  return { root: '/work', path, ...(fixture.listings?.[path] ?? { entries: [] }) };
};

/** One client per daemon: the same ferret id on two daemons is two scopes. */
const clientFor = (daemon: string): FerretsClient => ({
  call: (async (
    route: string,
    init?: { readonly params?: Readonly<Record<string, string>>; readonly query?: Readonly<Record<string, string>> },
  ) => {
    const url = urlOf(route, init);
    asked.push(daemon === 'first' ? url : `${daemon}:${url}`);
    if (override) return override(url);
    return answer(url);
  }) as FerretsClient['call'],
});
const scope = scopeOf(clientFor('first'), 'work');
const secondScope = scopeOf(clientFor('second'), 'work');

/**
 * The pane reads `useLayoutMode`, which reads `window.innerWidth`. happy-dom is
 * registered once for the whole process, so a sibling suite that set a phone
 * width would otherwise decide whether this pane's tree starts open — an
 * order-dependent test that passes locally and fails on another machine.
 * Every case states the width it means.
 */
const setViewport = (width: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
};

/** Wide enough for the tree to sit beside the listing (`rail`/`full`). */
const DESKTOP_WIDTH = 1_280;
/** Below `DRAWER_MAX`, where the tree starts collapsed. */
const PHONE_WIDTH = 390;
/** Handed back afterwards: the DOM is shared with every other suite. The window's own `innerWidth` is happy-dom's
 * viewport getter, so the descriptor is put back, not a number: a plain value left behind would hide every later file's
 * viewport change (a later "phone" would run at this width). */
const ORIGINAL_WIDTH =
  typeof window === 'undefined' ? undefined : Object.getOwnPropertyDescriptor(window, 'innerWidth');

beforeEach(() => {
  fixture = {};
  asked = [];
  override = null;
  setViewport(DESKTOP_WIDTH);
  resetFilesTabStates();
  resetFsProbes();
});

afterEach(() => {
  if (ORIGINAL_WIDTH !== undefined) Object.defineProperty(window, 'innerWidth', ORIGINAL_WIDTH);
});

/** Lets every queued daemon read and its follow-up render settle. */
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
};

const open = async (element: Parameters<typeof mount>[0]): Promise<Mounted> => {
  const view = await mount(element);
  await settle();
  return view;
};

const byLabel = (container: HTMLElement, label: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[aria-label="${label}"]`), `an element labelled ${label}`);

const click = (container: HTMLElement, label: string): Promise<void> =>
  interact(() => byLabel(container, label).click());

/**
 * Both reload notices are ALWAYS mounted and start empty — an already-populated
 * live region is the one screen readers miss — so "no notice" is empty text
 * rather than an absent node.
 */
const notices = (container: HTMLElement, tone: 'status' | 'alert'): HTMLElement =>
  must(container.querySelector<HTMLElement>(`.kt-fs > .kt-fs-stale[role="${tone}"]`), `the ${tone} reload notice`);

const noticeText = (container: HTMLElement): string =>
  [...container.querySelectorAll('.kt-fs-stale')].map(node => node.textContent ?? '').join('');

describe('the Files tab', () => {
  it('browses the paired daemon, walks into a folder and back out through the crumbs', async () => {
    fixture.listings = {
      '': { entries: [{ name: 'src', type: 'dir' }] },
      src: { entries: [{ name: 'a.ts', type: 'file', size: 12 }] },
    };
    const view = await open(<FilesTab scope={scope} cwd="/work/ferretry" />);
    try {
      expect(view.container.textContent).toContain('src/');
      expect(byLabel(view.container, 'Go to the ferret’s root (/work/ferretry)')).toBeDefined();

      await click(view.container, 'Open folder src');
      await settle();
      expect(view.container.textContent).toContain('a.ts');
      expect(byLabel(view.container, 'Go to src').getAttribute('aria-current')).toBe('page');

      await click(view.container, 'Go to the ferret’s root (/work/ferretry)');
      await settle();
      expect(view.container.textContent).toContain('src/');
      // Every read went through the half's own client, addressed by the ferret id.
      expect(asked.every(url => url.startsWith('/v1/ferrets/work/fs'))).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('opens a file, remembers it, and hands the tab back on a later mount', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file', size: 12 }] } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts, 12 B');
      await settle();
      expect(view.container.textContent).toContain('contents of a.ts');
      expect(readFilesTabState(scope)).toMatchObject({ activePath: 'a.ts' });
      await view.unmount();

      const reopened = await open(<FilesTab scope={scope} />);
      expect(reopened.container.textContent).toContain('contents of a.ts');
      await reopened.unmount();
    } finally {
      await Promise.resolve();
    }
  });

  it('moves focus to the opened file on a pointer that hovers, and leaves it alone on touch', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file', size: 12 }] } };
    const paneOf = (container: HTMLElement): HTMLElement =>
      must(container.querySelector<HTMLElement>('.kt-fs-scroll'), 'the file pane');
    // The input policy is one tab-wide store other suites also steer: state it outright rather than inherit it, and bring the window's
    // own `matchMedia` (another file may have left none) instead of reading one from whatever is there.
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (media: string) => ({
        media,
        matches: media === '(pointer: fine)' || media === '(hover: hover)',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    const pointer = (type: string): Promise<void> =>
      interact(() => {
        window.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: type }));
      });
    try {
      await pointer('touch');
      const touch = await open(<FilesTab scope={scope} />);
      try {
        await click(touch.container, 'Open file a.ts, 12 B');
        await settle();
        expect(touch.container.textContent).toContain('contents of a.ts');
        expect(document.activeElement).not.toBe(paneOf(touch.container));
      } finally {
        await touch.unmount();
      }

      resetFilesTabStates();
      await pointer('mouse');
      const mouse = await open(<FilesTab scope={scope} />);
      try {
        await click(mouse.container, 'Open file a.ts, 12 B');
        await settle();
        expect(mouse.container.textContent).toContain('contents of a.ts');
        expect(document.activeElement).toBe(paneOf(mouse.container));
      } finally {
        await mouse.unmount();
      }
    } finally {
      if (original === undefined) Reflect.deleteProperty(window, 'matchMedia');
      else Object.defineProperty(window, 'matchMedia', original);
      await pointer('touch');
    }
  });

  it('never shows one daemon’s open files under another daemon’s connection', async () => {
    fixture.listings = { '': { entries: [{ name: 'secrets.md', type: 'file' }] } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file secrets.md');
      await settle();
      expect(view.container.textContent).toContain('contents of secrets.md');

      // Same session id, different daemon: the pane must not carry the tab over.
      await view.render(<FilesTab scope={secondScope} />);
      await settle();
      expect(view.container.textContent).not.toContain('contents of secrets.md');
      expect(view.container.querySelector('.kt-fs-tabs')).toBeNull();
      expect(readFilesTabState(secondScope).activePath).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('switches a file between rendered, raw and diff, and closes it again', async () => {
    fixture.changes = { repo: true, changes: [{ path: 'a.ts', status: ' M', additions: 1, deletions: 1 }] };
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'const a = 1;' } };
    fixture.diffs = {
      'a.ts': ['diff --git a/a.ts b/a.ts', '@@ -1 +1 @@', '-const a = 0;', '+const a = 1;'].join('\n'),
    };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts, Modified (unstaged) · +1 · −1');
      await settle();

      await click(view.container, 'Show raw bytes for a.ts');
      await settle();
      expect(byLabel(view.container, 'Show a.ts normally').getAttribute('aria-pressed')).toBe('true');

      await click(view.container, 'Show a.ts normally');
      await settle();
      await click(view.container, 'Show git diff for a.ts');
      await settle();
      expect(view.container.querySelectorAll('[data-diff-line]').length).toBeGreaterThan(0);

      await click(view.container, 'Close a.ts');
      await settle();
      expect(view.container.querySelector('.kt-fs-tabs')).toBeNull();
      expect(view.container.textContent).toContain('a.ts');
    } finally {
      await view.unmount();
    }
  });

  it('lands a programmatic reference on its exact lines and lets the reader clear them', async () => {
    fixture.files = { 'src/a.ts': { path: 'src/a.ts', content: 'one\ntwo\nthree' } };
    const handled: number[] = [];
    const view = await open(
      <FilesTab
        scope={scope}
        requestedReference={{ sequence: 1, reference: { path: 'src/a.ts', line: 2 } }}
        onRequestedReferenceHandled={sequence => handled.push(sequence)}
      />,
    );
    try {
      expect(handled).toEqual([1]);
      expect(view.container.textContent).toContain('Line 2 highlighted.');
      expect(must(view.container.querySelector('.kt-fs-title-path'), 'the title').textContent).toBe('@src/a.ts:2');

      await click(view.container, 'Clear line selection for src/a.ts');
      await settle();
      expect(view.container.querySelector('.kt-fs-location')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('reopens a file it already holds as the rendered view, in its one tab', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'const a = 1;' } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts');
      await settle();
      await click(view.container, 'Show raw bytes for a.ts');
      await settle();
      await click(view.container, 'Back to the file list');
      await settle();

      await click(view.container, 'Open file a.ts');
      await settle();
      expect(byLabel(view.container, 'Show raw bytes for a.ts').getAttribute('aria-pressed')).toBe('false');
      expect(view.container.querySelectorAll('[aria-label="Close a.ts"]')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('moves the highlight of a file it already holds when the same file is referenced again', async () => {
    fixture.files = { 'src/a.ts': { path: 'src/a.ts', content: 'one\ntwo\nthree' } };
    const view = await open(
      <FilesTab
        scope={scope}
        requestedReference={{ sequence: 1, reference: { path: 'src/a.ts', line: 2 } }}
        onRequestedReferenceHandled={() => undefined}
      />,
    );
    try {
      const title = () => must(view.container.querySelector('.kt-fs-title-path'), 'the title').textContent;
      expect(title()).toBe('@src/a.ts:2');
      await view.render(
        <FilesTab
          scope={scope}
          requestedReference={{ sequence: 2, reference: { path: 'src/a.ts', line: 3 } }}
          onRequestedReferenceHandled={() => undefined}
        />,
      );
      await settle();
      expect(title()).toBe('@src/a.ts:3');
      expect(view.container.querySelectorAll('[aria-label="Close src/a.ts"]')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('ignores a reference whose path this viewer cannot address', async () => {
    fixture.listings = { '': { entries: [] } };
    const view = await open(
      <FilesTab scope={scope} requestedReference={{ sequence: 4, reference: { path: '../escape.ts', line: 1 } }} />,
    );
    try {
      expect(view.container.querySelector('.kt-fs-tabs')).toBeNull();
      expect(view.container.textContent).toContain('This folder is empty.');
    } finally {
      await view.unmount();
    }
  });

  it('goes back to the list, toggles the folder tree, and reloads whichever pane is showing', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      const listReads = () => asked.filter(url => url.endsWith('/fs')).length;
      const before = listReads();
      await click(view.container, 'Reload files');
      await settle();
      expect(listReads()).toBeGreaterThan(before);

      await click(view.container, 'Hide the folder tree');
      await settle();
      expect(view.container.querySelector('[aria-label="Folder tree"]')).toBeNull();
      await click(view.container, 'Show the folder tree');
      await settle();
      expect(view.container.querySelector('[aria-label="Folder tree"]')).not.toBeNull();

      await click(view.container, 'Open file a.ts');
      await settle();
      const fileReads = () => asked.filter(url => url.includes('/fs/file')).length;
      const beforeFile = fileReads();
      await click(view.container, 'Reload a.ts');
      await settle();
      expect(fileReads()).toBeGreaterThan(beforeFile);

      await click(view.container, 'Back to the file list');
      await settle();
      expect(view.container.textContent).toContain('a.ts');
      expect(view.container.querySelector('.kt-fs-crumbs')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('re-reads the directory on the way Back, so a file the agent added is not hidden', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      const listReads = () => asked.filter(url => url.endsWith('/fs')).length;
      const fileReads = () => asked.filter(url => url.includes('/fs/file')).length;
      await click(view.container, 'Open file a.ts');
      await settle();
      const listsBefore = listReads();
      const filesBefore = fileReads();

      // The agent works while the reader is inside a file: the tree it comes
      // back to is not the one it left.
      fixture.listings = {
        '': {
          entries: [
            { name: 'a.ts', type: 'file' },
            { name: 'written-while-reading.ts', type: 'file' },
          ],
        },
      };

      await click(view.container, 'Back to the file list');
      await settle();
      expect(listReads()).toBe(listsBefore + 1);
      expect(view.container.textContent).toContain('written-while-reading.ts');
      // Back is not a reload of everything: the file's own bytes are untouched.
      expect(fileReads()).toBe(filesBefore);
    } finally {
      await view.unmount();
    }
  });

  it('starts with the tree collapsed on a phone, and opens it only when asked', async () => {
    setViewport(PHONE_WIDTH);
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      // A phone cannot fit a tree beside a listing, so it starts closed.
      expect(view.container.querySelector('[aria-label="Folder tree"]')).toBeNull();
      await click(view.container, 'Show the folder tree');
      await settle();
      expect(view.container.querySelector('[aria-label="Folder tree"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('keeps the standalone viewer’s bytes on screen when its Reload fails, and says which copy it is', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'the copy that survived' } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts');
      await settle();
      expect(view.container.textContent).toContain('the copy that survived');

      fixture.files = { 'a.ts': new Error('the session host went away') };
      await click(view.container, 'Reload a.ts');
      await settle();

      // Same decision as the instance viewer, because it is the same decision.
      expect(view.container.textContent).toContain('the copy that survived');
      const notice = notices(view.container, 'alert');
      expect(notice.textContent).toContain('the session host went away');
      expect(notices(view.container, 'status').textContent).toBe('');

      fixture.files = { 'a.ts': { path: 'a.ts', content: 'the retry that worked' } };
      await interact(() => must(notice.querySelector<HTMLElement>('.kt-fs-retry'), 'the try-again control').click());
      await settle();
      expect(view.container.textContent).toContain('the retry that worked');
      expect(noticeText(view.container)).toBe('');
    } finally {
      await view.unmount();
    }
  });

  it('keeps the rendered diff and its choice when a diff reload fails in the standalone viewer', async () => {
    fixture.changes = { repo: true, changes: [] };
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    fixture.diffs = { 'a.ts': '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+the diff on screen' };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts');
      await settle();
      await click(view.container, 'Show git diff for a.ts');
      await settle();
      const pane = must(view.container.querySelector<HTMLElement>('.kt-fs-scroll'), 'the scroller');
      const body = must(pane.firstElementChild, 'the rendered diff');
      expect(view.container.textContent).toContain('the diff on screen');

      fixture.diffs = { 'a.ts': new Error('git went away mid-read') };
      await click(view.container, 'Reload a.ts');
      await settle();

      // Node identity is the reading-position evidence — happy-dom lays nothing
      // out, so an unchanged `scrollTop` would prove only that nobody wrote it.
      expect(view.container.textContent).toContain('the diff on screen');
      expect(pane.firstElementChild).toBe(body);
      expect(byLabel(view.container, 'Show a.ts normally').getAttribute('aria-pressed')).toBe('true');
      const notice = notices(view.container, 'alert');
      expect(notice.textContent).toContain('Could not reload the diff');
      expect(notice.textContent).toContain('git went away mid-read');
      expect(view.container.textContent).not.toContain('Could not load the diff');
    } finally {
      await view.unmount();
    }
  });

  it('reloads the diff rather than the file while the diff is showing', async () => {
    fixture.changes = { repo: true, changes: [] };
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    fixture.diffs = { 'a.ts': '@@ -1 +1 @@\n-old\n+new' };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts');
      await settle();
      await click(view.container, 'Show git diff for a.ts');
      await settle();
      const diffReads = () => asked.filter(url => url.includes('/fs/diff')).length;
      const before = diffReads();
      await click(view.container, 'Reload a.ts');
      await settle();
      expect(diffReads()).toBeGreaterThan(before);
    } finally {
      await view.unmount();
    }
  });

  it('draws a changed picture and Markdown file, before and after, by the one choice every diff shares', async () => {
    const svg = (width: number): string => btoa(`<svg width="${String(width)}" height="9"/>`);
    const observer = globalThis.IntersectionObserver;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    diffView.forget();
    fixture.changes = { repo: true, changes: [] };
    fixture.listings = {
      '': { entries: ['logo.png', 'guide.md', 'new.md'].map(name => ({ name, type: 'file' as const })) },
    };
    fixture.diffs = {
      'logo.png': 'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ',
      'guide.md': '--- a/guide.md\n+++ b/guide.md\n@@ -1 +1 @@\n-# Old words\n+# New words',
      'new.md': '--- /dev/null\n+++ b/new.md\n@@ -0,0 +1 @@\n+# Only now',
    };
    override = url => {
      const asks = new URL(url, 'https://files.example.test').searchParams;
      if (!url.includes('/fs/file')) return answer(url);
      const path = asks.get('path') ?? '';
      const head = asks.get('rev') === 'head';
      if (path === 'new.md' && head) throw new DaemonCallError(404, 'not_found', 'not in HEAD: new.md');
      if (asks.get('format') === 'base64') return { path, size: 9, base64: svg(head ? 10 : 20) };
      return { path, size: 9, content: head ? '# Old words' : '# New words' };
    };
    const view = await open(<FilesTab scope={scope} />);
    const root = view.container;
    const choose = async (name: string): Promise<void> => {
      await interact(() => must(root.querySelector<HTMLElement>(`[data-segment="${name}"]`), name).click());
      await settle();
    };
    const openDiff = async (name: string): Promise<void> => {
      await click(root, `Open file ${name}`);
      await settle();
      await click(root, `Show git diff for ${name}`);
      await settle();
    };
    try {
      await openDiff('logo.png');
      expect(root.textContent).toContain('A picture has no lines to show. Choose Rendered to see it.');
      expect(asked.filter(url => url.includes('rev=head'))).toEqual([]);
      await choose('drawn');
      expect(
        [...root.querySelectorAll('[data-drawn-change] img')].map(
          each => `${each.getAttribute('alt')} ${each.getAttribute('width')}`,
        ),
      ).toEqual(['After: logo.png 20', 'Before: logo.png 10']);
      await click(root, 'Back to the file list');
      await settle();

      // The choice was kept: the next file is drawn at once.
      await openDiff('guide.md');
      const side = (name: string) => must(root.querySelector(`[data-drawn-side="${name}"]`), name);
      expect(side('old').textContent).toContain('Old words');
      expect(side('new').textContent).toContain('New words');
      await choose('code');
      expect(root.querySelector('[data-drawn-change]')).toBeNull();
      expect(root.querySelectorAll('[data-diff-line]')).toHaveLength(2);
      await choose('drawn');
      await click(root, 'Back to the file list');
      await settle();
      await openDiff('new.md');
      expect(side('old').textContent).toContain('This file is new.');
      expect(side('new').textContent).toContain('New words');
    } finally {
      await view.unmount();
      globalThis.IntersectionObserver = observer;
      diffView.forget();
    }
  });

  it('reports what git said about a diff it cannot show as text', async () => {
    fixture.changes = { repo: true, changes: [], truncated: true };
    fixture.listings = { '': { entries: [{ name: 'logo.bin', type: 'file' }] } };
    fixture.diffs = {
      'logo.bin': 'diff --git a/logo.bin b/logo.bin\nBinary files a/logo.bin and b/logo.bin differ',
      'empty.ts': 'diff --git a/empty.ts b/empty.ts\nindex 1111111..2222222 100644',
    };
    const view = await open(<FilesTab scope={scope} />);
    try {
      expect(view.container.textContent).toContain('Some change dots may be missing');
      await click(view.container, 'Open file logo.bin');
      await settle();
      await click(view.container, 'Show git diff for logo.bin');
      await settle();
      expect(view.container.textContent).toContain('git reports this pair as binary');

      await click(view.container, 'Back to the file list');
      await settle();
    } finally {
      await view.unmount();
    }
  });

  it('says a file has no textual changes rather than showing an empty diff', async () => {
    fixture.changes = { repo: true, changes: [] };
    fixture.listings = { '': { entries: [{ name: 'empty.ts', type: 'file' }] } };
    fixture.diffs = { 'empty.ts': 'diff --git a/empty.ts b/empty.ts\nindex 1111111..2222222 100644' };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file empty.ts');
      await settle();
      await click(view.container, 'Show git diff for empty.ts');
      await settle();
      expect(view.container.textContent).toContain('No textual changes in this file.');
    } finally {
      await view.unmount();
    }
  });

  it('surfaces a failed diff, a failed file and a failed listing with a retry each', async () => {
    fixture.changes = { repo: true, changes: [] };
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    fixture.files = { 'a.ts': new TypeError('file offline') };
    fixture.diffs = { 'a.ts': new TypeError('diff offline') };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file a.ts');
      await settle();
      expect(view.container.textContent).toContain('Could not load a.ts: could not reach the daemon');
      await click(view.container, 'Retry loading a.ts');
      await settle();
      expect(view.container.textContent).toContain('Could not load a.ts: could not reach the daemon');

      await click(view.container, 'Show git diff for a.ts');
      await settle();
      expect(view.container.textContent).toContain('Could not load the diff: could not reach the daemon');
      await click(view.container, 'Retry loading the diff');
      await settle();

      await click(view.container, 'Back to the file list');
      await settle();
      fixture.listings = {};
      await click(view.container, 'Close a.ts');
      await settle();
    } finally {
      await view.unmount();
    }
  });

  it('keeps browsing when the git status probe itself fails', async () => {
    fixture.changes = new TypeError('status offline');
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    const view = await open(<FilesTab scope={scope} />);
    try {
      expect(view.container.textContent).toContain('git change markers are unavailable');
      expect(view.container.textContent).toContain('a.ts');
      // With no repo, the diff action is not offered at all.
      await click(view.container, 'Open file a.ts');
      await settle();
      expect(view.container.querySelector('[aria-label="Show git diff for a.ts"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('says a daemon that cannot serve files ONCE, with nothing to retry', async () => {
    // Arrange: the shape a macOS daemon answers with. Before this, one condition produced three
    // messages — an amber "files still browse normally" over two red panels saying they did not.
    const reason = 'file browsing is not available on macOS yet — this daemon confines every read to the ferret folder';
    override = () => {
      throw new DaemonCallError(501, 'unsupported', reason);
    };
    // A remembered open file must not resurrect a second failing panel either.
    const view = await open(<FilesTab scope={scope} />);
    try {
      const text = view.container.textContent ?? '';
      expect(text).toContain('not available on the computer running this daemon');
      // The precise mechanism stays reachable for whoever needs it, folded away from everyone else.
      expect(must(view.container.querySelector('details'), 'the reason disclosure').textContent).toContain(reason);
      // One statement, no contradiction, and no control that cannot work.
      expect(text).not.toContain('still browse normally');
      expect(text).not.toContain('Could not load');
      expect(view.container.querySelectorAll('button').length).toBe(0);
      // And it stops asking. The first render's reads race the probe, but once the daemon has said
      // what it is, nothing re-asks it — a refused surface is not a flaky one.
      const settled = asked.length;
      await settle();
      expect(asked.length).toBe(settled);
    } finally {
      await view.unmount();
    }
  });

  it('states a listing failure instead of presenting an empty directory', async () => {
    const failing = new TypeError('listing offline');
    override = url => {
      if (url.includes('/fs/changes')) return { repo: false, changes: [] };
      throw failing;
    };
    const view = await open(<FilesTab scope={scope} />);
    try {
      expect(view.container.textContent).toContain('Could not load the ferret’s root: could not reach the daemon');
      await click(view.container, 'Retry loading the ferret’s root');
      await settle();
      expect(view.container.textContent).toContain('Could not load the ferret’s root: could not reach the daemon');
    } finally {
      await view.unmount();
    }
  });

  it('shows a truncated diff’s own count rather than pretending it is complete', async () => {
    const hunk = ['diff --git a/big.ts b/big.ts', '@@ -1,9000 +1,9000 @@'];
    for (let line = 0; line < 20_200; line += 1) hunk.push(`+line ${line}`);
    fixture.changes = { repo: true, changes: [] };
    fixture.listings = { '': { entries: [{ name: 'big.ts', type: 'file' }] } };
    fixture.diffs = { 'big.ts': hunk.join('\n') };
    const view = await open(<FilesTab scope={scope} />);
    try {
      await click(view.container, 'Open file big.ts');
      await settle();
      await click(view.container, 'Show git diff for big.ts');
      await settle();
      expect(view.container.textContent).toContain('diff lines.');
    } finally {
      await view.unmount();
    }
  });
});

/**
 * Handover #35 — one tab per file. A host that owns a tab strip takes the
 * opens, and this pane must then be nothing but the picker: no second strip of
 * its own, no viewer, no competing notion of which file is "active".
 */
describe('the Files tab as a picker for a host that owns the tabs', () => {
  it('hands a row-open to the host instead of opening the file itself', async () => {
    const opened: Array<[string, unknown]> = [];
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    const view = await open(
      <FilesTab scope={scope} onOpenFile={(path, selection) => opened.push([path, selection])} />,
    );
    try {
      await click(view.container, 'Open file a.ts');
      await settle();

      expect(opened).toEqual([['a.ts', undefined]]);
      // Still the listing, never a viewer: no back control, no file bytes.
      expect(view.container.querySelector('[aria-label="Back to the file list"]')).toBeNull();
      expect(view.container.textContent).not.toContain('contents of a.ts');
      expect(asked.some(url => url.includes('/fs/file'))).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('renders no open-file strip of its own — the host owns the one strip', async () => {
    const opened: string[] = [];
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    const view = await open(<FilesTab scope={scope} onOpenFile={path => opened.push(path)} />);
    try {
      await click(view.container, 'Open file a.ts');
      await settle();

      expect(opened).toEqual(['a.ts']);
      expect(view.container.querySelector('[aria-label="Open files"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('hands a code reference to the host with its line range intact', async () => {
    const opened: Array<[string, unknown]> = [];
    fixture.listings = { '': { entries: [] } };
    const view = await open(
      <FilesTab
        scope={scope}
        requestedReference={{ sequence: 1, reference: { path: 'src/api.ts', line: 4, endLine: 9 } }}
        onOpenFile={(path, selection) => opened.push([path, selection])}
      />,
    );
    try {
      expect(opened).toEqual([['src/api.ts', { line: 4, endLine: 9 }]]);
    } finally {
      await view.unmount();
    }
  });

  it('does not resurrect a viewer from state remembered before the host claimed the opens', async () => {
    fixture.listings = { '': { entries: [{ name: 'a.ts', type: 'file' }] } };
    // A standalone mount remembers `a.ts` as its own open, active file.
    const standalone = await open(<FilesTab scope={scope} />);
    await click(standalone.container, 'Open file a.ts');
    await settle();
    expect(readFilesTabState(scope).activePath).toBe('a.ts');
    await standalone.unmount();

    const view = await open(<FilesTab scope={scope} onOpenFile={() => undefined} />);
    try {
      expect(view.container.querySelector('[aria-label="Back to the file list"]')).toBeNull();
      expect(view.container.querySelector('[aria-label="Open files"]')).toBeNull();
      expect(view.container.textContent).toContain('a.ts');
    } finally {
      await view.unmount();
    }
  });
});

describe('each open file is an instance tab of the shell', () => {
  const reference = (sequence: number, path: string) => ({ sequence, reference: { path } });
  const mountInShell = async (store: WorkspaceInstances, sequence: number, path: string) =>
    open(
      <WorkspaceInstancesProvider store={store}>
        <FilesTab
          scope={scope}
          requestedReference={reference(sequence, path)}
          onRequestedReferenceHandled={() => undefined}
        />
      </WorkspaceInstancesProvider>,
    );

  it('registers one tab per file, tells two files of the same name apart, and closing one removes only it', async () => {
    fixture.listings = { '': { entries: [] } };
    const store = new WorkspaceInstances();
    const view = await mountInShell(store, 1, 'src/index.ts');
    try {
      await view.render(
        <WorkspaceInstancesProvider store={store}>
          <FilesTab
            scope={scope}
            requestedReference={reference(2, 'test/index.ts')}
            onRequestedReferenceHandled={() => undefined}
          />
        </WorkspaceInstancesProvider>,
      );
      await settle();
      expect(store.list().map(tab => [tab.key, tab.label])).toEqual([
        ['ferrets.files:src/index.ts', 'src/index.ts'],
        ['ferrets.files:test/index.ts', 'test/index.ts'],
      ]);
      await interact(async () => {
        await store.close('ferrets.files:src/index.ts');
      });
      await settle();
      expect(store.list().map(tab => tab.key)).toEqual(['ferrets.files:test/index.ts']);
      // The tab that is left is relabelled by its bare name: it is no longer ambiguous.
      expect(store.list()[0]?.label).toBe('index.ts');
    } finally {
      await view.unmount();
    }
  });
});

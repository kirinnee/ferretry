import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { parsePatch } from '../../../src/diff/diff-hunks.ts';
import { DiffLines, FIRST_LINES } from '../../../src/diff/diff-lines.tsx';
import type { LineExtras } from '../../../src/diff/diff-rows.tsx';
import { diffView, SPLIT_FROM, useSplitRoom } from '../../../src/diff/diff-view.ts';
import { DiffViewBar } from '../../../src/diff/diff-view-bar.tsx';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';

/** ONE WAY TO READ A DIFF: split or one column, wrapped or running on, chosen once for every diff and kept on this device. */

let view: Mounted | undefined;
beforeEach(() => diffView.forget());
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  diffView.forget();
});

const PATCH = [
  '@@ -1,4 +1,5 @@',
  ' first',
  '-old two',
  '+new two',
  `+${'long '.repeat(80)}`,
  ' third',
  ' ',
  '@@ -40,2 +41,2 @@',
  '-old forty',
  '+new forty',
].join('\n');
const { hunks } = parsePatch(PATCH);
const lines = (root: Element): readonly (readonly (string | null)[])[] =>
  [...root.querySelectorAll('[data-diff-line]')].map(each =>
    ['data-diff-line', 'data-diff-side', 'data-diff-number', 'data-diff-now'].map(name => each.getAttribute(name)),
  );
const kept = (): unknown => JSON.parse(window.localStorage.getItem(APP_STORAGE.diffView) ?? 'null');

describe('lines that run on', () => {
  test('say the same about themselves as wrapped ones, in one column and in two', async () => {
    for (const split of [false, true]) {
      view = await mount(<DiffLines hunks={hunks} lang={undefined} path="a.txt" split={split} wrap />);
      const wrapped = lines(view.container);
      const text = [...view.container.querySelectorAll('[data-diff-text]')].map(each => each.textContent);
      await view.unmount();
      view = await mount(<DiffLines hunks={hunks} lang={undefined} path="a.txt" split={split} wrap={false} />);
      const sorted = (all: readonly unknown[]): string[] => all.map(each => JSON.stringify(each)).sort();
      expect(sorted(lines(view.container))).toEqual(sorted(wrapped));
      expect([...view.container.querySelectorAll('[data-diff-text]')].map(each => each.textContent).sort()).toEqual(
        text.sort(),
      );
      await view.unmount();
      view = undefined;
    }
  });

  test('every part of the file moves with the one that is moved, and one that ends sooner pulls nobody back', async () => {
    view = await mount(<DiffLines hunks={hunks} lang={undefined} path="a.txt" split wrap={false} />);
    const panes = [...view.container.querySelectorAll<HTMLElement>('[data-diff-pane]')];
    expect(panes).toHaveLength(4);
    const [first, second, third] = panes;
    if (first === undefined || second === undefined || third === undefined) throw new Error('panes');
    // The third ends at 100, as a box with less in it does.
    let at = 0;
    Object.defineProperty(third, 'scrollLeft', {
      configurable: true,
      get: () => at,
      set: (to: number) => {
        at = Math.min(100, to);
      },
    });
    const moved = async (pane: HTMLElement): Promise<void> =>
      await interact(() => pane.dispatchEvent(new Event('scroll')));
    first.scrollLeft = 240;
    await moved(first);
    expect(panes.map(pane => pane.scrollLeft)).toEqual([240, 240, 100, 240]);
    // The browser says of each of them that it moved: nothing changes any more.
    for (const pane of [second, third]) await moved(pane);
    expect(panes.map(pane => pane.scrollLeft)).toEqual([240, 240, 100, 240]);
  });

  test('a thread stands under its line, outside what moves, and the numbers go on after it', async () => {
    const extras: LineExtras = at => (at.side === 'right' && at.line === 2 ? <p data-thread="">a word</p> : null);
    view = await mount(
      <DiffLines extras={extras} hunks={hunks} lang={undefined} path="a.txt" split={false} wrap={false} />,
    );
    const thread = must(view.container.querySelector('[data-thread]'), 'the thread');
    expect(thread.closest('[data-diff-pane]')).toBeNull();
    expect(view.container.querySelectorAll('[data-thread]')).toHaveLength(1);
    expect(lines(view.container)).toHaveLength(8);
    const before = [...view.container.querySelectorAll('[data-diff-line]')].filter(
      line => (thread.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_PRECEDING) !== 0,
    );
    expect(before.map(line => line.querySelector('[data-diff-text]')?.textContent)).toEqual([
      'first',
      'old two',
      'new two',
    ]);
  });
});

test('5,000 lines in one hunk: a window of them is drawn and coloured, more at each press', async () => {
  const many = parsePatch(
    ['@@ -0,0 +1,5000 @@', ...Array.from({ length: 5_000 }, (_, at) => `+const n${String(at)} = ${String(at)};`)].join(
      '\n',
    ),
  );
  for (const wrap of [true, false]) {
    view = await mount(<DiffLines hunks={many.hunks} lang="typescript" path="a.ts" split wrap={wrap} />);
    expect(view.container.querySelectorAll('[data-diff-line]')).toHaveLength(FIRST_LINES);
    expect(view.container.querySelectorAll('.hljs-keyword')).toHaveLength(FIRST_LINES);
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-diff-more] button'), 'Show more').click(),
    );
    expect(view.container.querySelectorAll('.hljs-keyword')).toHaveLength(FIRST_LINES * 2);
    await view.unmount();
    view = undefined;
  }
});

describe('the choice', () => {
  test('is kept on this device, and what another page wrote that is no choice is not read', async () => {
    expect(diffView.get()).toEqual({ split: true, wrap: true, drawn: false });
    view = await mount(<DiffViewBar room />);
    const unified = [...view.container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      each => each.textContent === 'Unified',
    );
    await interact(() => must(unified, 'Unified').click());
    await interact(() => must(view?.container.querySelector<HTMLElement>('input'), 'Wrap lines').click());
    expect(kept()).toEqual({ format: 1, value: { split: false, wrap: false, drawn: false } });
    window.localStorage.setItem(APP_STORAGE.diffView, JSON.stringify({ format: 1, value: { wrap: 'maybe' } }));
    await interact(() => window.dispatchEvent(new StorageEvent('storage', { key: APP_STORAGE.diffView })));
    expect(diffView.get()).toEqual({ split: true, wrap: true, drawn: false });
    expect(view.container.querySelector<HTMLInputElement>('input')?.checked).toBe(true);
  });

  test('two halves need the room of the BOX: the choice is asked only there, and a scroll bar never makes it jump', async () => {
    let width = SPLIT_FROM - 1;
    const told: (() => void)[] = [];
    const observer = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(read: () => void) {
        told.push(read);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    const Box = () => {
      const { box, room } = useSplitRoom(true);
      return (
        <div
          ref={node => {
            if (node !== null) node.getBoundingClientRect = () => ({ width }) as DOMRect;
            return box(node);
          }}
        >
          <DiffViewBar room={room} />
        </div>
      );
    };
    const asked = (): boolean => view?.container.querySelector('[role="radiogroup"]') !== null;
    const becomes = async (to: number): Promise<void> => {
      width = to;
      await interact(() => {
        for (const read of told) read();
      });
    };
    try {
      view = await mount(<Box />);
      expect(asked()).toBe(false);
      await becomes(SPLIT_FROM);
      expect(asked()).toBe(true);
      await becomes(SPLIT_FROM - 16);
      expect(asked()).toBe(true);
      await becomes(0);
      expect(asked()).toBe(true);
      await becomes(SPLIT_FROM - 60);
      expect(asked()).toBe(false);
    } finally {
      globalThis.ResizeObserver = observer;
    }
  });
});

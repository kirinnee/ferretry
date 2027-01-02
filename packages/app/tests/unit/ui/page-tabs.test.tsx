/** THE ROW OF PAGES (`page-tabs.tsx`): what fits stands by its name, the rest is behind More, the open one is always in the row, and one page is no row. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { useState } from 'react';
import { PageTabs, type PageTabSpec, pagePanelId, pageTabId } from '../../../src/ui/page-tabs.tsx';
import { interact, type Mounted, mount, registerDom } from '../../support/dom.ts';

registerDom();

const TABS: readonly PageTabSpec[] = ['Now', 'Plan', 'Costs', 'Route', 'Log'].map(title => ({
  key: title.toLowerCase(),
  title,
}));

let view: Mounted | null = null;
/** The row's own width, as the browser would lay it out; every name (and More) is 80 wide. 0: not laid out. */
let room = 0;
const kept = ['clientWidth', 'offsetWidth'].map(
  name => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
);
beforeEach(() => {
  room = 0;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => room });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => (room === 0 ? 0 : 80) });
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  for (const [name, own] of kept)
    if (own === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
    else Object.defineProperty(HTMLElement.prototype, name, own);
});

const draw = async (tabs = TABS, first = 'now', sideways = false) => {
  const picked: string[] = [];
  const Host = () => {
    const [current, setCurrent] = useState(first);
    return (
      <PageTabs
        base="t"
        current={current}
        label="Pages"
        marker="data-item-tab"
        onPick={key => {
          picked.push(key);
          setCurrent(key);
        }}
        sideways={sideways}
        tabs={tabs}
      />
    );
  };
  view = await mount(<Host />);
  return { root: view.container as HTMLElement, picked };
};
const names = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[role="tab"]')].map(each => each.textContent);
const press = (root: ParentNode, key: string) =>
  interact(() =>
    root
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
  );

describe('a row of pages', () => {
  test('draws every page while there is room, one of them in the Tab order, each paired with the one panel', async () => {
    room = 800;
    const { root } = await draw();
    expect(names(root)).toEqual(['Now', 'Plan', 'Costs', 'Route', 'Log']);
    expect(root.querySelector('[data-page-tabs-more]')).toBeNull();
    expect(root.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1);
    const now = root.querySelector('[data-item-tab="now"]');
    expect([now?.id, now?.getAttribute('aria-controls')]).toEqual([pageTabId('t', 'now'), pagePanelId('t')]);
  });

  test('draws a page’s mark before its name, in the row and in the ruler it is measured by', async () => {
    const { root } = await draw([TABS[0]!, { key: 'garden', title: 'The garden', mark: <i data-mark="" /> }]);
    const tab = root.querySelector('[data-item-tab="garden"]');
    expect(tab?.firstElementChild?.hasAttribute('data-mark')).toBe(true);
    expect(tab?.textContent).toBe('The garden');
    expect(root.querySelector('[data-item-tab="now"] [data-mark]')).toBeNull();
    expect(root.querySelectorAll('.kt-page-tabs__ruler [data-mark]')).toHaveLength(1);
  });

  test('keeps what fits and puts the rest behind More; a page chosen there comes into the row', async () => {
    room = 330;
    const { root, picked } = await draw();
    expect(names(root)).toEqual(['Now', 'Plan', 'Costs']);
    await interact(() => root.querySelector<HTMLElement>('[data-page-tabs-more]')?.click());
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(rows.map(each => each.textContent)).toEqual(['Route', 'Log']);
    await interact(() => rows[1]?.click());
    expect(picked).toEqual(['log']);
    expect(names(root)).toEqual(['Now', 'Plan', 'Log']);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  test('one page too many by the spaces alone stands closer, with no menu for one', async () => {
    const css = document.head.appendChild(document.createElement('style'));
    css.textContent = '.kt-page-tabs__ruler { column-gap: 10px }';
    room = 410;
    const { root } = await draw();
    expect(names(root)).toHaveLength(5);
    expect(root.querySelector('[data-page-tabs-more]')).toBeNull();
    expect(root.querySelector('.kt-page-tabs')?.hasAttribute('data-close')).toBe(true);
    css.remove();
  });

  test('draws them all where nothing is laid out yet, and nothing at all for one page', async () => {
    expect(names((await draw()).root)).toHaveLength(5);
    await view?.unmount();
    expect((await draw(TABS.slice(0, 1))).root.querySelector('.kt-page-tabs')).toBeNull();
  });

  test('moves along the row with the arrows, Home and End, and leaves every other key alone', async () => {
    const { root, picked } = await draw();
    for (const key of ['ArrowRight', 'End', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowDown']) await press(root, key);
    expect(picked).toEqual(['plan', 'log', 'now', 'log', 'now']);
    expect(document.activeElement?.id).toBe('t-tab-now');
  });

  test('a sideways row keeps every page in the row, whatever the room, and never offers More', async () => {
    room = 330;
    const { root } = await draw(TABS, 'now', true);
    expect(names(root)).toEqual(['Now', 'Plan', 'Costs', 'Route', 'Log']);
    expect(root.querySelector('[data-page-tabs-more]')).toBeNull();
    expect(root.querySelector('.kt-page-tabs')?.hasAttribute('data-sideways')).toBe(true);
    expect(root.querySelector('.kt-page-tabs')?.hasAttribute('data-close')).toBe(false);
  });
});

describe('a sideways row that has more tabs than room', () => {
  /** Lays the row's strip out as a browser would: how wide it is, how wide what it holds is, and where it is scrolled. */
  const lay = (strip: HTMLElement, width: number, whole: number): { left: number } => {
    const state = { left: 0 };
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => whole });
    Object.defineProperty(strip, 'scrollLeft', {
      configurable: true,
      get: () => state.left,
      set: (value: number) => (state.left = value),
    });
    Object.defineProperty(strip, 'clientWidth', { configurable: true, get: () => width });
    return state;
  };
  const arrows = (root: ParentNode): (string | undefined)[] =>
    [...root.querySelectorAll<HTMLElement>('[data-page-tabs-arrow]')].map(each => each.dataset.pageTabsArrow);
  const scrolled = (strip: HTMLElement) => interact(() => strip.dispatchEvent(new Event('scroll')));

  test('an arrow stands at an end only while more tabs wait beyond that end', async () => {
    room = 330;
    const { root } = await draw(TABS, 'now', true);
    const strip = root.querySelector<HTMLElement>('.kt-page-tabs__list') as HTMLElement;
    const state = lay(strip, 200, 500);
    await scrolled(strip);
    expect(arrows(root)).toEqual(['end']);
    state.left = 100;
    await scrolled(strip);
    expect(arrows(root)).toEqual(['start', 'end']);
    state.left = 300;
    await scrolled(strip);
    expect(arrows(root)).toEqual(['start']);
    // Nothing beyond either end: no arrow at all.
    lay(strip, 500, 500);
    await scrolled(strip);
    expect(arrows(root)).toEqual([]);
  });

  test('the wheel moves the row sideways, and a row with nothing beyond is left to the page', async () => {
    room = 330;
    const { root } = await draw(TABS, 'now', true);
    const strip = root.querySelector<HTMLElement>('.kt-page-tabs__list') as HTMLElement;
    const state = lay(strip, 200, 500);
    const wheel = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true });
    await interact(() => strip.dispatchEvent(wheel));
    expect(state.left).toBe(60);
    expect(wheel.defaultPrevented).toBe(true);
    lay(strip, 500, 500);
    const idle = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true });
    await interact(() => strip.dispatchEvent(idle));
    expect(idle.defaultPrevented).toBe(false);
  });

  test('a wheel at the end the row is pushed toward is left to the page; the other way it still moves the row', async () => {
    room = 330;
    const { root } = await draw(TABS, 'now', true);
    const strip = root.querySelector<HTMLElement>('.kt-page-tabs__list') as HTMLElement;
    const state = lay(strip, 200, 500);
    state.left = 300;
    const down = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true });
    await interact(() => strip.dispatchEvent(down));
    expect(down.defaultPrevented, "at the end a further wheel down is the page's").toBe(false);
    expect(state.left).toBe(300);
    const up = new WheelEvent('wheel', { deltaY: -60, bubbles: true, cancelable: true });
    await interact(() => strip.dispatchEvent(up));
    expect(up.defaultPrevented).toBe(true);
    expect(state.left).toBe(240);
  });

  test('a drag let go of outside the row ends at the next move with no button down', async () => {
    room = 330;
    const { root } = await draw(TABS, 'now', true);
    const strip = root.querySelector<HTMLElement>('.kt-page-tabs__list') as HTMLElement;
    const state = lay(strip, 200, 500);
    const move = (x: number, buttons: number): Promise<void> =>
      interact(() => {
        strip.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, buttons }));
      });
    await interact(() => {
      strip.dispatchEvent(
        Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, button: 0, buttons: 1 }), {
          pointerType: 'mouse',
        }),
      );
    });
    await move(60, 1);
    expect(state.left, 'the row follows the drag').toBe(40);
    await move(20, 0);
    expect(state.left, 'a move with no button down moves nothing').toBe(40);
  });

  test('the tab on show is brought into sight by moving the row alone, never by scrollIntoView', async () => {
    room = 330;
    let called = 0;
    const putBack = rememberOwn(HTMLElement.prototype, 'scrollIntoView');
    HTMLElement.prototype.scrollIntoView = () => {
      called += 1;
    };
    try {
      const { root } = await draw(TABS, 'now', true);
      await interact(() => (root.querySelector('[data-item-tab="log"]') as HTMLElement).click());
      expect(called, 'no box around the row is moved').toBe(0);
    } finally {
      putBack();
    }
  });

  describe('another width', () => {
    /** What watches the strip's size, called by hand. */
    const seen = new Map<Element, () => void>();
    let putBack = (): void => undefined;
    beforeEach(() => {
      seen.clear();
      putBack = rememberOwn(globalThis, 'ResizeObserver');
      globalThis.ResizeObserver = class {
        constructor(private readonly tell: () => void) {}
        observe(element: Element): void {
          seen.set(element, () => this.tell());
        }
        unobserve(): void {}
        disconnect(): void {}
      } as unknown as typeof ResizeObserver;
    });
    afterEach(() => putBack());
    /** Five tabs of 100 in a strip that is as wide as `state.width`, with "Log", the last one, on show. */
    const lastOnShow = async () => {
      room = 330;
      const { root } = await draw(TABS, 'now', true);
      const strip = root.querySelector<HTMLElement>('.kt-page-tabs__list') as HTMLElement;
      const state = { left: 0, width: 200 };
      const own = (element: HTMLElement, name: string, get: () => unknown, set?: (value: number) => void): void =>
        void Object.defineProperty(element, name, { configurable: true, get, ...(set === undefined ? {} : { set }) });
      own(strip, 'scrollWidth', () => 500);
      own(strip, 'clientWidth', () => state.width);
      own(
        strip,
        'scrollLeft',
        () => state.left,
        value => (state.left = Math.max(0, Math.min(value, 500 - state.width))),
      );
      strip.getBoundingClientRect = () => new DOMRect(0, 0, state.width, 44);
      [...strip.children].forEach((tab, at) => {
        tab.getBoundingClientRect = () => new DOMRect(at * 100 - state.left, 0, 100, 44);
      });
      const sized = (width: number): Promise<void> =>
        interact(() => {
          state.width = width;
          seen.get(strip)?.();
        });
      await sized(200);
      await interact(() => (root.querySelector('[data-item-tab="log"]') as HTMLElement).click());
      await sized(200);
      expect(state.left).toBe(300);
      return { root, strip, state, sized };
    };

    test('a tab that stood whole in sight does so in a smaller row too, and when its row was hidden for a while', async () => {
      const { root, strip, state, sized } = await lastOnShow();
      // The window took 36 of it; the browser tells of a slide first, which no person made.
      state.width = 164;
      await scrolled(strip);
      await sized(164);
      expect(state.left).toBe(336);
      // Hidden: nothing is beyond either end of no room, and the arrows stay as they were.
      const before = arrows(root);
      expect(before).toEqual(['start']);
      await sized(0);
      await scrolled(strip);
      expect(arrows(root)).toEqual(before);
      // A browser may bring it back at its beginning, and tell of that slide before it tells of the size.
      state.left = 0;
      state.width = 164;
      await scrolled(strip);
      await sized(164);
      expect(state.left).toBe(336);
    });

    test('a tab in the middle of the row is brought whole between the two arrows, which lie over the strip', async () => {
      const { root, strip, state, sized } = await lastOnShow();
      await sized(300);
      await interact(() => (root.querySelector('[data-item-tab="costs"]') as HTMLElement).click());
      await scrolled(strip);
      // 200 to 300 of the row, in a strip of 300 whose ends the arrows and their soft edges cover by 64 each.
      expect(state.left).toBe(136);
      expect(arrows(root)).toEqual(['start', 'end']);
    });

    test('a row that a person slid away from the tab on show stays where they put it', async () => {
      const { strip, state, sized } = await lastOnShow();
      state.left = 50;
      await scrolled(strip);
      await sized(164);
      expect(state.left).toBe(50);
    });
  });

  test('an arrow takes no room in the row, so one that comes or goes moves no tab under a finger', async () => {
    const css = await Bun.file(new URL('../../../src/ui/page-tabs.css', import.meta.url)).text();
    expect(css).toMatch(/\.kt-page-tabs__arrow \{[^}]*position: absolute;/u);
    expect(css).toMatch(/\.kt-page-tabs \{[^}]*position: relative;/u);
    expect(css, 'a tab focused by key stands beside an arrow').toMatch(
      /\[data-sideways\] \.kt-page-tabs__list \{[^}]*scroll-padding-inline: 64px;/u,
    );
  });

  test('no name is cut with dots in a row that scrolls', async () => {
    const css = (await Bun.file(new URL('../../../src/ui/page-tabs.css', import.meta.url)).text()).replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    );
    expect(css).toMatch(/\.kt-page-tabs\[data-sideways\] \.kt-page-tab__name \{[^}]*text-overflow: clip;/u);
    expect(css).toMatch(/\.kt-page-tabs\[data-sideways\] \.kt-page-tab \{[^}]*max-width: none;/u);
  });
});

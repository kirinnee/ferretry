/**
 * A PAGE THAT THE SHELL'S OWN MAIN AREA SCROLLS IS FOUND WHERE IT WAS LEFT: a long design, read far down, left by a link and come back to
 * with Back, or loaded anew. The box that scrolls stands AROUND the region the shell remembers places in.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { PageScrollRegion } from '../../../src/scroll/page-scroll-region.tsx';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';
import { holdPageTime } from '../../support/page-time.ts';
import { bootApp, entryOf, manifestOf, settle } from '../shell/frame-fixtures.tsx';

/** What the tab's own storage does for a reload. */
const storage = () => {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
};

/** How tall the main area's content is: what a page holds, by `data-tall` on anything in it. */
const sizes = ['scrollHeight', 'clientHeight'] as const;
let before: readonly (readonly [string, PropertyDescriptor | undefined])[] = [];
let mounted: Mounted | undefined;
beforeEach(() => {
  before = [];
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  for (const [name, own] of before)
    if (own === undefined) Reflect.deleteProperty(Element.prototype, name);
    else Object.defineProperty(Element.prototype, name, own);
});
const measured = (): void => {
  before = sizes.map(name => [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const);
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get(this: Element) {
      return Number(this.querySelector('[data-tall]')?.getAttribute('data-tall') ?? 800);
    },
  });
};
const box = (): HTMLElement => must(document.querySelector<HTMLElement>('.fy-main'), 'the main area');
/** The box moves and says so, as the browser does before the next frame. */
const moves = (top: number): void => {
  box().scrollTop = top;
  box().dispatchEvent(new Event('scroll'));
};
const shown = (memory: ScrollMemory, entry: string, tall: number) => (
  <main className="fy-main">
    <PageScrollRegion entryKey={entry} memory={memory}>
      <p data-tall={tall}>{entry}</p>
    </PageScrollRegion>
  </main>
);

describe('a page the main area scrolls', () => {
  const { wait } = holdPageTime();

  test('is found where it was left after Back, and a page opened afresh keeps none of it', async () => {
    const memory = new ScrollMemory(storage());
    mounted = await mount(shown(memory, 'design', 6000));
    measured();
    await interact(() => moves(2000));
    await wait(40);
    await mounted.render(shown(memory, 'short', 800));
    await interact(() => moves(0));
    await wait(40);
    expect(memory.page('short')).toEqual({ around: 0 });
    await mounted.render(shown(memory, 'design', 6000));
    expect(box().scrollTop).toBe(2000);
  });

  test('keeps the place it had when the next page takes the box before the frame', async () => {
    const memory = new ScrollMemory(storage());
    mounted = await mount(shown(memory, 'design', 6000));
    measured();
    await interact(() => moves(2000));
    await mounted.render(shown(memory, 'short', 800));
    box().scrollTop = 0;
    await wait(40);
    expect(memory.page('design')).toEqual({ around: 2000 });
  });

  test('is found after a reload, as soon as its text is there', async () => {
    const kept = storage();
    new ScrollMemory(kept).rememberPage('design', 'around', 2000);
    const memory = new ScrollMemory(kept);
    measured();
    mounted = await mount(shown(memory, 'design', 800));
    expect(box().scrollTop).toBe(0);
    await wait(1_000);
    await mounted.render(shown(memory, 'design', 6000));
    await interact(() => void must(box().querySelector('[data-tall]'), 'the text').append(' and all of it'));
    await wait(5);
    expect(box().scrollTop).toBe(2000);
  });

  test('leaves the reader alone who took the scroll bar of the box while the text was on its way', async () => {
    const kept = storage();
    new ScrollMemory(kept).rememberPage('design', 'around', 2000);
    const memory = new ScrollMemory(kept);
    measured();
    mounted = await mount(shown(memory, 'design', 800));
    await interact(() => void box().dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await mounted.render(shown(memory, 'design', 6000));
    await interact(() => void must(box().querySelector('[data-tall]'), 'the text').append(' and all of it'));
    await wait(5_000);
    expect(box().scrollTop).toBe(0);
  });
});

describe('Settings, which open a page at its top', () => {
  const demo = entryOf(
    manifestOf('demo', {
      ui: {
        settings: [
          { id: 'one', label: 'Tab one', order: 10, group: 'supervision' },
          { id: 'two', label: 'Tab two', order: 11, group: 'supervision' },
        ],
      },
    }),
    { screens: {}, settings: { one: () => <p data-tall="6000">one</p>, two: () => <p data-tall="6000">two</p> } } as never,
  );
  const link = (name: string): HTMLAnchorElement =>
    must(
      [...document.querySelectorAll<HTMLAnchorElement>('.fy-settings-nav a.fy-tab')].find(
        each => each.textContent === name,
      ),
      name,
    );

  test('do so for another tab, and come back to the place a tab was left at', async () => {
    const scroll = new ScrollMemory(storage());
    const app = await bootApp({ surfaces: [demo], machines: ['d1'], path: '/d/d1/settings/demo/one', scroll });
    mounted = app.view;
    await settle();
    measured();
    box().style.overflowY = 'auto';
    await interact(() => moves(900));
    await settle();
    // The box still stands where the tab before was left, and says so under the new entry, before that tab is drawn.
    await interact(() => {
      link('Tab two').click();
      box().dispatchEvent(new Event('scroll'));
    });
    await settle();
    expect(document.querySelector('.fy-settings')?.textContent).toContain('two');
    expect(box().scrollTop).toBe(0);
    await interact(() => window.history.back());
    await settle();
    await settle();
    expect(box().scrollTop).toBe(900);
  });
});

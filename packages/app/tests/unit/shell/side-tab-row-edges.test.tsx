import { afterEach, beforeEach, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { SideTabRow } from '../../../src/shell/side-tab-row.tsx';
import { interact, mount } from '../../support/dom.ts';

const row = (labels: readonly string[]) => (
  <SideTabRow
    rowId="r"
    tabs={[{ key: 'chat', label: 'Chat' }, ...labels.map(label => ({ key: `x:${label}`, label }))]}
    active="chat"
    onSelect={() => {}}
    choices={[]}
    onChoose={() => {}}
  />
);

let watched: { readonly tell: () => void; live: boolean }[] = [];
let asked = 0;
let wide = 300;
let putBack: (() => void)[] = [];
beforeEach(() => {
  watched = [];
  asked = 0;
  wide = 300;
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    readonly #tell: () => void;
    readonly #seen: { readonly tell: () => void; live: boolean }[] = [];
    constructor(tell: () => void) {
      this.#tell = tell;
    }
    observe(element: Element): void {
      if (element.getAttribute('role') !== 'tablist') return;
      const entry = { tell: this.#tell, live: true };
      this.#seen.push(entry);
      watched.push(entry);
    }
    unobserve(): void {}
    disconnect(): void {
      for (const entry of this.#seen) entry.live = false;
    }
  } as unknown as typeof ResizeObserver;
  const restoreWidth = rememberOwn(Element.prototype, 'scrollWidth');
  Object.defineProperty(Element.prototype, 'scrollWidth', {
    configurable: true,
    get: () => {
      asked += 1;
      return wide;
    },
  });
  const restoreClient = rememberOwn(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 300 });
  putBack = [
    () => {
      globalThis.ResizeObserver = original;
    },
    restoreWidth,
    restoreClient,
  ];
});
afterEach(() => {
  for (const restore of putBack) restore();
});
/** The browser has laid the page out and tells everybody who watches. */
const laidOut = () =>
  interact(() => {
    for (const { tell, live } of watched) if (live) tell();
    watched = watched.filter(({ live }) => live);
  });
const ends = (container: HTMLElement) => [...container.querySelectorAll('[data-tab-fade]')].map(each => each.getAttribute('data-tab-fade'));

it('the row of tabs does not ask how wide it is before the page is laid out', async () => {
  const view = await mount(row(['dev']));
  try {
    expect(asked).toBe(0);
    wide = 900;
    await laidOut();
    expect(asked).toBeGreaterThan(0);
    expect(ends(view.container)).toEqual(['end']);
  } finally {
    await view.unmount();
  }
});

it('a tab that comes or goes has the row looked at again, although the row itself is as wide as before', async () => {
  const view = await mount(row(['dev']));
  try {
    await laidOut();
    expect(ends(view.container)).toEqual([]);
    const before = asked;
    wide = 900;
    await view.render(row(['dev', 'logs']));
    expect(asked).toBe(before);
    expect(watched.filter(({ live }) => live)).toHaveLength(1);
    await laidOut();
    expect(ends(view.container)).toEqual(['end']);
  } finally {
    await view.unmount();
  }
});

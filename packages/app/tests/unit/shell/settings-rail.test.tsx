import { afterEach, describe, expect, test } from 'bun:test';
import { railTarget } from '../../../src/shell/settings-nav.tsx';
import { interact, type Mounted, must, pressKey } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * THE SETTINGS RAIL IS ONE TAB STOP (the ARIA roving tabindex). A rail that gives every page its own Tab stop makes a
 * keyboard walk through Settings longer with every tab a plugin adds; one stop with arrow keys keeps it flat.
 */

describe('railTarget', () => {
  test('arrows move one link, Home and End jump, and the ends do not wrap', () => {
    expect(railTarget('ArrowDown', 1, 4)).toBe(2);
    expect(railTarget('ArrowRight', 1, 4)).toBe(2);
    expect(railTarget('ArrowUp', 2, 4)).toBe(1);
    expect(railTarget('ArrowLeft', 2, 4)).toBe(1);
    expect(railTarget('ArrowDown', 3, 4)).toBe(3);
    expect(railTarget('ArrowUp', 0, 4)).toBe(0);
    expect(railTarget('Home', 2, 4)).toBe(0);
    expect(railTarget('End', 1, 4)).toBe(3);
  });

  test('any other key, or an empty rail, is left to the browser', () => {
    expect(railTarget('Enter', 1, 4)).toBeUndefined();
    expect(railTarget('a', 1, 4)).toBeUndefined();
    expect(railTarget('ArrowDown', 0, 0)).toBeUndefined();
  });
});

const demo = manifestOf('demo', {
  ui: {
    settings: [
      { id: 'one', label: 'Tab one', order: 10, group: 'supervision' },
      { id: 'two', label: 'Tab two', order: 11, group: 'supervision' },
      { id: 'three', label: 'Tab three', order: 12, group: 'supervision' },
    ],
  },
});
const demoEntry = entryOf(demo, {
  screens: {},
  settings: { one: () => <p>one</p>, two: () => <p>two</p>, three: () => <p>three</p> },
} as never);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const railLinks = (container: HTMLElement): HTMLAnchorElement[] => [
  ...container.querySelectorAll<HTMLAnchorElement>('.fy-settings-nav a.fy-tab'),
];
const stops = (container: HTMLElement): string[] =>
  railLinks(container)
    .filter(link => link.tabIndex === 0)
    .map(link => link.textContent ?? '');

describe('the Settings rail in the app', () => {
  test('holds exactly one Tab stop: the open page’s link', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/demo/two' });
    view = app.view;
    await settle();
    expect(railLinks(view.container).length).toBeGreaterThan(3);
    expect(stops(view.container)).toEqual(['Tab two']);
  });

  test('arrow keys move focus and the stop with it, Home and End jump, and leaving the rail puts the stop back', async () => {
    const app = await bootApp({ surfaces: [demoEntry], machines: ['d1'], path: '/d/d1/settings/demo/one' });
    view = app.view;
    await settle();
    const container = view.container;
    const find = (name: string): HTMLAnchorElement =>
      railLinks(container).find(link => link.textContent === name) as HTMLAnchorElement;
    const first = must(railLinks(container)[0], 'the first link');
    find('Tab one').focus();
    await interact(async () => pressKey(find('Tab one'), 'ArrowDown'));
    expect(document.activeElement).toBe(find('Tab two'));
    expect(stops(container)).toEqual(['Tab two']);
    await interact(async () => pressKey(find('Tab two'), 'End'));
    expect(document.activeElement).toBe(find('Tab three'));
    expect(stops(container)).toEqual(['Tab three']);
    await interact(async () => pressKey(find('Tab three'), 'Home'));
    expect(document.activeElement).toBe(first);
    await interact(async () => pressKey(first, 'ArrowUp'));
    expect(document.activeElement).toBe(first);
    // A key the rail does not own is untouched.
    await interact(async () => pressKey(document.activeElement as HTMLElement, 'Enter'));
    expect(document.activeElement).toBe(first);
    // Focus leaving the rail: Tab comes back in on the open page.
    await interact(async () => (document.activeElement as HTMLElement).blur());
    expect(stops(container)).toEqual(['Tab one']);
  });
});

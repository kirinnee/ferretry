import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deviceControls, type ScreenRef } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { listDaemon, summary } from './support.ts';

const SCREENS: readonly ScreenRef[] = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
const beds = summary('beds', {
  title: 'Water the beds',
  folder: '/work/a',
  mode: 'interactive',
  tags: ['garden', 'shop'],
});
const shop = summary('shop', { title: 'Open the shop', folder: '/work/a', mode: 'auto', tags: ['shop'] });
const bare = summary('bare', { title: 'Read the mail', folder: '/work/a', mode: 'interactive' });
const over = summary('over', {
  title: 'Dig',
  folder: '/work/a',
  mode: 'interactive',
  state: 'stopped',
  tags: ['garden'],
});

let mounted: Mounted | undefined;
beforeEach(() => localStorage.clear());
afterEach(async () => {
  deviceControls().setDeviceControls({ listTag: null });
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
});

const draw = async (ferrets: Parameters<typeof listDaemon>[0]): Promise<HTMLElement> => {
  deviceControls().setDeviceControls({ sessionsMode: 'all' });
  window.history.pushState(null, '', '/d/alpha/ferrets');
  mounted = await mount(
    <RouterProvider screens={SCREENS}>
      <FerretList client={listDaemon(ferrets).client} />
    </RouterProvider>,
  );
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return mounted.container;
};
const ids = (root: Element) =>
  [...root.querySelectorAll('[data-sbar-session]')].map(node => node.getAttribute('data-sbar-session')).sort();
const menu = async (root: Element): Promise<HTMLElement[]> => {
  await interact(() => must(root.querySelector<HTMLButtonElement>('[data-sbar-options]'), 'the ⋯').click());
  return [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
};

describe('tags in the ferret list', () => {
  it('stand small on the row of a ferret that has some, and nowhere else', async () => {
    const root = await draw([beds, bare]);
    const tags = [...root.querySelectorAll('[data-sbar-row="beds"] [data-sbar-tag]')].map(each => each.textContent);
    expect(tags).toEqual(['garden', 'shop']);
    expect(root.querySelector('[data-sbar-row="bare"] [data-sbar-tag]')).toBeNull();
    expect(root.querySelector('[data-sbar-session="beds"]')?.getAttribute('title')).toContain('Tags: garden, shop');
  });

  it('are two words and how many more, the one the list is held to first', async () => {
    const many = summary('many', {
      title: 'Plan',
      folder: '/work/a',
      mode: 'interactive',
      tags: ['q3', 'shop', 'garden', 'spring'],
    });
    const root = await draw([many, beds]);
    const row = (): (string | null)[] =>
      [...root.querySelectorAll('[data-sbar-row="many"] :is([data-sbar-tag], [data-sbar-more-tags])')].map(
        each => each.textContent,
      );
    expect(row()).toEqual(['q3', 'shop', '+2']);
    expect(root.querySelector('[data-sbar-row="many"] [data-sbar-more-tags]')?.getAttribute('aria-label')).toBe(
      'and 2 more',
    );
    expect(root.querySelector('[data-sbar-row="beds"] [data-sbar-more-tags]')).toBeNull();
    await interact(() => void deviceControls().setDeviceControls({ listTag: 'garden' }));
    expect(row()).toEqual(['garden', 'q3', '+2']);
  });

  it('without a tag on any ferret the ⋯ menu has no row more', async () => {
    const root = await draw([bare]);
    const rows = (await menu(root)).map(each => each.textContent);
    expect(rows).toContain('Show stopped');
    expect(rows.filter(each => each?.startsWith('Only'))).toEqual([]);
  });

  it('holds the list to one tag from the ⋯ menu, says so above it, and lets go again', async () => {
    const root = await draw([beds, shop, bare, over]);
    const rows = await menu(root);
    expect(rows.map(each => each.textContent)).toContain('Only shop(2)');
    // The stopped ferret is hidden, so it is not counted.
    expect(rows.map(each => each.textContent)).toContain('Only garden(1)');
    await interact(() =>
      must(
        rows.find(each => each.textContent?.startsWith('Only shop')),
        'the row',
      ).click(),
    );
    expect(ids(root)).toEqual(['beds', 'shop']);
    expect(root.querySelector('[data-sbar-only-tag]')?.textContent).toContain('Only shop');
    expect(root.querySelector('[data-sbar-filter="all"] .fy-sbar__count')?.textContent).toBe('2');
    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-sbar-only-tag-exit]'), 'Show all').click());
    expect(ids(root)).toEqual(['bare', 'beds', 'shop']);
    expect(root.querySelector('[data-sbar-only-tag]')).toBeNull();
  });

  it('a tag nobody carries any more leaves an empty list that says why, with the way out above it', async () => {
    deviceControls().setDeviceControls({ listTag: 'old' });
    const root = await draw([beds, bare]);
    expect(ids(root)).toEqual([]);
    expect(root.textContent).toContain('with the tag old');
    expect(root.querySelector('[data-sbar-only-tag-exit]')).not.toBeNull();
  });
});

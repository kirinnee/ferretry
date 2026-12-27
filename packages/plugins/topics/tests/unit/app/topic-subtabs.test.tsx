/** A TOPIC'S TABS WITH PAGES BELOW THEM ("Plan / Costs" lies under "Plan"): one tab for the group, a small list under it, the page last read. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { TopicPageList } from '../../../app/features/topic-page-list.tsx';
import { groupTabs } from '@ferretry/core-asks/contract/v2';
import { mount } from '@ferretry/app/testing';
import { click, mountShell, spin } from '../../support/app/topic-mount.tsx';
import { topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage?.clear();
});

const page = (id: string, title: string) => ({ id, title, type: 'summary', body: `Words of ${id}.` });
const TABS = [
  page('plan', 'Plan'),
  page('costs', 'Plan / Costs'),
  page('dates', 'Plan / Dates'),
  page('lone', 'Before / After'),
  page('flat', 'a/b'),
];

const draw = async (tabs: ReturnType<typeof page>[] = TABS, props: Partial<Parameters<typeof TopicPage>[0]> = {}) => {
  const world = topicWorld();
  world.topic = topicRead({ topic: { ...topicRead().topic, tabs } });
  mounted = await mountShell(<TopicPage onBack={() => undefined} runtime={world.runtime} topic="A1" {...props} />);
  return mounted.container as HTMLElement;
};
const keys = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('[role="tab"]')].map(each => each.getAttribute('data-tab') ?? '');
const label = (root: HTMLElement, key: string): string | undefined =>
  root.querySelector(`[data-tab="${key}"] .kt-page-tab__name`)?.textContent ?? undefined;
const rows = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('[data-pagelist-page]')].map(each => `${each.textContent}`);

describe('a group of pages', () => {
  it('is one tab, the group, with the pages below it left out of the row; a lone "A / B" and "a/b" stay flat under their whole title', async () => {
    const root = await draw();
    expect(keys(root)).toEqual(['now', 'page:plan', 'page:lone', 'page:flat']);
    expect(label(root, 'page:plan')).toBe('Plan');
    expect(label(root, 'page:lone')).toBe('Before / After');
    expect(label(root, 'page:flat')).toBe('a/b');
    expect(root.querySelector('[data-pagelist]')).toBeNull();
  });

  it('a screen reader hears the group, how many pages it holds and which one is open; a flat tab keeps its name', async () => {
    const root = await draw();
    const spoken = (key: string) => root.querySelector(`[data-tab="${key}"]`)?.getAttribute('aria-label');
    expect(spoken('page:plan')).toBe('Plan, 3 pages');
    expect(spoken('page:lone')).toBeNull();
    await click(root, '[data-tab="page:plan"]');
    await spin();
    expect(spoken('page:plan')).toBe('Plan, 3 pages, open: Plan');
    await click(root, '[data-pagelist-page="costs"]');
    await spin();
    expect(spoken('page:costs')).toBe('Plan, 3 pages, open: Costs');
  });

  it('a press opens the page last read there AND the list; the list holds the group page first, then the pages, the open one ticked', async () => {
    const root = await draw();
    await click(root, '[data-tab="page:plan"]');
    await spin();
    expect(root.querySelector('[data-page-open="plan"]')).not.toBeNull();
    expect(rows(root)).toEqual(['✓Plan', 'Costs', 'Dates']);
    expect(root.querySelector('[data-pagelist-page="plan"]')?.getAttribute('aria-current')).toBe('true');
  });

  it('a choice opens that page, closes the list and says "Plan: Costs" on the tab; a press on the open tab opens the list again', async () => {
    const root = await draw();
    await click(root, '[data-tab="page:plan"]');
    await click(root, '[data-pagelist-page="costs"]');
    await spin();
    expect(root.querySelector('[data-page-open="costs"]')).not.toBeNull();
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    expect(label(root, 'page:costs')).toBe('Plan: Costs');
    await click(root, '[data-tab="page:costs"]');
    expect(rows(root)).toEqual(['Plan', '✓Costs', 'Dates']);
  });

  it('opens the page last read there when the group is pressed from another tab', async () => {
    const root = await draw();
    await click(root, '[data-tab="page:plan"]');
    await click(root, '[data-pagelist-page="dates"]');
    await click(root, '[data-tab="page:flat"]');
    await spin();
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    // Away from the group its tab says only "Plan", and a press on it goes to the page last read there.
    expect(label(root, 'page:dates')).toBe('Plan');
    await click(root, '[data-tab="page:dates"]');
    await spin();
    expect(root.querySelector('[data-page-open="dates"]')).not.toBeNull();
  });

  it('closes on Escape, and a press beside the list closes it and does nothing else on the page', async () => {
    const picked: string[] = [];
    const root = await draw(TABS, { onTab: tab => picked.push(tab) });
    await click(root, '[data-tab="page:plan"]');
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    await click(root, '[data-tab="page:plan"]');
    expect(root.querySelector('[data-pagelist]')).not.toBeNull();
    picked.length = 0;
    await click(root, '[data-pagelist-beside]');
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    expect(picked).toEqual([]);
  });

  it('a scroll or a slide INSIDE the list leaves it open (a long group is reached by it); on the page beside it, they close it', async () => {
    const root = await draw();
    await click(root, '[data-tab="page:plan"]');
    const list = root.querySelector('[data-pagelist]') as HTMLElement;
    await interact(() => {
      list.dispatchEvent(new Event('scroll'));
      list.querySelector('button')?.dispatchEvent(new Event('touchmove', { bubbles: true }));
    });
    expect(root.querySelector('[data-pagelist]')).not.toBeNull();
    await interact(() => {
      root.querySelector('[data-pagelist-beside]')?.dispatchEvent(new Event('touchmove', { bubbles: true }));
    });
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    await click(root, '[data-tab="page:plan"]');
    await interact(() => {
      document.dispatchEvent(new Event('scroll'));
    });
    expect(root.querySelector('[data-pagelist]')).toBeNull();
  });

  it('the focus goes to the open page, and back to the tab after Escape', async () => {
    const root = await draw(TABS, { tab: 'page:dates' });
    await spin();
    await click(root, '[data-tab="page:dates"]');
    await spin();
    expect(document.activeElement?.getAttribute('data-pagelist-page')).toBe('dates');
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-tab')).toBe('page:dates');
  });

  it('an arrow key along the tabs opens the page and not the list', async () => {
    const root = await draw();
    const now = root.querySelector('[data-tab="now"]') as HTMLElement;
    await interact(() => {
      now.focus();
      now.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await spin();
    expect(root.querySelector('[data-tab="page:plan"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('[data-pagelist]')).toBeNull();
  });

  it('looks the tab up itself: a tab that is drawn a moment later still gives the list its place', async () => {
    const group = groupTabs([page('plan', 'Plan'), page('costs', 'Plan / Costs')])[0];
    if (group === undefined || group.kind !== 'group') throw new Error('no group');
    // The frames are held here and run by hand: a unit test may not wait on a real clock.
    const frames: FrameRequestCallback[] = [];
    const realFrame = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = callback => frames.push(callback);
    const shown = await mount(
      <TopicPageList
        anchorId="late-tab"
        group={group}
        onChoose={() => undefined}
        onClose={() => undefined}
        openId={undefined}
      />,
    );
    try {
      const list = shown.container.querySelector('[data-pagelist]') as HTMLElement;
      const tab = document.createElement('button');
      tab.id = 'late-tab';
      tab.getBoundingClientRect = () => ({
        left: 40,
        bottom: 100,
        right: 90,
        top: 70,
        width: 50,
        height: 30,
        x: 40,
        y: 70,
        toJSON: () => ({}),
      });
      document.body.append(tab);
      await interact(() => {
        for (const run of frames.splice(0)) run(0);
      });
      expect(list.style.top).toBe('106px');
      expect(list.style.left).toBe('40px');
      tab.remove();
    } finally {
      globalThis.requestAnimationFrame = realFrame;
      await shown.unmount();
    }
  });

  it('draws a link to a page below a group as that group, marked, with the page named', async () => {
    const root = await draw(TABS, { tab: 'page:dates' });
    await spin();
    expect(root.querySelector('[data-page-open="dates"]')).not.toBeNull();
    expect(label(root, 'page:dates')).toBe('Plan: Dates');
    expect(root.querySelector('[data-tab="page:dates"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('a group with no page of its own opens the first page below it', async () => {
    const root = await draw([page('c', 'Costs / Rent'), page('d', 'Costs / Food'), page('e', 'Notes')]);
    expect(keys(root)).toEqual(['now', 'page:c', 'page:e']);
    await click(root, '[data-tab="page:c"]');
    await spin();
    expect(root.querySelector('[data-page-open="c"]')).not.toBeNull();
    expect(rows(root)).toEqual(['✓Rent', 'Food']);
  });

  it('an old topic with no slash in any title draws letter for letter as before', async () => {
    const root = await draw([page('a', 'Alpha'), page('b', 'Beta')]);
    expect(keys(root)).toEqual(['now', 'page:a', 'page:b']);
    expect(root.querySelector('.fy-topic__tab-arrow')).toBeNull();
  });
});

/** The `agenda-topic` screen (Work E16): the page for the topic the address names, its tab in `?tab=`, and the list for a bad topic. */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { createAgendaTopicScreen } from '../../../../app/views/agenda-topic-screen.tsx';
import { AGENDA_SCREENS, click, goTo, here, Shell, spin } from '../../../support/app/agenda-mount.tsx';
import { topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const draw = async (topic: string | undefined): Promise<HTMLElement> => {
  const world = topicWorld();
  const Screen = createAgendaTopicScreen(world.runtime);
  mounted = await mount(
    <Shell screens={AGENDA_SCREENS}>
      <Screen {...({ params: topic === undefined ? {} : { topic } } as unknown as ScreenProps)} />
    </Shell>,
  );
  await spin();
  return mounted.container as HTMLElement;
};

describe('the topic screen', () => {
  it('draws the topic the address names, on the tab it names, and a pick goes into the address', async () => {
    goTo('/d/x/topic/A1?tab=log');
    const root = await draw('A1');
    expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
    expect(root.querySelector('[data-tab="log"]')?.getAttribute('aria-selected')).toBe('true');
    await click(root, '[data-tab="decisions"]');
    expect(here()).toBe('/d/x/topic/A1?tab=decisions');
  });

  it('opens on Now when the address names no tab, and Back goes to the Agenda page', async () => {
    const root = await draw('A1');
    expect(root.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('true');
    await click(root, { text: 'Back' });
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('keeps the tab itself when the address cannot be written', async () => {
    const root = await draw('A1');
    const original = globalThis.history.replaceState.bind(globalThis.history);
    globalThis.history.replaceState = () => {
      throw new Error('no address');
    };
    try {
      await click(root, '[data-tab="log"]');
      expect(root.querySelector('[data-tab="log"]')?.getAttribute('aria-selected')).toBe('true');
    } finally {
      globalThis.history.replaceState = original;
    }
  });

  it('goes to the Agenda page for a topic that is not an ask id', async () => {
    const root = await draw('not-a-topic');
    expect(root.querySelector('[data-topic]')).toBeNull();
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });
});

describe('Back and Forward on the same mount (Work E16 fix 1)', () => {
  it('follows `?tab=` when the address moves under the page', async () => {
    goTo('/d/x/topic/A1?tab=log');
    const root = await draw('A1');
    expect(root.querySelector('[data-tab="log"]')?.getAttribute('aria-selected')).toBe('true');
    goTo('/d/x/topic/A1?tab=decisions');
    globalThis.dispatchEvent(new Event('popstate'));
    await spin();
    expect(root.querySelector('[data-tab="decisions"]')?.getAttribute('aria-selected')).toBe('true');
  });
});

describe('the history of the pages (topic pages, plan 2)', () => {
  const entries = (): number => globalThis.history.length;
  const noBack = async (press: () => Promise<void>): Promise<number> => {
    let backs = 0;
    const original = globalThis.history.back.bind(globalThis.history);
    globalThis.history.back = () => {
      backs += 1;
    };
    try {
      await press();
    } finally {
      globalThis.history.back = original;
    }
    return backs;
  };

  it('opening a page from the list adds ONE entry, and "All pages" goes back to it instead of adding another', async () => {
    goTo('/d/x/topic/A1?tab=pages');
    const root = await draw('A1');
    const before = entries();
    await click(root, '[data-open-page="status"]');
    expect(here()).toContain('tab=page%3Astatus');
    expect(entries()).toBe(before + 1);
    expect(await noBack(() => click(root, { text: 'All pages' }))).toBe(1);
    expect(entries()).toBe(before + 1);
  });

  it('moving from one tab to another replaces the entry, the pages included', async () => {
    goTo('/d/x/topic/A1?tab=page%3Astatus');
    const root = await draw('A1');
    const before = entries();
    await click(root, '[data-tab="log"]');
    expect(here()).toContain('tab=log');
    expect(entries()).toBe(before);
    await click(root, '[data-page-tab="status"]');
    expect(here()).toContain('tab=page%3Astatus');
    expect(entries()).toBe(before);
  });

  it('a page opened straight by a link has no list behind it: "All pages" shows the list in its place', async () => {
    goTo('/d/x/topic/A1?tab=page%3Astatus');
    const root = await draw('A1');
    const before = entries();
    expect(await noBack(() => click(root, { text: 'All pages' }))).toBe(0);
    expect(here()).toContain('tab=pages');
    expect(entries()).toBe(before);
    expect(root.querySelector('[data-page-list]')).not.toBeNull();
  });
});

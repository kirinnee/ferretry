/** The `agenda-topic` screen (Work E16): the page for the topic the address names, its tab in `?tab=`, and the list for a bad topic. */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { createTopicScreen } from '../../../app/views/topic-screen.tsx';
import { TOPIC_SCREENS, click, goTo, here, Shell, spin } from '../../support/app/topic-mount.tsx';
import { TopicShell } from '../../support/app/topic-shell.tsx';
import { DAEMON, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Where the shell spells the screens a topic's Back goes to: the Agenda page, and Topics' own list. */
const ADDRESSES = (daemon: string, plugin: string, screen: string): string | undefined =>
  plugin === 'agenda' && screen === 'agenda'
    ? `/d/${daemon}/agenda`
    : plugin === 'topics' && screen === 'topics'
      ? `/d/${daemon}/topics`
      : undefined;

const draw = async (topic: string | undefined, off: readonly string[] = []): Promise<HTMLElement> => {
  const world = topicWorld();
  const Screen = createTopicScreen(world.client);
  mounted = await mount(
    <Shell screens={TOPIC_SCREENS}>
      <TopicShell href={ADDRESSES} off={off}>
        <Screen {...({ params: topic === undefined ? {} : { topic } } as unknown as ScreenProps)} />
      </TopicShell>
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

  it('goes Back to Topics’ own list where the Agenda is off', async () => {
    const root = await draw('A1', ['agenda']);
    await click(root, { text: 'Back' });
    expect(here()).toBe(`/d/${DAEMON}/topics`);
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

/**
 * A browser's history, as far as the page can tell: every push and replace is kept, and Back goes to the entry before with the entry's own
 * state and a `popstate` (and no other event), exactly what a browser does. The page is checked on the SCREEN after each Back, not on a call.
 */
const trackHistory = () => {
  const real = {
    push: globalThis.history.pushState.bind(globalThis.history),
    replace: globalThis.history.replaceState.bind(globalThis.history),
    back: globalThis.history.back.bind(globalThis.history),
  };
  const url = (): string => globalThis.location.pathname + globalThis.location.search;
  const entries: { url: string; state: unknown }[] = [{ url: url(), state: globalThis.history.state }];
  let at = 0;
  globalThis.history.pushState = (state: unknown, title: string, to?: string | URL | null) => {
    real.push(state, title, to);
    entries.splice(at + 1, entries.length, { url: url(), state });
    at += 1;
  };
  globalThis.history.replaceState = (state: unknown, title: string, to?: string | URL | null) => {
    real.replace(state, title, to);
    entries[at] = { url: url(), state };
  };
  globalThis.history.back = () => {
    if (at === 0) return;
    at -= 1;
    const entry = entries[at] as { url: string; state: unknown };
    real.replace(entry.state, '', entry.url);
    globalThis.dispatchEvent(new PopStateEvent('popstate', { state: entry.state }));
  };
  return {
    entries: () => entries.length,
    restore: () => {
      globalThis.history.pushState = real.push;
      globalThis.history.replaceState = real.replace;
      globalThis.history.back = real.back;
    },
  };
};

describe('the history of the pages (topic pages, plan 2)', () => {
  let tracked: ReturnType<typeof trackHistory> | undefined;
  afterEach(() => tracked?.restore());
  const shows = (root: HTMLElement): string =>
    root.querySelector('[data-page-list]') !== null
      ? 'the list'
      : `page ${root.querySelector('[data-page-open]')?.getAttribute('data-page-open') ?? 'none'}`;
  const back = async (): Promise<void> => {
    globalThis.history.back();
    await spin();
  };

  it('list, page, Back, page, Back: the SCREEN follows the address each time (and a link on the list does too)', async () => {
    goTo('/d/x/topic/A1?tab=pages');
    const root = await draw('A1');
    tracked = trackHistory();
    expect(shows(root)).toBe('the list');
    await click(root, '[data-open-page="status"]');
    expect([shows(root), here()]).toEqual(['page status', expect.stringContaining('tab=page%3Astatus')]);
    expect(tracked.entries()).toBe(2);
    await back();
    expect([shows(root), here()]).toEqual(['the list', expect.stringContaining('tab=pages')]);
    await click(root, '[data-open-page="status"]');
    expect(shows(root)).toBe('page status');
    await back();
    expect([shows(root), here()]).toEqual(['the list', expect.stringContaining('tab=pages')]);
    expect(tracked.entries()).toBe(2);
  });

  it('"All pages" goes back to the list\'s entry; and after the Log tab, Pages still goes back to it (no second list entry)', async () => {
    goTo('/d/x/topic/A1?tab=pages');
    const root = await draw('A1');
    tracked = trackHistory();
    await click(root, '[data-open-page="status"]');
    await click(root, { text: 'All pages' });
    expect([shows(root), tracked.entries()]).toEqual(['the list', 2]);
    await click(root, '[data-open-page="status"]');
    await click(root, '[data-tab="log"]');
    expect(here()).toContain('tab=log');
    await click(root, '[data-tab="pages"]');
    expect(shows(root)).toBe('the list');
    expect(here()).toContain('tab=pages');
    expect(tracked.entries()).toBe(2);
  });

  it('moving from one tab to another replaces the entry, the pages included', async () => {
    goTo('/d/x/topic/A1?tab=page%3Astatus');
    const root = await draw('A1');
    tracked = trackHistory();
    await click(root, '[data-tab="log"]');
    expect(here()).toContain('tab=log');
    await click(root, '[data-page-tab="status"]');
    expect(here()).toContain('tab=page%3Astatus');
    expect(shows(root)).toBe('page status');
    expect(tracked.entries()).toBe(1);
  });

  it('a page opened straight by a link has no list behind it: "All pages" shows the list in its place', async () => {
    goTo('/d/x/topic/A1?tab=page%3Astatus');
    const root = await draw('A1');
    tracked = trackHistory();
    await click(root, { text: 'All pages' });
    expect(here()).toContain('tab=pages');
    expect(shows(root)).toBe('the list');
    expect(tracked.entries()).toBe(1);
  });
});

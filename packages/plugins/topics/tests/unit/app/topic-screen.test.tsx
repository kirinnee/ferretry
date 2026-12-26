/** The `agenda-topic` screen (Work E16): the page for the topic the address names, its tab in `?tab=`, and the list for a bad topic. */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { createTopicScreen } from '../../../app/views/topic-screen.tsx';
import { TOPIC_SCREENS, click, goTo, here, Shell, spin } from '../../support/app/topic-mount.tsx';
import { TopicShell } from '../../support/app/topic-shell.tsx';
import { DAEMON, summary, topicRead, topicWorld } from '../../support/app/topic-world.ts';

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
  world.topic = topicRead({ agendas: [summary(2), summary(3, { state: 'answered' })] });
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

describe('the history of the pages (topic pages, plan 2)', () => {
  it('moving from one tab to another replaces the entry, the pages included: Back leaves the topic', async () => {
    goTo('/d/x/topic/A1?tab=page%3Astatus');
    const root = await draw('A1');
    const push = globalThis.history.pushState;
    let pushed = 0;
    globalThis.history.pushState = () => {
      pushed += 1;
    };
    try {
      await click(root, '[data-tab="log"]');
      expect(here()).toContain('tab=log');
      await click(root, '[data-tab="page:status"]');
    } finally {
      globalThis.history.pushState = push;
    }
    expect(here()).toContain('tab=page%3Astatus');
    expect(root.querySelector('[data-page-open]')?.getAttribute('data-page-open')).toBe('status');
    expect(pushed).toBe(0);
  });
});

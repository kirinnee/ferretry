/**
 * "WHAT CHANGED" ON THE TOPIC PAGE (Work follow-ups B, fix round 2): the page the owner opens at `/d/<daemon>/topic/<id>` mounts the
 * ONE shared control (the same component the ask page draws), keyed on the topic's etag. It appears only once a previous version
 * exists, follows a rewrite on the page that stays open (a status tab alone), is still there after a reload, and a topic written
 * once shows nothing. The daemon is scripted (`support/app/topic-world.ts`); the route is the registered screen's.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import { createAgendaTopicScreen } from '../../../../app/views/agenda-topic-screen.tsx';
import { AGENDA_SCREENS, click, goTo, Shell, spin } from '../../../support/app/agenda-mount.tsx';
import { topicRead, topicWorld, type TopicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
beforeEach(() => goTo('/d/x/topic/A1?tab=now'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const STAMP = { etag: 'e1', at: '2026-12-17T20:30:00.000Z' };
const tabs = (body: string) => [{ id: 'status', title: 'Status', type: 'status', body }];

/** A topic read at a version: `previous` is what the machine says once there is a version before it. */
const at = (etag: string, body: string, previous?: typeof STAMP) =>
  ({
    ...topicRead({ etag, topic: { ...topicRead().topic, tabs: tabs(body) } }),
    ...(previous ? { previous } : {}),
  }) as never;

const draw = async (world: TopicWorld): Promise<HTMLElement> => {
  const Screen = createAgendaTopicScreen(world.runtime);
  mounted = await mount(
    <Shell screens={AGENDA_SCREENS}>
      <Screen {...({ params: { topic: 'A1' } } as unknown as ScreenProps)} />
    </Shell>,
  );
  await spin();
  return mounted.container as HTMLElement;
};

const control = (root: ParentNode) => root.querySelector<HTMLButtonElement>('[data-what-changed] button');

describe('the topic page’s "What changed"', () => {
  it('shows nothing for a topic written once', async () => {
    const world = topicWorld();
    world.topic = at('e1', 'On track');
    const root = await draw(world);
    expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
    expect(control(root)).toBeNull();
  });

  it('appears in place when a status tab alone is rewritten, opens the diff, and closes it on the next rewrite', async () => {
    const world = topicWorld();
    world.topic = at('e1', 'On track');
    const root = await draw(world);
    expect(control(root)).toBeNull();

    world.topic = at('e2', 'At risk', STAMP);
    world.previous = { ...STAMP, of: 'e2', topic: { ...topicRead().topic, tabs: tabs('On track') } };
    await interact(() => world.changed());
    await spin();
    expect(control(root)?.textContent).toBe('What changed');
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');

    await click(root, '[data-what-changed] button');
    expect(control(root)?.getAttribute('aria-expanded')).toBe('true');
    const part = root.querySelector('[data-change="tab:status"]') as HTMLElement;
    expect(part.querySelector('[data-side="before"]')?.textContent).toContain('On track');
    expect(part.querySelector('[data-side="after"]')?.textContent).toContain('At risk');

    // A further rewrite is another version: the open diff is of the one it replaced, so it closes.
    world.topic = at('e3', 'Blocked', { ...STAMP, etag: 'e2' });
    await interact(() => world.changed());
    await spin();
    expect(control(root)?.getAttribute('aria-expanded')).toBe('false');
  });

  it('is still there after a reload on the rewritten version, on every tab, and draws once (one control)', async () => {
    const world = topicWorld();
    world.topic = at('e2', 'At risk', STAMP);
    const root = await draw(world);
    expect(root.querySelectorAll('[data-what-changed]').length).toBe(1);
    await click(root, '[data-tab="log"]');
    expect(root.querySelectorAll('[data-what-changed]').length).toBe(1);
    expect(control(root)?.textContent).toBe('What changed');
  });
});

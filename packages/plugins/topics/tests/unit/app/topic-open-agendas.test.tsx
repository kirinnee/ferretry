/**
 * THE OPEN ITEMS OF A TOPIC, COUNTED (Work E16, fix round 2): a topic read holds at most fifty open items, so the page pages on through
 * the machine's open items to find the rest, says while it reads and when it had to stop, and puts a plus on the Decisions count.
 * The Decisions tab is the Agenda's: a stand-in panel in its slot shows what the page handed it (`support/app/topic-world.ts` scripts
 * the machine). How the Agenda's own panel words it is in the Agenda's tests.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { useState } from 'react';
import { isTopicDecisionsSlotProps, isWaiting, TOPIC_DECISIONS_SLOT } from '../../../contract/index.ts';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { MAX_OPEN_PAGES } from '../../../app/hooks/use-open-agendas.ts';
import { mountShell, spin } from '../../support/app/topic-mount.tsx';
import { TopicShell } from '../../support/app/topic-shell.tsx';
import { summary, topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const LATER = '2026-12-18T11:00:00.000Z';

/** The Agenda's panel in `topics.decisions`, as a stand-in: the items that wait, and what the page said about the rest. */
const standIn = (props: Record<string, unknown>) => {
  if (!isTopicDecisionsSlotProps(props)) return null;
  const waiting = props.agendas.filter(isWaiting);
  return (
    <div data-decisions="">
      {waiting.map(each => (
        <div data-agenda={each.id} key={each.id} />
      ))}
      {waiting.length === 0 && props.more !== 'reading' ? <p data-empty="decisions" /> : null}
      {props.more === 'none' ? null : <p data-more-open={props.more} />}
    </div>
  );
};

const draw = async (world: ReturnType<typeof topicWorld>, props: { tab?: string } = {}) => {
  mounted = await mountShell(
    <TopicShell panels={{ [TOPIC_DECISIONS_SLOT]: [{ plugin: 'agenda', id: 'topic-decisions', view: standIn }] }}>
      <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic="A1" {...props} />
    </TopicShell>,
  );
  return mounted.container as HTMLElement;
};

const moved = async (world: ReturnType<typeof topicWorld>): Promise<void> => {
  await interact(() => world.changed());
  await spin();
};

const order = (root: HTMLElement): (string | null)[] =>
  [...root.querySelectorAll('[data-decisions] > [data-agenda]')].map(each => each.getAttribute('data-agenda'));

describe('every open agenda is counted, not only the newest fifty', () => {
  /** Fifty snoozed agendas A52..A3 fill the topic read; the one waiting on the owner, A2, is past it. */
  const snoozed = () => Array.from({ length: 50 }, (_, n) => summary(52 - n, { waiting: 'snoozed', state: 'open' }));

  it('pages on to the agenda that waits, and says nothing is missing', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: snoozed() });
    world.openPages = { A3: { agendas: [summary(2)] } };
    const root = await draw(world, { tab: 'decisions' });
    expect(order(root)).toEqual(['A2']);
    expect(root.querySelector('[data-more-open]')).toBeNull();
    expect(root.querySelector('[data-empty="decisions"]')).toBeNull();
    expect(root.querySelector('[data-tab="decisions"] [data-count]')?.textContent).toBe('1');
    expect(world.asked.find(each => each.route === 'GET /v1/agendas')?.init).toMatchObject({
      query: { topic: 'A1', state: 'open', before: 'A3' },
    });
  });

  it('goes on while the answer says there is a next page, and joins what it has read', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: snoozed() });
    world.openPages = {
      A3: { agendas: [summary(2, { waiting: 'snoozed' })], next: 'A2' },
      A2: { agendas: [summary(1)] },
    };
    const root = await draw(world, { tab: 'decisions' });
    expect(order(root)).toEqual(['A1']);
    expect(root.querySelector('[data-more-open]')).toBeNull();
  });

  it('says so while it reads the rest, without calling the topic empty', async () => {
    const world = topicWorld();
    let open: () => void = () => undefined;
    world.openGate = new Promise(resolve => {
      open = resolve;
    });
    world.topic = topicRead({ agendas: snoozed() });
    world.openPages = { A3: { agendas: [summary(2)] } };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-more-open="reading"]')).not.toBeNull();
    expect(root.querySelector('[data-empty="decisions"]')).toBeNull();
    expect(root.querySelector('[data-tab="decisions"]')?.textContent).not.toContain('+');
    await interact(async () => open());
    await spin();
    expect(order(root)).toEqual(['A2']);
  });

  it('shows what it has read so far while the next page is on its way', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: snoozed() });
    let open: () => void = () => undefined;
    world.openPages = { A3: { agendas: [summary(2)], next: 'A2' }, A2: { agendas: [] } };
    const root = await draw(world, { tab: 'decisions' });
    expect(order(root)).toEqual(['A2']);
    world.openGate = new Promise(resolve => {
      open = resolve;
    });
    world.topic = topicRead({ agendas: snoozed(), updatedAt: LATER });
    await moved(world);
    // The read of the first pages is on again, yet A2 stays drawn from the earlier one.
    expect(order(root)).toEqual(['A2']);
    await interact(async () => open());
    await spin();
    expect(order(root)).toEqual(['A2']);
  });

  it('says there is more only when a page could not be read, and the count carries a plus', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: snoozed() });
    world.openPages = { A3: { status: 500 } };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-more-open="cut"]')).not.toBeNull();
    expect(root.querySelector('[data-empty="decisions"]')).not.toBeNull();
  });

  it('stops after the most pages it will read, and says there is more', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: Array.from({ length: 50 }, (_, n) => summary(1000 - n, { waiting: 'snoozed' })),
    });
    world.openPages = Object.fromEntries(
      Array.from({ length: MAX_OPEN_PAGES + 2 }, (_, n) => [
        `A${951 - n}`,
        { agendas: [summary(950 - n, { waiting: 'snoozed' })], next: `A${950 - n}` },
      ]),
    );
    const root = await draw(world, { tab: 'decisions' });
    await spin(30);
    expect(root.querySelector('[data-more-open="cut"]')).not.toBeNull();
    expect(world.asked.filter(each => each.route === 'GET /v1/agendas')).toHaveLength(MAX_OPEN_PAGES);
  });

  it('never calls a topic with fewer open agendas than a read can hold a cut list', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { waiting: 'snoozed' })] });
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-more-open]')).toBeNull();
    expect(world.asked.some(each => each.route === 'GET /v1/agendas')).toBe(false);
  });

  it('starts the cursor past the topic’s own old ask', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: [summary(1), ...Array.from({ length: 49 }, (_, n) => summary(60 - n, { waiting: 'snoozed' }))],
    });
    world.openPages = { A12: { agendas: [summary(11)] } };
    await draw(world, { tab: 'decisions' });
    expect(world.asked.find(each => each.route === 'GET /v1/agendas')?.init).toMatchObject({
      query: { before: 'A12' },
    });
  });
});

describe('the Decisions count', () => {
  it('carries a plus when the read of open items was cut, and never counts a cut list as the whole', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: Array.from({ length: 50 }, (_, n) => summary(n + 2)) });
    world.openPages = { A2: { status: 500 } };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-more-open="cut"]')).not.toBeNull();
    expect(root.querySelector('[data-tab="decisions"] [data-count]')?.textContent).toBe('50+');
  });
});

describe('the page follows the topic it is given', () => {
  it('says Reading for the new topic instead of drawing the old one while it is read', async () => {
    const world = topicWorld();
    let setTopic: (id: string) => void = () => undefined;
    const Moving = () => {
      const [topic, set] = useState('A1');
      setTopic = set;
      return <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic={topic} />;
    };
    mounted = await mountShell(<Moving />);
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('h1')).not.toBeNull();
    world.topic = { status: 404 };
    await interact(() => setTopic('A9'));
    expect(root.querySelector('h1')).toBeNull();
    await spin();
    expect(root.textContent).toContain('There is no topic A9.');
  });
});

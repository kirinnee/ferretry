/**
 * THE TOPIC PAGE STAYS TRUE WHILE IT IS OPEN (Work E16, fix round 2): the controls of a decision are the agenda's CURRENT round, an old
 * ask offers no button that would answer 404, the board's ranking is read again when the board moves, every open agenda is counted (not
 * only the newest fifty), and the Log belongs to its topic. The daemon is scripted (`support/app/topic-world.ts`).
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted, mount } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { useState } from 'react';
import { BoardMoved, RANKING_DEBOUNCE_MS } from '../../../../app/hooks/use-decision-ranking.ts';
import { TopicPage } from '../../../support/app/topic-page-host.tsx';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import {
  closedServer,
  ended,
  openAgenda,
  placeOf,
  summary,
  topicRead,
  topicWorld,
} from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
// The ranking waits a debounce after the last board event: the page's timers are a clock the test moves, so no real wait is spent.
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
});

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const LATER = '2026-12-18T11:00:00.000Z';
const pause = (ms: number): void => clock.advance(ms);

const draw = async (world: ReturnType<typeof topicWorld>, props: Partial<Parameters<typeof TopicPage>[0]> = {}) => {
  mounted = await mountShell(
    <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic="A1" {...props} />,
  );
  return mounted.container as HTMLElement;
};

const buttons = (root: HTMLElement, id: string): string[] =>
  [...(root.querySelector(`[data-agenda="${id}"]`) as HTMLElement).querySelectorAll('button')].map(
    each =>
      each.getAttribute('aria-label') ??
      each.querySelector('.fy-topic__answer-label')?.textContent ??
      each.textContent ??
      '',
  );

const moved = async (world: ReturnType<typeof topicWorld>): Promise<void> => {
  await interact(() => world.changed());
  await spin();
};

describe('the controls are the agenda’s CURRENT round', () => {
  it('draws the new buttons when a choice is rewritten into a got-it', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    expect(buttons(root, 'A2')).toEqual(['Later', 'Yes', 'No']);
    world.topic = topicRead({ agendas: [summary(2, { action: 'got-it' })], updatedAt: LATER });
    world.agendas = { A2: openAgenda(2, { etag: 'etag-2b', action: { type: 'got-it' } }) };
    await moved(world);
    expect(buttons(root, 'A2')).toEqual(['Later', 'Got it']);
    await interact(() => pause(600));
    await click(root, { text: 'Got it' });
    expect(world.asked.find(each => each.route === 'POST /v1/agendas/:id/answer')?.init).toMatchObject({
      body: { etag: 'etag-2b', reply: { type: 'got-it' } },
    });
  });

  it('draws no old buttons while the read of a rewritten agenda is still on its way', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    // The topic says it is a got-it now; the agenda read still says choice (the new read has not landed): nothing to press.
    world.topic = topicRead({ agendas: [summary(2, { action: 'got-it' })], updatedAt: LATER });
    world.agendas = {};
    await moved(world);
    expect(buttons(root, 'A2')).toEqual([]);
  });

  it('sends the etag of the round it drew, and draws the next round when the same agenda is rewritten with the same words', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    world.topic = topicRead({ agendas: [summary(2)], updatedAt: LATER });
    world.agendas = { A2: openAgenda(2, { etag: 'etag-2-round-2' }) };
    await moved(world);
    await click(root, { text: 'No' });
    expect(world.asked.find(each => each.route === 'POST /v1/agendas/:id/answer')?.init).toMatchObject({
      body: { etag: 'etag-2-round-2', reply: { type: 'choice', choice: 'no' } },
    });
  });

  it('sends nothing at the first press when the question changed since it was drawn, says so, and then counts', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    await interact(() => pause(5_000));
    const next = openAgenda(2, { etag: 'etag-2-round-2' });
    world.topic = topicRead({ agendas: [summary(2)], updatedAt: LATER });
    world.agendas = { A2: { ...next, agenda: { ...next.agenda, whereWeAre: 'Something else is asked.' } } };
    await moved(world);
    await interact(() => pause(8_000));
    const sent = () => world.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer').length;
    await click(root, { text: 'No' });
    expect([sent(), root.textContent?.includes('This changed while you had it open.')]).toEqual([0, true]);
    // Written once more after that word: this one is held too.
    const third = openAgenda(2, { etag: 'etag-2-round-3' });
    world.topic = topicRead({ agendas: [summary(2)], updatedAt: '2027-01-01T00:00:00.000Z' });
    world.agendas = { A2: { ...third, agenda: { ...third.agenda, whereWeAre: 'A third thing is asked.' } } };
    await moved(world);
    await interact(() => pause(8_000));
    await click(root, { text: 'No' });
    expect(sent()).toBe(0);
    await interact(() => pause(600));
    await click(root, { text: 'No' });
    expect(sent()).toBe(1);
  });

  it('clears "Sent." and enables the buttons when the agenda is answered and then reopens with a new round', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    await click(root, '.fy-topic__answers [data-recommended]');
    expect(root.querySelector('[data-agenda="A2"] [role="status"]')?.textContent).toBe('Sent.');
    expect([...root.querySelectorAll<HTMLButtonElement>('[data-agenda="A2"] button')].every(b => b.disabled)).toBe(
      true,
    );
    world.topic = topicRead({ agendas: [summary(2)], updatedAt: LATER });
    world.agendas = { A2: openAgenda(2, { etag: 'etag-2-reopened' }) };
    await moved(world);
    expect(root.querySelector('[data-agenda="A2"] [role="status"]')).toBeNull();
    expect([...root.querySelectorAll<HTMLButtonElement>('[data-agenda="A2"] button')].some(b => b.disabled)).toBe(
      false,
    );
  });
});

describe('an old ask is answered where it always was', () => {
  const oldAsk = (lead: string | undefined) => {
    const world = topicWorld();
    world.topic = topicRead({
      ...(lead === undefined ? {} : { lead }),
      agendas: [summary(1, { action: 'choice' }), summary(2)],
    });
    world.agendas = { A1: openAgenda(1), A2: openAgenda(2) };
    return world;
  };

  it('shows its own page as a link, never buttons that would answer 404, and still answers the new agendas', async () => {
    const world = oldAsk('ferret-7');
    const root = await draw(world, { tab: 'decisions' });
    expect(buttons(root, 'A1').filter(text => text !== 'Open it')).toEqual([]);
    expect(root.querySelector('[data-agenda="A1"] [data-old-ask]')?.textContent).toContain('answered on its own page');
    expect(root.querySelector('[data-agenda="A1"] [data-open-it]')?.getAttribute('href')).toContain(
      '/agenda/ferret-7/A1',
    );
    expect(root.querySelector('[data-agenda="A1"] [data-why]')).toBeNull();
    expect(buttons(root, 'A2')).toEqual(['Later', 'Yes', 'No']);
    await click(root, '.fy-topic__answers [data-recommended]');
    expect(world.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer').map(each => each.init)).toEqual([
      expect.objectContaining({ params: { id: 'A2' } }),
    ]);
  });

  it('links to the Agenda when the old ask names no ferret, and the shell router opens it on a click', async () => {
    const world = oldAsk(undefined);
    mounted = await mount(
      <RouterProvider>
        <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="decisions" topic="A1" />
      </RouterProvider>,
    );
    await spin();
    const link = mounted.container.querySelector('[data-agenda="A1"] [data-open-it]') as HTMLElement;
    // The Agenda page opens the ask itself, not only its list.
    expect(link.getAttribute('href')).toMatch(/\/agenda\?ask=A1$/u);
    await interact(() => link.click());
    expect(globalThis.location.pathname).toMatch(/\/agenda$/u);
  });

  it('draws a form of an old ask as no form note either', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(1, { action: 'form' })] });
    world.agendas = { A1: openAgenda(1, { action: { type: 'form', fields: [] } as never }) };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-agenda="A1"] [data-form-note]')).toBeNull();
    expect(root.querySelector('[data-agenda="A1"] [data-open-it]')).not.toBeNull();
  });
});

const ranked = (...ids: [string, number][]) => ({
  decisions: ids.map(([id, frees]) => ({
    key: `ask:${id}`,
    kind: 'decision',
    ask: { id, title: `Agenda ${id}`, topic: 'A1', urgency: 1 },
    blocked: [],
    frees: Array.from({ length: frees }, (_, n) => `F${n + 1}`),
    weight: frees,
  })),
});

const order = (root: HTMLElement): (string | null)[] =>
  [...root.querySelectorAll('[data-decisions] > [data-agenda]')].map(each => each.getAttribute('data-agenda'));

describe('the board’s ranking is read again when the board moves', () => {
  it('hears the event of a plugin with tasks by its name (scripts/gen/tests/plugins-that-pair.test.ts compares both sides)', () => {
    expect(BoardMoved.name).toBe('board.changed');
  });

  const rankedWorld = () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2), summary(3)] });
    world.agendas = { A2: openAgenda(2), A3: openAgenda(3) };
    world.ranking = ranked(['A2', 2], ['A3', 1]);
    return world;
  };
  const rankingReads = (world: ReturnType<typeof topicWorld>): number =>
    world.asked.filter(each => each.route === 'GET /v1/board/work/decisions').length;

  it('re-ranks on board.changed, one read for a burst, with nothing changed on the agendas', async () => {
    const world = rankedWorld();
    const root = await draw(world, { tab: 'decisions' });
    expect(order(root)).toEqual(['A2', 'A3']);
    const before = rankingReads(world);
    world.ranking = ranked(['A3', 3]);
    await interact(() => {
      world.boardChanged();
      world.boardChanged();
      world.boardChanged();
    });
    await interact(() => pause(RANKING_DEBOUNCE_MS + 80));
    await spin();
    expect(rankingReads(world) - before).toBe(1);
    expect(order(root)).toEqual(['A3', 'A2']);
    expect(root.querySelector('[data-agenda="A3"] [data-frees]')?.textContent).toBe('Answering this frees 3 tasks.');
  });

  it('re-ranks when the window gets focus, and when Asks moves the topic', async () => {
    const world = rankedWorld();
    const root = await draw(world, { tab: 'decisions' });
    const before = rankingReads(world);
    world.ranking = ranked(['A3', 3]);
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    await interact(() => pause(RANKING_DEBOUNCE_MS + 80));
    await spin();
    expect(order(root)).toEqual(['A3', 'A2']);
    world.ranking = ranked(['A2', 5]);
    world.topic = topicRead({ agendas: [summary(2), summary(3)], updatedAt: LATER });
    await moved(world);
    expect(order(root)).toEqual(['A2', 'A3']);
    expect(rankingReads(world) - before).toBeGreaterThanOrEqual(2);
  });

  it('stops listening with the tab, and a page with no event stream still draws', async () => {
    const world = topicWorld({ noSubscribe: true });
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    expect(order(root)).toEqual(['A2']);
    await mounted?.unmount();
    mounted = null;
    const after = rankingReads(world);
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    await interact(() => pause(RANKING_DEBOUNCE_MS + 80));
    expect(rankingReads(world)).toBe(after);
  });

  it('never shows another topic’s ranking', async () => {
    const world = rankedWorld();
    let setTopic: (id: string) => void = () => undefined;
    const Moving = () => {
      const [topic, set] = useState('A1');
      setTopic = set;
      return <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="decisions" topic={topic} />;
    };
    mounted = await mountShell(<Moving />);
    const root = mounted.container as HTMLElement;
    expect(order(root)).toEqual(['A2', 'A3']);
    world.ranking = { status: 404 };
    world.topic = topicRead({ id: 'A9' as never, agendas: [summary(2, { urgency: 9 }), summary(3)] });
    await interact(() => setTopic('A9'));
    await spin();
    expect(order(root)).toEqual(['A2', 'A3']);
    expect(root.querySelector('[data-frees]')).toBeNull();
  });
});

describe('the Log belongs to its topic and follows the topic read', () => {
  it('shows Earlier when an agenda closes while the Log is open, before anyone paged', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered' })] });
    const root = await draw(world, { tab: 'log' });
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
    world.topic = topicRead({
      agendas: [summary(2, { state: 'answered' })],
      moreClosed: placeOf(2),
      updatedAt: LATER,
    });
    await moved(world);
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(true);
  });

  it('reads the loaded interval again on a new topic read, though the first page did not move', async () => {
    const world = topicWorld();
    const rows = [ended(5), ended(3)];
    world.closedFn = closedServer(() => rows);
    world.topic = topicRead({ agendas: [ended(5)], moreClosed: placeOf(5) });
    const root = await draw(world, { tab: 'log' });
    await click(root, { text: 'Earlier' });
    rows.push(ended(1));
    world.topic = topicRead({ agendas: [ended(5)], moreClosed: placeOf(5), updatedAt: LATER });
    await moved(world);
    expect(world.asked.filter(each => each.route === 'GET /v1/agendas').map(each => each.init)).toEqual([
      expect.objectContaining({ query: expect.objectContaining({ before: placeOf(5), limit: '20' }) }),
      expect.objectContaining({ query: expect.objectContaining({ before: placeOf(5), limit: '50' }) }),
    ]);
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A5', 'A3', 'A1']);
  });

  it('drops loaded pages when another topic opens in the same view', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(11, { state: 'answered' })], moreClosed: placeOf(11) });
    world.closed = { agendas: [summary(8, { state: 'answered', at: '2026-12-10T09:00:00.000Z' })] };
    let setTopic: (id: string) => void = () => undefined;
    const Moving = () => {
      const [topic, set] = useState('A1');
      setTopic = set;
      return <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="log" topic={topic} />;
    };
    mounted = await mountShell(<Moving />);
    const root = mounted.container as HTMLElement;
    await click(root, { text: 'Earlier' });
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A11', 'A8']);
    world.topic = topicRead({ id: 'A10' as never, agendas: [summary(12, { state: 'answered' })] });
    await interact(() => setTopic('A10'));
    await spin();
    expect(root.querySelector('[data-topic="A10"]')).not.toBeNull();
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A12']);
  });
});

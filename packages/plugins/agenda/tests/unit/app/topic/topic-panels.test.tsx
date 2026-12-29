/**
 * WHAT THE AGENDA DRAWS ON A TOPIC'S PAGE (Work E16): the Decisions tab, the Log tab and the board's order of the decisions. The page is
 * Topics' and is drawn here over a shell with the Agenda's real panels in its two slots (`support/app/topic-page-host.tsx`); the daemon
 * is scripted (`support/app/topic-world.ts`).
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { requestOpens } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import { createTopicDecisionsPanel } from '../../../../app/views/agenda-topic-panels.tsx';
import { TopicPage } from '../../../support/app/topic-page-host.tsx';
import { openAgenda, placeOf, summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const draw = async (world: ReturnType<typeof topicWorld>, props: Partial<Parameters<typeof TopicPage>[0]> = {}) => {
  mounted = await mountShell(
    <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic="A1" {...props} />,
  );
  return mounted.container as HTMLElement;
};

describe('Decisions', () => {
  it('says nothing waits when nothing does', async () => {
    const root = await draw(topicWorld(), { tab: 'decisions' });
    expect(root.querySelector('[data-empty="decisions"]')).not.toBeNull();
  });

  it('shows what came of an answer apart, as a link and never as something that waits', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2), summary(3, { waiting: 'ferret', title: 'Colour for the door' })] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelectorAll('[data-decisions] [data-agenda]')).toHaveLength(1);
    const told = root.querySelector('[data-new-answers]') as HTMLElement;
    expect(told.textContent).toBe('Colour for the doorNew answer');
    expect(told.querySelector('a')?.getAttribute('href')).toContain('A3');
    expect(told.querySelector('button')).toBeNull();
    await mounted?.unmount();
    world.topic = topicRead({ agendas: [summary(3, { waiting: 'ferret' })] });
    const alone = await draw(world, { tab: 'decisions' });
    expect(alone.querySelector('[data-empty="decisions"]')).not.toBeNull();
    expect(alone.querySelector('[data-new-answers]')).not.toBeNull();
  });

  it('draws each waiting agenda with where it stands, the recommendation and its reason', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { urgency: 3 }), summary(3)] });
    world.agendas = { A2: openAgenda(2), A3: openAgenda(3) };
    const root = await draw(world, { tab: 'decisions' });
    expect([...root.querySelectorAll('[data-agenda]')].map(each => each.getAttribute('data-agenda'))).toEqual([
      'A2',
      'A3',
    ]);
    const first = root.querySelector('[data-agenda="A2"]') as HTMLElement;
    expect(first.textContent).toContain('Where we are on 2.');
    expect(first.querySelector('[data-why]')?.textContent).toBe('Recommended: Yes. It is cheaper.');
    expect(
      [...first.querySelectorAll('button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      ),
    ).toEqual(['Later', 'Yes', 'No']);
    expect(first.querySelector('button[data-recommended] .fy-topic__answer-label')?.textContent).toBe('Yes');
  });

  it('draws a held change with one Decide, which opens its Request, and no answers, and keeps the answers of any other agenda', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2), summary(3)] });
    world.agendas = { A2: openAgenda(2), A3: openAgenda(3) };
    world.asks = { A2: { raiser: 'kernel', raiseKey: 'config-held:0a1b2c' }, A3: { raiser: 'board' } };
    const root = await draw(world, { tab: 'decisions' });
    const held = root.querySelector('[data-agenda="A2"]') as HTMLElement;
    expect(
      [...held.querySelectorAll('button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      ),
    ).toEqual(['Decide']);
    await click(held, '[data-open-held]');
    expect(requestOpens.take(world.runtime.connection.daemonId)).toBe('A2');
    expect(held.querySelector('[data-why]')).toBeNull();
    const other = root.querySelector('[data-agenda="A3"]') as HTMLElement;
    expect(
      [...other.querySelectorAll('button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      ),
    ).toEqual(['Later', 'Yes', 'No']);
  });

  it('does not offer a yes that needs a typed word: it links the page that has the field, and keeps the other answers', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2, { request: { match: { yes: 'yes', text: 'garden-plan' } } }) };
    const root = await draw(world, { tab: 'decisions' });
    const item = root.querySelector('[data-agenda="A2"]') as HTMLElement;
    expect(
      [...item.querySelectorAll('button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      ),
    ).toEqual(['Later', 'No']);
    expect(item.querySelector('[data-needs-word]')?.textContent).toBe('“Yes” needs a word typed first. Open it');
    await click(item, '[data-open-page]');
    expect(window.location.pathname).toContain('agenda');
    expect(world.asked.some(each => each.route === 'POST /v1/agendas/:id/answer')).toBe(false);
  });

  it('never sends Change on the Board’s plan question from a row: it says Change needs words and links the item; other raisers keep their answers', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2), summary(3)] });
    const options = [
      { id: 'approve', label: 'Approve' },
      { id: 'change', label: 'Change' },
      { id: 'not-now', label: 'Not now' },
    ];
    const plan = { type: 'choice', options, recommended: 'approve', why: 'It is right.' } as never;
    world.agendas = { A2: openAgenda(2, { action: plan }), A3: openAgenda(3, { action: plan }) };
    world.asks = { A2: { raiser: 'board', raiseKey: 'board.spec:F1:v1' }, A3: { raiser: 'mcp' } };
    const root = await draw(world, { tab: 'decisions' });
    const board = root.querySelector('[data-agenda="A2"]') as HTMLElement;
    const other = root.querySelector('[data-agenda="A3"]') as HTMLElement;
    expect(
      [...board.querySelectorAll('button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      ),
    ).toEqual(['Later', 'Not now']);
    // None of the plan stands on the row, so no yes does either: it leads to the item, where both do.
    expect(board.querySelector('[data-read-plan]')?.textContent).toBe('Read the spec');
    expect(board.querySelector('[data-read-plan]')?.getAttribute('href')).toBe(
      board.querySelector('[data-open-page]')?.getAttribute('href') ?? 'no way',
    );
    expect(other.querySelector('[data-read-plan]')).toBeNull();
    expect(board.querySelector('[data-needs-words]')?.textContent).toBe('“Change” needs your words. Open it');
    expect(
      [...other.querySelectorAll('button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      ),
    ).toEqual(['Later', 'Approve', 'Change', 'Not now']);
    expect(other.querySelector('[data-needs-words]')).toBeNull();
    await click(board, '[data-open-page]');
    expect(world.asked.some(each => each.route === 'POST /v1/agendas/:id/answer')).toBe(false);
  });

  it('offers no answer while it cannot tell who asks, and offers them once Try again has read it', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    world.asks = { A2: null };
    const root = await draw(world, { tab: 'decisions' });
    const labels = () =>
      [...root.querySelectorAll('[data-agenda="A2"] button')].map(
        each =>
          each.getAttribute('aria-label') ??
          each.querySelector('.fy-topic__answer-label')?.textContent ??
          each.textContent,
      );
    expect(labels()).toEqual(['Try again']);
    world.asks = { A2: { raiser: 'board' } };
    await click(root, { text: 'Try again' });
    await spin();
    expect(labels()).toEqual(['Later', 'Yes', 'No']);
  });

  it('sends the pressed option with the etag it read, says Sent and reads the topic again', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    const before = world.asked.filter(each => each.route === 'GET /v1/topics/:id').length;
    await click(root, { text: 'No' });
    const post = world.asked.find(each => each.route === 'POST /v1/agendas/:id/answer');
    expect(post?.init).toMatchObject({
      params: { id: 'A2' },
      body: { etag: 'etag-2', reply: { type: 'choice', choice: 'no' } },
    });
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Sent.');
    expect(world.asked.filter(each => each.route === 'GET /v1/topics/:id').length).toBeGreaterThan(before);
  });

  it('sends Later as the snooze', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    await click(root, '[data-decision-later]');
    expect(world.asked.find(each => each.route === 'POST /v1/agendas/:id/answer')?.init).toMatchObject({
      body: { reply: { type: 'later' } },
    });
  });

  it("says the machine's own words when it refuses, and reads the agenda again", async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    world.answer = { status: 409, message: 'that round was rewritten' };
    const root = await draw(world, { tab: 'decisions' });
    const reads = (): number => world.asked.filter(each => each.route === 'GET /v1/agendas/:id').length;
    const before = reads();
    await click(root, '.fy-topic__answers [data-recommended]');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('that round was rewritten');
    expect(reads()).toBeGreaterThan(before);
  });

  it('a call that never got an answer refuses nothing: it is on this device, says so, and is not sent as a second one', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    world.answer = { status: 0 };
    const root = await draw(world, { tab: 'decisions' });
    await click(root, '.fy-topic__answers [data-recommended]');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector('[data-agenda="A2"] [role="status"]')?.textContent).toBe('Sent.');
    expect([...root.querySelectorAll<HTMLButtonElement>('[data-agenda="A2"] button')].every(b => b.disabled)).toBe(
      true,
    );
    expect(world.runtime.answers.outbox.snapshot()).toHaveLength(1);
  });

  it('draws a form as a note to answer it with the CLI, and a got-it as its button', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { action: 'form' }), summary(3, { action: 'got-it' })] });
    world.agendas = {
      A2: openAgenda(2, { action: { type: 'form', fields: [{ id: 'x', type: 'text', label: 'X' }] } as never }),
      A3: openAgenda(3, { action: { type: 'got-it' } }),
    };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-agenda="A2"] [data-form-note]')?.textContent).toContain(
      'fy topic agenda answer A2',
    );
    expect(
      [...(root.querySelector('[data-agenda="A3"]') as HTMLElement).querySelectorAll('button')].map(
        b => b.getAttribute('aria-label') ?? b.querySelector('.fy-topic__answer-label')?.textContent ?? b.textContent,
      ),
    ).toEqual(['Later', 'Got it']);
  });

  it('draws the agenda with no buttons while it cannot be read', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelectorAll('[data-agenda="A2"] button').length).toBe(0);
  });
});

describe('Log', () => {
  it('says nothing has ended when nothing has', async () => {
    const root = await draw(topicWorld(), { tab: 'log' });
    expect(root.querySelector('[data-empty="log"]')).not.toBeNull();
  });

  it('lists the ended agendas newest first and pages the earlier ones', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: [summary(2, { state: 'answered', at: '2026-12-18T09:00:00.000Z' }), summary(3)],
      moreClosed: placeOf(2),
    });
    world.closed = {
      agendas: [summary(1, { state: 'dismissed', at: '2026-12-10T09:00:00.000Z' }), summary(2, { state: 'answered' })],
    };
    const root = await draw(world, { tab: 'log' });
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A2']);
    await click(root, { text: 'Earlier' });
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A2', 'A1']);
    expect(world.asked.find(each => each.route === 'GET /v1/agendas')?.init).toMatchObject({
      query: { topic: 'A1', state: 'closed', before: placeOf(2) },
    });
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
  });

  it('says so when the earlier agendas cannot be read, and lets the owner try again', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered' })], moreClosed: placeOf(2) });
    world.closed = { status: 500 };
    const root = await draw(world, { tab: 'log' });
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The earlier agendas could not be read.');
    world.closed = { agendas: [summary(1, { state: 'answered' })] };
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });
});

const probe =
  (name: string, drawn: Record<string, unknown>[]) =>
  (props: Record<string, unknown>): ReactNode => {
    drawn.push({ name, ...props });
    return <div data-probe={name} />;
  };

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

describe('Decisions in the board’s order (Work E16 fix 1)', () => {
  it('puts what frees the most first, says how many tasks it frees, and keeps the rest by urgency', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { urgency: 3 }), summary(3), summary(4)] });
    world.agendas = { A2: openAgenda(2), A3: openAgenda(3), A4: openAgenda(4) };
    world.ranking = ranked(['A4', 3], ['A3', 1]);
    const root = await draw(world, { tab: 'decisions' });
    expect(
      [...root.querySelectorAll('[data-decisions] > [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A4', 'A3', 'A2']);
    expect(root.querySelector('[data-agenda="A4"] [data-frees]')?.textContent).toBe('Answering this frees 3 tasks.');
    expect(root.querySelector('[data-agenda="A3"] [data-frees]')?.textContent).toBe('Answering this frees 1 task.');
    expect(root.querySelector('[data-agenda="A2"] [data-frees]')).toBeNull();
    expect(world.asked.find(each => each.route === 'GET /v1/board/work/decisions')?.init).toMatchObject({
      query: { topic: 'A1' },
    });
  });

  it('orders by urgency when the machine has no board, or the board answers something else', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2), summary(3, { urgency: 3 })] });
    world.agendas = { A2: openAgenda(2), A3: openAgenda(3) };
    const order = async () =>
      [...(await draw(world, { tab: 'decisions' })).querySelectorAll('[data-decisions] > [data-agenda]')].map(each =>
        each.getAttribute('data-agenda'),
      );
    expect(await order()).toEqual(['A3', 'A2']);
    await mounted?.unmount();
    world.ranking = { decisions: 'nope' };
    expect(await order()).toEqual(['A3', 'A2']);
    await mounted?.unmount();
    world.ranking = { decisions: [{ key: 'x', kind: 'decision', ask: null, blocked: [], frees: ['F1'], weight: 1 }] };
    expect(await order()).toEqual(['A3', 'A2']);
  });

  it('says there may be more open, and never counts a cut list as the whole', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: Array.from({ length: 50 }, (_, n) => summary(n + 2)) });
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-more-open]')?.textContent).toContain('More agendas are open');
  });

  it('says it with nothing waiting too (fifty open agendas, all asleep)', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: Array.from({ length: 50 }, (_, n) => summary(n + 2, { waiting: 'snoozed' })) });
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-empty="decisions"]')).not.toBeNull();
    expect(root.querySelector('[data-more-open]')).not.toBeNull();
  });
});

describe('what the Decisions panel says of the open items it was not given', () => {
  const draw = async (more: 'reading' | 'cut') => {
    const Panel = createTopicDecisionsPanel(topicWorld().runtime) as unknown as (
      props: Record<string, unknown>,
    ) => ReactNode;
    mounted = await mountShell(<Panel agendas={[]} more={more} onAnswered={() => undefined} stamp="s" topic="A1" />);
    return mounted.container as HTMLElement;
  };

  it('says it is reading the rest, and not that nothing waits', async () => {
    const root = await draw('reading');
    expect(root.querySelector('[data-more-open="reading"]')?.textContent).toContain('Reading the rest');
    expect(root.querySelector('[data-empty="decisions"]')).toBeNull();
  });

  it('says answering these shows the rest, when it could not read them all', async () => {
    const root = await draw('cut');
    expect(root.querySelector('[data-more-open="cut"]')?.textContent).toContain('answer these and the rest will show');
  });
});

describe('Log with the watches’ checks', () => {
  const checksOf = (drawn: Record<string, unknown>[]) => ({
    'agenda.topic-checks': [{ plugin: 'loops', id: 'topic-checks', view: probe('checks', drawn) }],
  });

  it('shows the checks line under the ended agendas, and under the empty words', async () => {
    const drawn: Record<string, unknown>[] = [];
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered' })] });
    mounted = await mountShell(
      <TopicPage
        now={NOW}
        onBack={() => undefined}
        panels={checksOf(drawn)}
        runtime={world.runtime}
        tab="log"
        topic="A1"
      />,
    );
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-log] [data-slot="agenda.topic-checks"] [data-probe="checks"]')).not.toBeNull();
    await mounted.unmount();
    world.topic = topicRead({ agendas: [] });
    mounted = await mountShell(
      <TopicPage
        now={NOW}
        onBack={() => undefined}
        panels={checksOf(drawn)}
        runtime={world.runtime}
        tab="log"
        topic="A1"
      />,
    );
    const empty = mounted.container as HTMLElement;
    expect(empty.querySelector('[data-empty="log"]')).not.toBeNull();
    expect(empty.querySelector('[data-slot="agenda.topic-checks"] [data-probe="checks"]')).not.toBeNull();
  });

  it('draws nothing extra when no plugin fills the slot', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered' })] });
    const root = await draw(world, { tab: 'log' });
    expect(root.querySelector('[data-slot="agenda.topic-checks"]')).toBeNull();
  });
});

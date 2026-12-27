/**
 * A DECISIONS ROW OF AN ITEM (plan 5): drawn by the item's TYPE. A to-do, a form and a long form are read and answered on their own page, so the
 * row shows what is needed and a way there, and offers no Got it or Later that could close one unseen; a part the item leaves out is not
 * drawn; an agenda with no page keeps its row exactly as it was.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../support/app/topic-page-host.tsx';
import { mountShell } from '../../../support/app/agenda-mount.tsx';
import { openAgenda, summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const draw = async (page: unknown, action: 'form' | 'got-it' = 'form'): Promise<HTMLElement> => {
  const world = topicWorld();
  world.topic = topicRead({ agendas: [summary(2, { action })] });
  const open = openAgenda(2, {
    action:
      action === 'form'
        ? {
            type: 'form',
            fields: [{ id: 'steps', type: 'many', label: 'Chores', options: [{ label: 'A' }, { label: 'B' }] }],
          }
        : { type: 'got-it' },
    ...(page === undefined ? {} : { page }),
  } as never);
  world.agendas = { A2: open };
  mounted = await mountShell(
    <TopicPage
      now={Date.parse('2026-12-20T12:00:00.000Z')}
      onBack={() => undefined}
      runtime={world.runtime}
      tab="decisions"
      topic="A1"
    />,
  );
  return mounted.container as HTMLElement;
};
const row = (root: HTMLElement): HTMLElement => root.querySelector('[data-agenda="A2"]') as HTMLElement;
const words = (root: HTMLElement): string[] =>
  [...row(root).querySelectorAll('button')].map(
    each =>
      each.getAttribute('aria-label') ??
      each.querySelector('.fy-topic__answer-label')?.textContent ??
      each.textContent ??
      '',
  );

describe('the row of an item in a topic', () => {
  it('a to-do shows what is needed, no Got it or Later, and a way to its page', async () => {
    const root = await draw({
      type: 'todo',
      need: 'Do both chores today.',
      leftOut: [],
      tabs: [],
      steps: [{ id: 'a', text: 'A' }],
      ticks: { round: 1, done: {} },
    });
    expect(row(root).textContent).toContain('Do both chores today.');
    expect(words(root)).toEqual([]);
    expect(row(root).querySelector('[data-form-note]')?.textContent).toContain('This is a to-do');
    expect(row(root).querySelector('[data-open-form]')).not.toBeNull();
  });

  it('a one-step to-do (a got-it round) is not closable from the row either', async () => {
    const root = await draw(
      {
        type: 'todo',
        need: 'Restart the laptop.',
        leftOut: [],
        tabs: [],
        steps: [{ id: 'a', text: 'Restart' }],
        ticks: { round: 1, done: {} },
      },
      'got-it',
    );
    expect(words(root)).toEqual([]);
    expect(row(root).textContent).toContain('Restart the laptop.');
  });

  it('a long form says it is answered on its page, in the words of a form', async () => {
    const root = await draw({
      type: 'long-form',
      need: 'Answer what you like.',
      leftOut: [],
      tabs: [],
      sections: [{ id: 'a', title: 'A', body: '' }],
      ticks: { round: 1, done: {} },
    });
    expect(row(root).querySelector('[data-form-note]')?.textContent).toContain(
      'This one is a form: answer it on its page.',
    );
  });

  it('draws no where for an item that leaves it out, and none of need when need is left out', async () => {
    const root = await draw({
      type: 'todo',
      need: undefined,
      leftOut: ['where', 'need'],
      tabs: [],
      steps: [{ id: 'a', text: 'A' }],
      ticks: { round: 1, done: {} },
    });
    expect(row(root).textContent).not.toContain('Where we are on 2.');
  });

  it('an agenda with no page keeps its row exactly: the recommendation and its buttons', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    mounted = await mountShell(
      <TopicPage
        now={Date.parse('2026-12-20T12:00:00.000Z')}
        onBack={() => undefined}
        runtime={world.runtime}
        tab="decisions"
        topic="A1"
      />,
    );
    const root = mounted.container as HTMLElement;
    expect(words(root)).toEqual(['Later', 'Yes', 'No']);
    expect(row(root).querySelector('[data-form-note]')).toBeNull();
    expect(row(root).textContent).toContain('Where we are on 2.');
  });
});

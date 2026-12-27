/**
 * "SAID BEFORE, 3": one quiet closed line for the answered earlier rounds of an item's thread; a press opens each as its own answer card, in place.
 * Made-up words only.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { earlierRounds, SaidBefore } from '../../../app/features/agenda/said-before.tsx';
import { mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = '2026-12-26T20:00:00.000Z';
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'merge', label: 'Merge it' },
    { id: 'wait', label: 'Not now' },
  ],
  recommended: 'merge',
  why: 'Green.',
};
const answered = (choice: string) => ({
  action: CHOICE,
  after: 'x',
  reply: { at: AT, by: 'host', answer: { effect: 'choose', choice } },
});
const thread = (rounds: readonly unknown[], over: object = {}) =>
  ({ id: 'A9', action: CHOICE, agenda: { rounds }, ...over }) as never;

describe('Said before', () => {
  it('counts the answered earlier rounds only, never the round on the page', () => {
    const open = { action: CHOICE, after: 'x' };
    expect(earlierRounds(thread([open]))).toHaveLength(0);
    expect(earlierRounds(thread([answered('wait'), open]))).toHaveLength(1);
    expect(
      earlierRounds(thread([answered('wait'), { action: CHOICE, after: 'x' }, answered('merge'), open])),
    ).toHaveLength(2);
  });

  it('does not count a round he put away, and keeps every answer when the whole item was dismissed or withdrawn later', async () => {
    const open = { action: CHOICE, after: 'x' };
    const away = { action: CHOICE, after: 'x', reply: { at: AT, by: 'host', answer: { effect: 'dismiss' } } };
    expect(earlierRounds(thread([away, answered('wait'), open]))).toHaveLength(1);
    mounted = await mountShell(
      <SaidBefore
        names={new Map()}
        round={thread([answered('wait'), answered('wait'), answered('merge'), open], {
          closedAs: 'dismissed',
          state: 'dismissed',
        })}
      />,
    );
    const root = mounted.container;
    (root.querySelector('[data-said-before-toggle]') as HTMLButtonElement).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const given = [...root.querySelectorAll('[data-said-before-list] [data-ask-part="yours"]')].map(card => [
      card.querySelector('h2')?.textContent,
      card.querySelector('[data-ask-given-line]')?.textContent,
    ]);
    expect(given).toEqual([
      ['Your answer', 'Not now'],
      ['Your answer', 'Not now'],
      ['Your answer', 'Merge it'],
    ]);
  });

  it('draws nothing for an item with no earlier answer', async () => {
    mounted = await mountShell(<SaidBefore names={new Map()} round={thread([{ action: CHOICE, after: 'x' }])} />);
    expect(mounted.container.querySelector('[data-said-before]')).toBeNull();
  });

  it('stands closed with its count, and a press opens each earlier answer in place', async () => {
    const open = { action: CHOICE, after: 'x' };
    mounted = await mountShell(
      <SaidBefore names={new Map()} round={thread([answered('wait'), answered('wait'), answered('merge'), open])} />,
    );
    const root = mounted.container;
    const scrolled: Element[] = [];
    (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const toggle = root.querySelector('[data-said-before-toggle]') as HTMLButtonElement;
    expect(toggle.textContent).toBe('Said before, 3');
    expect(scrolled, 'nothing scrolls while it is shut').toHaveLength(0);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-said-before-list]')).toBeNull();
    toggle.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const list = root.querySelector('[data-said-before-list]') as HTMLElement;
    const given = [...list.querySelectorAll('[data-ask-part="yours"]')].map(
      card => card.querySelector('[data-ask-given-line]')?.textContent,
    );
    expect(given).toEqual(['Not now', 'Not now', 'Merge it']);
    // The press is seen to have done something: the first answer is scrolled into view.
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]?.getAttribute('data-ask-part')).toBe('yours');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });
});

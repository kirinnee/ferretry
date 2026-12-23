/**
 * SORT QUICKLY, in the page and in the deck (docs/agenda.md): an answer on a swipeable card goes into the undo window; nothing reaches
 * the machine while it waits; Undo sends none; X sends the waiting one exactly once; two presses in one frame are one answer; a card
 * that may not be swiped sends at once.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import type { AskDeckSeam } from '../../../../app/features/deck/deck-seam.ts';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { swipeKind } from '../../../../app/features/deck/swipe-rules.ts';
import { createUndoHold, type HeldAnswer } from '../../../../app/features/deck/undo-hold.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const posts = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route.startsWith('POST '));

/** A ferret's plain choice: the kind that may be swiped. */
const choice = (n: number, over: Parameters<typeof full>[1] = {}) =>
  full(n, { type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }], ...over });

const worldOf = (...asks: ReturnType<typeof full>[]) => {
  const world = askWorld();
  for (const each of asks) world.daemon.asks[each.id] = each;
  return tableOf(world);
};

const seamOf = (hold: (id: string, held: HeldAnswer) => void = () => undefined) => {
  const reported: { id: string; kind: string }[] = [];
  const events: string[] = [];
  const seam: AskDeckSeam = {
    facts: (id, facts) => void reported.push({ id, kind: swipeKind(facts) }),
    handle: { current: null },
    where: 'Home server',
    hold,
    flush: () => void events.push('flush'),
    onSending: () => void events.push('sending'),
    onSent: () => void events.push('sent'),
    onRefused: () => void events.push('refused'),
  };
  return { seam, reported, events };
};

describe('an ask page that is a deck card', () => {
  it('holds an answer instead of sending it, and sends it once when the deck says so', async () => {
    const table = worldOf(choice(1));
    const held: HeldAnswer[] = [];
    const { seam, reported } = seamOf((_id, answer) => void held.push(answer));
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(reported.at(-1)).toEqual({ id: 'A1', kind: 'options' });
    await click(mounted.container, '[data-answer="choice-0"]');
    expect(posts(table)).toHaveLength(0);
    expect(held).toHaveLength(1);
    expect(held[0]?.sentence).toBe('Sent: Home server');
    await held[0]?.send(() => undefined);
    expect(posts(table)).toHaveLength(1);
  });

  it('takes two presses in the same frame as one answer, and Undo still sends none', async () => {
    const table = worldOf(choice(1));
    const window = createUndoHold();
    const { seam } = seamOf((_id, answer) => window.hold(answer));
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    const first = mounted.container.querySelector<HTMLElement>('[data-answer="choice-0"]');
    // Two presses before React draws again: the first holds, the second is nothing.
    await interact(() => {
      first?.click();
      first?.click();
    });
    await spin();
    expect(posts(table)).toHaveLength(0);
    expect(window.undo()).toBe(true);
    await spin();
    expect(posts(table)).toHaveLength(0);
  });

  it('shows the arrow of each swipeable answer on its button', async () => {
    const table = worldOf(choice(1));
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    const arrows = [...mounted.container.querySelectorAll('.fy-ask-choice__arrow')].map(each => each.textContent);
    expect(arrows).toEqual(['←', '→']);
  });

  it('is never swipeable for a permission, however it was raised, and its button sends at once', async () => {
    const table = worldOf(full(1, { type: 'permission' }));
    const { seam, reported, events } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(reported.at(-1)).toEqual({ id: 'A1', kind: 'none' });
    await click(mounted.container, { text: 'Approve' });
    expect(posts(table)).toHaveLength(1);
    // The held one (if any) goes first, the card stays until the machine has it, then the deck moves on.
    expect(events).toEqual(['flush', 'sending', 'sent']);
  });

  it('is not swipeable for an ask the machine could not refuse if it changed (no version on the answer)', async () => {
    const table = worldOf(choice(1, { from: undefined, about: { kind: 'machine' } }));
    const { seam, reported } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(reported.at(-1)?.kind).toBe('none');
  });
});

describe('the deck', () => {
  const open = async (table: ReturnType<typeof tableOf>, onClose: () => void = () => {}) => {
    const rows = [row(1), row(2)];
    mounted = await mountShell(
      <Deck onClose={onClose} place="Inbox" rows={rows} runtime={table.runtime} start={rows} />,
    );
    await spin();
    return mounted.container;
  };
  const count = (root: ParentNode) => root.querySelector('[data-deck-count]')?.textContent;

  it('shows one card at a time, "1 of 2", and the card is the ask page', async () => {
    const root = await open(worldOf(choice(1), choice(2)));
    expect(count(root)).toBe('1 of 2');
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
  });

  it('holds a pressed answer, moves on, and Undo brings the card back with nothing sent', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await click(root, '[data-answer="choice-0"]');
    expect(count(root)).toBe('2 of 2');
    expect(root.querySelector('[data-deck-undo]')?.textContent).toContain('Sent: ');
    expect(posts(table)).toHaveLength(0);
    await click(root, '[data-deck-undo-button]');
    expect(count(root)).toBe('1 of 2');
    expect(posts(table)).toHaveLength(0);
  });

  it('sends the waiting answer exactly once when X leaves the deck', async () => {
    const table = worldOf(choice(1), choice(2));
    let closed = 0;
    const root = await open(table, () => {
      closed += 1;
    });
    await click(root, '[data-answer="choice-0"]');
    expect(posts(table)).toHaveLength(0);
    await click(root, '[data-ask-close]');
    expect(closed).toBe(1);
    expect(posts(table)).toHaveLength(1);
  });

  it('ends on "All sorted" with the way back', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await click(root, '[data-answer="choice-0"]');
    await click(root, '[data-answer="choice-0"]');
    expect(root.querySelector('[data-deck-done]')?.textContent).toContain('All sorted');
    expect([...root.querySelectorAll('button')].some(b => b.textContent === 'Back to Inbox')).toBe(true);
  });

  it('the own Skip of the page goes on to the next card and sends nothing', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await click(root, '[data-ask-skip]');
    expect(count(root)).toBe('2 of 2');
    expect(posts(table)).toHaveLength(0);
  });
});

/**
 * SORT QUICKLY, in the page and in the deck (docs/agenda.md): an answer on a swipeable card goes into the undo window and leaves
 * with its words; nothing reaches the machine while it waits; Undo sends none; X sends the waiting one exactly once; a card that may
 * not be swiped sends at once.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import type { AskDeckSeam } from '../../../../app/features/deck/deck-seam.ts';
import { swipeKind } from '../../../../app/features/deck/swipe-rules.ts';
import { createUndoHold, type HeldAnswer } from '../../../../app/features/deck/undo-hold.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { keepText, peekText } from '../../../../app/hooks/use-kept.ts';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const posts = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route.startsWith('POST '));

const worldOf = (...asks: ReturnType<typeof full>[]) => {
  const world = askWorld();
  for (const each of asks) world.daemon.asks[each.id] = each;
  return tableOf(world);
};

describe('an ask page that is a deck card', () => {
  const seamOf = () => {
    const held: HeldAnswer[] = [];
    const reported: { id: string; kind: string }[] = [];
    const seam: AskDeckSeam = {
      facts: (id, facts) => void reported.push({ id, kind: swipeKind(facts) }),
      handle: { current: null },
      where: 'Home server',
      hold: (_id, answer) => void held.push(answer),
      onSent: () => undefined,
    };
    return { seam, held, reported };
  };

  it('holds an answer instead of sending it, takes the words with it, and gives them back on Undo, a refusal and a doubt', async () => {
    const table = worldOf(full(1, { type: 'task' }));
    const key = `${table.runtime.connection.daemonId}/A1/words`;
    keepText(table.store, key, 'Use the blue one');
    const { seam, held, reported } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(reported.at(-1)).toEqual({ id: 'A1', kind: 'options' });
    await click(mounted.container, '[data-answer="done"]');
    expect(posts(table)).toHaveLength(0);
    expect(held).toHaveLength(1);
    expect(held[0]?.sentence).toBe('Sent: Home server');
    // The words left with the answer ...
    expect(peekText(table.store, key)).toBe('');
    // ... and come back on Undo, on a refusal and when nobody knows whether it arrived.
    for (const why of [{ why: 'undo' }, { why: 'refused', message: 'No.' }, { why: 'maybe' }] as const) {
      keepText(table.store, key, '');
      held[0]?.restore(why);
      expect(peekText(table.store, key), why.why).toBe('Use the blue one');
    }
    // Sending is the deck's act, once the window ends: one answer, to the machine's answer route.
    await held[0]?.send();
    expect(posts(table)).toHaveLength(1);
  });

  it('takes two presses in the same frame as one answer, and Undo still sends none', async () => {
    const table = worldOf(full(1, { type: 'task' }));
    const window = createUndoHold();
    const seam: AskDeckSeam = {
      facts: () => undefined,
      handle: { current: null },
      where: 'Home server',
      hold: (_id, answer) => window.hold(answer),
      onSent: () => undefined,
    };
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    const done = mounted.container.querySelector<HTMLElement>('[data-answer="done"]');
    // Two presses before React draws again: the first holds, the second is nothing.
    await interact(() => {
      done?.click();
      done?.click();
    });
    await spin();
    expect(posts(table)).toHaveLength(0);
    expect(window.undo()).toBe(true);
    await spin();
    expect(posts(table)).toHaveLength(0);
  });

  it('is never swipeable for a permission, however it was raised', async () => {
    const table = worldOf(full(1, { type: 'permission' }));
    const { seam, held, reported } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(reported.at(-1)).toEqual({ id: 'A1', kind: 'none' });
    await click(mounted.container, { text: 'Approve' });
    // A card that may not be swiped sends at once, as the page does.
    expect(held).toHaveLength(0);
    expect(posts(table)).toHaveLength(1);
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
    const root = await open(worldOf(full(1), full(2)));
    expect(count(root)).toBe('1 of 2');
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
  });

  it('holds a pressed answer, moves on, and Undo brings the card back with nothing sent', async () => {
    const table = worldOf(full(1), full(2));
    const root = await open(table);
    await click(root, '[data-answer="done"]');
    expect(count(root)).toBe('2 of 2');
    expect(root.querySelector('[data-deck-undo]')?.textContent).toContain('Sent: ');
    expect(posts(table)).toHaveLength(0);
    await click(root, '[data-deck-undo-button]');
    expect(count(root)).toBe('1 of 2');
    expect(posts(table)).toHaveLength(0);
  });

  it('sends the waiting answer exactly once when X leaves the deck', async () => {
    const table = worldOf(full(1), full(2));
    let closed = 0;
    const root = await open(table, () => {
      closed += 1;
    });
    await click(root, '[data-answer="done"]');
    expect(posts(table)).toHaveLength(0);
    await click(root, '[data-ask-close]');
    expect(closed).toBe(1);
    expect(posts(table)).toHaveLength(1);
  });

  it('ends on "All sorted" with the way back', async () => {
    const table = worldOf(full(1), full(2));
    const root = await open(table);
    await click(root, '[data-answer="done"]');
    await click(root, '[data-answer="done"]');
    expect(root.querySelector('[data-deck-done]')?.textContent).toContain('All sorted');
    expect([...root.querySelectorAll('button')].some(b => b.textContent === 'Back to Inbox')).toBe(true);
  });
});

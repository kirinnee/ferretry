/**
 * SORT QUICKLY, in the page and in the deck (docs/agenda.md): a swipe never answers. Skip sends nothing; Later is the page's own
 * snooze, sent at once, with Change and Undo; a pressed answer is sent at once and the card then leaves by itself.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import type { AskDeckSeam, LaterAct } from '../../../../app/features/deck/deck-seam.ts';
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

/** A ferret's plain choice. */
const choice = (n: number, over: Parameters<typeof full>[1] = {}) =>
  full(n, { type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }], ...over });

const worldOf = (...asks: ReturnType<typeof full>[]) => {
  const world = askWorld();
  for (const each of asks) world.daemon.asks[each.id] = each;
  return tableOf(world);
};

const seamOf = () => {
  const events: string[] = [];
  const seam: AskDeckSeam = {
    facts: () => undefined,
    later: { current: null },
    onSending: () => void events.push('sending'),
    onSent: (_id, label) => void events.push(`sent:${label ?? ''}`),
    onRefused: () => void events.push('refused'),
  };
  return { seam, events };
};

describe('an ask page that is a deck card', () => {
  it('sends a pressed answer at once and tells the deck, with the words of the answer', async () => {
    const table = worldOf(choice(1));
    const { seam, events } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    await click(mounted.container, '[data-answer="choice-0"]');
    expect(posts(table)).toHaveLength(1);
    expect(events).toEqual(['sending', 'sent:Blue']);
  });

  it("offers a Later for a plain choice, which is the page's own snooze, and takes it back on Undo", async () => {
    const table = worldOf(choice(1));
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    const later: LaterAct | null = seam.later.current;
    expect(later).not.toBeNull();
    await later?.('2099-01-01T09:00:00.000Z');
    expect(posts(table).map(each => (each.body as { action?: string }).action)).toEqual(['snooze']);
    await later?.(null);
    expect(posts(table).map(each => (each.body as { action?: string }).action)).toEqual(['snooze', 'unsnooze']);
  });

  it('offers no Later for a notice (it is read, never put off)', async () => {
    const table = worldOf(full(1, { type: 'notice' }));
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(seam.later.current).toBeNull();
  });

  it('draws every option the same size, one under the other, in the deck only', async () => {
    const table = worldOf(full(1, { type: 'yesno' }));
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(mounted.container.querySelector('[data-listed]')).not.toBeNull();
  });
});

describe('the deck', () => {
  const open = async (table: ReturnType<typeof tableOf>, onClose: () => void = () => {}) => {
    const rows = [row(1), row(2)];
    mounted = await mountShell(
      <Deck now={() => clock.at} onClose={onClose} place="Inbox" rows={rows} runtime={table.runtime} start={rows} />,
    );
    await spin();
    return mounted.container;
  };
  /** A new card ignores presses on its answers for half a second (the thumb that answered the last one). */
  const clock = { at: 1_000 };
  const settle = async () => {
    clock.at += 600;
  };
  const count = (root: ParentNode) => root.querySelector('[data-deck-count]')?.textContent;
  const key = async (root: ParentNode, name: string) => {
    const surface = root.querySelector<HTMLElement>('[data-deck]');
    await interact(() => {
      surface?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    });
    await spin();
  };
  const wide = () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('min-width'),
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
    return () => {
      window.matchMedia = before;
    };
  };

  it('shows one card at a time, "1 of 2", and the card is the ask page', async () => {
    const root = await open(worldOf(choice(1), choice(2)));
    expect(count(root)).toBe('1 of 2');
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
  });

  it('a pressed answer is sent at once and the card leaves by itself, with "With your ferret"', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(posts(table)).toHaveLength(1);
    expect(count(root)).toBe('2 of 2');
    expect(root.querySelector('[data-deck-sent]')?.textContent).toBe('With your ferret: Blue');
  });

  it("the page's own Skip goes on to the next card and sends nothing", async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await click(root, '[data-ask-skip]');
    expect(count(root)).toBe('2 of 2');
    expect(posts(table)).toHaveLength(0);
  });

  it('← is Skip: nothing sent, the next card', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowLeft');
      expect(count(root)).toBe('2 of 2');
      expect(posts(table)).toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('→ is Later at once, with "Back at … · Change · Undo", and Undo brings the card back', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(posts(table).map(each => (each.body as { action?: string }).action)).toEqual(['snooze']);
      expect(count(root)).toBe('2 of 2');
      expect(root.querySelector('[data-deck-later]')?.textContent).toContain('Back at');
      expect(root.querySelector('[data-deck-later]')?.textContent).toContain('tomorrow');
      await click(root, '[data-deck-undo-button]');
      await spin();
      expect(posts(table).map(each => (each.body as { action?: string }).action)).toEqual(['snooze', 'unsnooze']);
      expect(count(root)).toBe('1 of 2');
    } finally {
      restore();
    }
  });

  it('Change moves the time with exactly one new snooze', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      await click(root, '[data-deck-change]');
      const hour = [...root.querySelectorAll('[data-deck-change-row] button')].find(b => b.textContent === '1 hour');
      await interact(() => (hour as HTMLElement).click());
      await spin();
      expect(posts(table).map(each => (each.body as { action?: string }).action)).toEqual(['snooze', 'snooze']);
    } finally {
      restore();
    }
  });

  it('a Later that is still on its way keeps the card and shows no bar; Undo and Change come after the yes', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      let release: (() => void) | undefined;
      table.runtime.answers.give = () =>
        new Promise(resolve => {
          release = () => resolve('sent');
        });
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(count(root)).toBe('1 of 2');
      expect(root.querySelector('[data-deck-later]')).toBeNull();
      await interact(() => release?.());
      await spin();
      expect(count(root)).toBe('2 of 2');
      expect(root.querySelector('[data-deck-later]')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it("a refused first Later brings the item back with the machine's words, and leaves no Undo", async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      table.world.daemon.answer = { status: 409, message: 'It moved.' };
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(count(root)).toBe('1 of 2');
      expect(root.querySelector('[data-deck-later]')).toBeNull();
      expect(root.querySelector('[data-deck-notice]')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it('→ where Later cannot be says "Only Skip here" and sends nothing', async () => {
    const restore = wide();
    try {
      const table = worldOf(full(1, { type: 'notice' }), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(root.querySelector('[data-deck-notice]')?.textContent).toBe('Only Skip here');
      expect(count(root)).toBe('1 of 2');
      expect(posts(table)).toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('ignores a press on the answers of a card that has just come', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await click(root, '[data-answer="choice-0"]');
    expect(posts(table)).toHaveLength(0);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    expect(posts(table)).toHaveLength(1);
  });

  it('ends on "All sorted" with the way back', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(root.querySelector('[data-deck-done]')?.textContent).toContain('All sorted');
    expect([...root.querySelectorAll('button')].some(b => b.textContent === 'Back to Inbox')).toBe(true);
  });
});

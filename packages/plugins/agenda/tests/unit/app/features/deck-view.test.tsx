/**
 * SORT QUICKLY, in the page and in the deck (docs/agenda.md): a swipe never answers. Skip sends nothing; Later is the page's own
 * snooze, with Change and Undo; a pressed answer goes out at once and the card then leaves by itself. ONE ACT AT A TIME.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { CHANGED } from '../../../../app/features/deck/deck-words.ts';
import {
  resetSortPreferencesStore,
  SORT_PREFERENCES_SLOT,
  sortPreferencesStore,
} from '../../../../app/lib/sort-preferences.ts';
import type { AskDeckSeam, DeckFact } from '../../../../app/features/deck/deck-seam.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

/** Skip is in the "…" menu on top of the page. */
const skipFrom = async (root: ParentNode): Promise<void> => {
  await click(root, '[data-ask-more]');
  await click(document.body, { text: 'Skip' });
};

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  globalThis.localStorage?.removeItem(SORT_PREFERENCES_SLOT);
  resetSortPreferencesStore();
  await mounted?.unmount();
  mounted = null;
});

const posts = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route.startsWith('POST '));
const actions = (table: ReturnType<typeof tableOf>) =>
  posts(table).map(each => (each.body as { action?: string }).action);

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
  const facts: { current: DeckFact | null } = { current: null };
  const seam: AskDeckSeam = {
    facts: fact => {
      facts.current = fact;
    },
    onSending: () => {
      events.push('sending');
      return true;
    },
    onSent: (_id, sent) =>
      void events.push(`sent:${sent === undefined ? '' : sent.sent === 'choice' ? sent.label : sent.sent}`),
    onRefused: () => void events.push('refused'),
    onUnknown: () => void events.push('unknown'),
  };
  return { seam, events, facts };
};

/** A device that keeps nothing: an answer waits for the machine, and the test lets it go. */
const slow = (table: ReturnType<typeof tableOf>) => {
  const gate: { release: (outcome: 'sent' | 'maybe') => void } = { release: () => undefined };
  table.runtime.answers.post = async () => ({
    kept: false,
    outcome: new Promise(resolve => {
      gate.release = resolve;
    }),
  });
  return gate;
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

  it("offers one fact (id, version, Later) and a Later that is the page's own snooze, with Undo as an unsnooze", async () => {
    const table = worldOf(choice(1));
    const { seam, facts } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(facts.current?.id).toBe('A1');
    expect(facts.current?.version).not.toBe('');
    const later = facts.current?.later ?? null;
    expect(later).not.toBeNull();
    await later?.('2099-01-01T09:00:00.000Z');
    await (await later?.(null))?.outcome;
    expect(actions(table)).toEqual(['snooze', 'unsnooze']);
  });

  it('offers no Later for a notice (it is read, never put off)', async () => {
    const table = worldOf(full(1, { type: 'notice' }));
    const { seam, facts } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(facts.current?.later).toBeNull();
  });

  it('draws every option the same size, with no filled pick, in the deck too', async () => {
    const table = worldOf(full(1, { type: 'yesno' }));
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(mounted.container.querySelectorAll('.fy-ask-choice')).toHaveLength(2);
    expect(mounted.container.querySelector('[data-primary]')).toBeNull();
  });

  it('draws a yes that cannot be taken back as a danger where the answers stand in the item, and its no as every option', async () => {
    const table = worldOf(
      choice(1, {
        raisedBy: 'daemon',
        raiser: 'git-accounts',
        raiseKey: 'gh-ask:final:1',
        options: [{ label: 'Allow once' }, { label: 'No' }],
      }),
    );
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    const drawn = [...mounted.container.querySelectorAll<HTMLElement>('.fy-ask-choice')];
    // A plain secondary button carries no variant.
    expect(drawn.map(each => each.dataset.variant)).toEqual(['destructive', undefined]);
    // Here too the yes waits for the end of its text, and the way there is said; the no does not wait.
    expect(drawn.map(each => (each as HTMLButtonElement).disabled)).toEqual([true, false]);
    expect(mounted.container.querySelector('[data-read-first]')?.textContent).toBe('Read to the end first');
  });

  it("has no Later menu of its own in a deck: the deck's one Later is the only way", async () => {
    const table = worldOf(choice(1));
    const { seam } = seamOf();
    mounted = await mountShell(<AskPage ask="A1" deck={seam} onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(mounted.container.textContent).not.toContain('Tomorrow');
  });
});

describe('the deck', () => {
  /** The half-second a new card is inert: a test fires it by hand, so no real wait is armed. */
  const timers: (() => void)[] = [];
  const after = (_ms: number, fn: () => void) => {
    timers.push(fn);
    return () => undefined;
  };
  const settle = async () => {
    await interact(() => {
      for (const fire of timers.splice(0)) fire();
    });
  };
  const open = async (table: ReturnType<typeof tableOf>, onClose: () => void = () => {}, still = false) => {
    timers.length = 0;
    const rows = [row(1), row(2)];
    mounted = await mountShell(
      <Deck after={after} onClose={onClose} place="Inbox" rows={rows} runtime={table.runtime} start={rows} />,
    );
    await spin();
    // The card is new for half a second; unless a test looks at that, it is let go of first.
    if (!still) await settle();
    return mounted.container;
  };
  const count = (root: ParentNode) => root.querySelector('.fy-ask-head [data-deck-count] .sr-only')?.textContent;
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

  /** A finger: `(pointer: coarse)` is true. */
  const touch = () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('coarse'),
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
    return () => {
      window.matchMedia = before;
    };
  };

  it('with a mouse a card cannot be swiped: mode Swipe shows Skip and Later in the header, the arrow keys in their titles', async () => {
    const root = await open(worldOf(choice(1), choice(2)));
    expect(root.querySelector('[data-deck-skip-button]')?.getAttribute('title')).toBe('Skip (Left arrow)');
    expect(root.querySelector('[data-ask-later]')?.getAttribute('title')).toBe('Later (Right arrow)');
  });

  it('with a finger, mode Swipe has no Skip button and no line that explains the swipe: the clock and "…" stand in the head', async () => {
    const restore = touch();
    try {
      const root = await open(worldOf(choice(1), choice(2)));
      expect(root.textContent).not.toContain('Swipe');
      expect(root.querySelector('.fy-ask-head [data-ask-later]')).not.toBeNull();
      expect(root.querySelector('.fy-ask-head [data-ask-more]')).not.toBeNull();
      expect(root.querySelector('[data-deck-skip-button]')).toBeNull();
    } finally {
      restore();
    }
  });

  it('pulling shows one word in a pill, and none where this card cannot take a Later, in either direction', async () => {
    for (const side of ['left', 'right'] as const) {
      sortPreferencesStore().set(side === 'left' ? { left: 'later', right: 'skip' } : { left: 'skip', right: 'later' });
      const root = await open(worldOf(full(1, { type: 'notice' }), choice(2)));
      const stage = root.querySelector<HTMLElement>('[data-deck-stage]');
      if (stage === null) throw new Error('no stage');
      const touchAt = (type: string, x: number) =>
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          pointerType: 'touch',
          pointerId: 1,
          clientX: x,
          clientY: 200,
          isPrimary: true,
          button: 0,
        });
      await interact(() => {
        stage.dispatchEvent(touchAt('pointerdown', 200));
      });
      await interact(() => {
        stage.dispatchEvent(touchAt('pointermove', side === 'left' ? 140 : 260));
      });
      expect(root.querySelector('.fy-deck__pill'), 'a Later that cannot be').toBeNull();
      await interact(() => {
        stage.dispatchEvent(touchAt('pointermove', side === 'left' ? 260 : 140));
      });
      const pill = root.querySelector('.fy-deck__pill');
      expect(pill?.textContent).toBe('Skip');
      expect(pill?.querySelector('svg')).not.toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('a mouse on a card without a Later: Skip names its arrow, nothing names a key that does nothing', async () => {
    const root = await open(worldOf(full(1, { type: 'notice' }), choice(2)));
    expect(root.querySelector('[data-deck-skip-button]')?.getAttribute('title')).toBe('Skip (Left arrow)');
    expect(root.querySelector('[data-ask-later]')).toBeNull();
  });

  it('in the sheet of the Agenda, which is a dialog, the arrow keys and a swipe work on every card, not only the first', async () => {
    const restore = wide();
    try {
      const root = await open(worldOf(choice(1), choice(2)));
      root.setAttribute('role', 'dialog');
      await key(root, 'ArrowLeft');
      await settle();
      expect(count(root)).toBe('2 of 2');
      // The new card has the focus, and it stands in the dialog: that is not a field somebody types in.
      expect(root.contains(document.activeElement)).toBe(true);
      const stage = root.querySelector<HTMLElement>('[data-deck-stage]');
      const at = (type: string, x: number) =>
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          pointerType: 'touch',
          pointerId: 1,
          clientX: x,
          clientY: 200,
        });
      await interact(() => void stage?.dispatchEvent(at('pointerdown', 200)));
      await interact(() => void stage?.dispatchEvent(at('pointermove', 140)));
      expect(root.querySelector('.fy-deck__pill')?.textContent).toBe('Skip');
      await interact(() => void stage?.dispatchEvent(at('pointermove', 260)));
      expect(root.querySelector('.fy-deck__pill')?.textContent, 'one word, no time').toBe('Later');
      await interact(() => void stage?.dispatchEvent(at('pointercancel', 140)));
      root.removeAttribute('role');
    } finally {
      restore();
    }
  });

  it('a question whose yes gives a right (a merge, a gh command) is never answered by a swipe or a key, only by its button', async () => {
    for (const over of [
      { raiseKey: 'merge-press:1', options: [{ label: 'Merge' }, { label: 'No' }] },
      { raiseKey: 'gh-ask:1', options: [{ label: 'Allow once' }, { label: 'No' }] },
      { raiseKey: 'gh-ask:final:1', options: [{ label: 'Allow once' }, { label: 'No' }] },
    ]) {
      const answered = (table: ReturnType<typeof tableOf>) =>
        posts(table).filter(
          each => !each.route.includes('snooze') && (each.body as { action?: string }).action !== 'snooze',
        );
      const asked = (n: number) => choice(n, { ...over, raisedBy: 'daemon', raiser: 'git-accounts' });
      const restore = wide();
      try {
        for (const name of ['ArrowLeft', 'ArrowRight', 'Enter', ' ', 'y', 'a', '1', 'ArrowUp', 'ArrowDown']) {
          const table = worldOf(asked(1), asked(2));
          const root = await open(table);
          await key(root, name);
          await settle();
          // Where the focus stands when the card arrives: a key there is no press of an answer either.
          expect(
            (document.activeElement as HTMLElement | null)?.dataset.answer,
            `${over.raiseKey} ${name}`,
          ).toBeUndefined();
          expect(answered(table), `${over.raiseKey} ${name}`).toEqual([]);
          await mounted?.unmount();
          mounted = null;
        }
      } finally {
        restore();
      }
      for (const to of [-600, 900]) {
        const table = worldOf(asked(1), asked(2));
        const root = await open(table);
        const stage = root.querySelector<HTMLElement>('[data-deck-stage]');
        for (const [type, x] of [
          ['pointerdown', 200],
          ['pointermove', 200 + to / 10],
          ['pointermove', to],
          ['pointerup', to],
        ] as const)
          await interact(
            () =>
              void stage?.dispatchEvent(
                Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
                  pointerType: 'touch',
                  pointerId: 1,
                  clientX: x,
                  clientY: 200,
                }),
              ),
          );
        await spin();
        await settle();
        expect(answered(table), `${over.raiseKey} swiped to ${to}`).toEqual([]);
        await mounted?.unmount();
        mounted = null;
      }
    }
  });

  it('in that sheet a menu over the item keeps the arrow keys, and Escape on "All sorted" closes the deck alone', async () => {
    const restore = wide();
    try {
      let closed = 0;
      const root = await open(worldOf(choice(1), choice(2)), () => {
        closed += 1;
      });
      root.setAttribute('role', 'dialog');
      await click(root, '[data-ask-more]');
      await key(root, 'ArrowLeft');
      expect(count(root), 'the menu is open: its keys').toBe('1 of 2');
      await click(document.body, { text: 'Skip' });
      await settle();
      await key(root, 'ArrowLeft');
      expect(root.querySelector('[data-deck-done]')).not.toBeNull();
      const pressed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await interact(() => void root.querySelector('[data-deck]')?.dispatchEvent(pressed));
      expect(closed).toBe(1);
      // Used up here: the sheet around it leaves such an Escape alone, so the Agenda stays open.
      expect(pressed.defaultPrevented).toBe(true);
      root.removeAttribute('role');
    } finally {
      restore();
    }
  });

  it('shows one card at a time, "1 of 2", and the card is the ask page', async () => {
    const root = await open(worldOf(choice(1), choice(2)));
    expect(count(root)).toBe('1 of 2');
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
  });

  it('a new card is inert for half a second, whole, and then takes the touch', async () => {
    const root = await open(worldOf(choice(1), choice(2)), () => {}, true);
    expect(root.querySelector('.fy-ask-parts')?.hasAttribute('inert')).toBe(true);
    await settle();
    expect(root.querySelector('.fy-ask-parts')?.hasAttribute('inert')).toBe(false);
  });

  it('a pressed answer is sent at once and the card leaves by itself, with "Answered"', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(posts(table)).toHaveLength(1);
    expect(count(root)).toBe('2 of 2');
    expect(root.querySelector('[data-deck-sent] > span')?.textContent).toBe('Answered: Blue');
  });

  it('ONE ACT AT A TIME where nothing is kept here: while a pressed answer is on its way Skip and the arrows do nothing, and the card stays', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const gate = slow(table);
      const root = await open(table);
      await settle();
      await click(root, '[data-answer="choice-0"]');
      await key(root, 'ArrowLeft');
      await key(root, 'ArrowRight');
      await skipFrom(root);
      expect(count(root)).toBe('1 of 2');
      await interact(() => gate.release('sent'));
      await spin();
      expect(count(root)).toBe('2 of 2');
    } finally {
      restore();
    }
  });

  it('does not wait for the machine: the card leaves on the press, and a refused one comes again at the end with the reason', async () => {
    const table = worldOf(choice(1), choice(2));
    const call = table.runtime.client.call;
    const gate: { refuse: () => void } = { refuse: () => undefined };
    table.runtime.client.call = (async (route: string, init: never) =>
      route.startsWith('POST ')
        ? await new Promise((_resolve, reject) => {
            gate.refuse = () => reject(Object.assign(new Error('It moved.'), { status: 409, code: 'ask_changed' }));
          })
        : await call.call(table.runtime.client, route, init)) as never;
    const root = await open(table);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A2');
    expect(root.querySelector('[data-deck-sent] > span')?.textContent).toBe('Answered: Blue');
    await interact(() => gate.refuse());
    await spin();
    // The card under the thumb stays; the refused one is behind it.
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A2');
    expect(root.querySelector('[data-deck-notice]')?.textContent).toBe(
      'Your answer to “Ask 1” did not count: this changed in the meantime. Look at it again. It comes again at the end.',
    );
    await settle();
    await skipFrom(root);
    expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
    expect(root.querySelector('[data-ask-refused]')?.textContent).toContain('this changed in the meantime');
  });

  it('while a Later is on its way a pressed answer sends nothing (one act at a time)', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const gate = slow(table);
      const root = await open(table);
      await settle();
      await key(root, 'ArrowRight');
      await click(root, '[data-answer="choice-0"]');
      expect(count(root)).toBe('1 of 2');
      expect(root.querySelector('.fy-ask-parts')?.hasAttribute('inert')).toBe(true);
      await interact(() => gate.release('sent'));
      await spin();
      expect(count(root)).toBe('2 of 2');
    } finally {
      restore();
    }
  });

  it('where this device keeps nothing a refused answer keeps the card, and Skip works once the lock is open', async () => {
    const table = worldOf(choice(1), choice(2));
    table.runtime.answers.post = async () => ({ kept: false, outcome: Promise.reject(new Error('It moved.')) });
    const root = await open(table);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(count(root)).toBe('1 of 2');
    await skipFrom(root);
    expect(count(root)).toBe('2 of 2');
  });

  it("the page's own Skip goes on to the next card and sends nothing", async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await skipFrom(root);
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

  it('a NOTICE in a deck in menu mode can still be skipped from its "…" (only its own page has no Skip)', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ show: 'menu' });
      const table = worldOf(full(1, { type: 'notice' }), choice(2));
      const root = await open(table);
      await skipFrom(root);
      expect(count(root)).toBe('2 of 2');
      expect(posts(table)).toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('show = swipe with a mouse: arrows work, and Skip and Later are both in the header (a card cannot be swiped there)', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ show: 'swipe' });
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      expect(root.querySelector('[data-deck-skip-button]')).not.toBeNull();
      expect(root.querySelector('[data-ask-later]')).not.toBeNull();
      await key(root, 'ArrowLeft');
      expect(count(root)).toBe('2 of 2');
    } finally {
      restore();
    }
  });

  it('show = menu: no swiping and no Skip button; the clock and Later are in the card\u2019s "\u2026" and goes through the deck', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ show: 'menu' });
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowLeft');
      await key(root, 'ArrowRight');
      expect(count(root)).toBe('1 of 2');
      expect(posts(table)).toHaveLength(0);
      expect(root.querySelectorAll('[data-ask-later]')).toHaveLength(1);
      expect(root.querySelector('[data-deck-skip-button]')).toBeNull();
      await click(root, '[data-ask-more]');
      await click(document.body, { text: 'Later: 1 hour' });
      await spin();
      expect(actions(table)).toEqual(['snooze']);
      expect(count(root)).toBe('2 of 2');
      expect(root.querySelector('[data-deck-later]')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it('an own time picked in the card goes through the deck, also when the setting changed while it was open', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ show: 'menu' });
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await click(root, '[data-ask-more]');
      await click(document.body, { text: 'Later: my own time\u2026' });
      await interact(() => sortPreferencesStore().set({ show: 'swipe' }));
      const field = root.querySelector<HTMLInputElement>('[data-ask-own-time] input');
      if (field === null) throw new Error('no field for an own time');
      const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      await typeInto(field, `${day}T09:00`);
      await click(root, { text: 'Set' });
      await spin();
      expect(actions(table)).toEqual(['snooze']);
      expect(count(root)).toBe('2 of 2');
      expect(root.querySelector('[data-deck-later]')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it('show = buttons: no swiping; a Skip and a Later button stand in the bar', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ show: 'buttons' });
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(count(root)).toBe('1 of 2');
      expect(posts(table)).toHaveLength(0);
      await click(root, '[data-deck-skip-button]');
      expect(count(root)).toBe('2 of 2');
      expect(posts(table)).toHaveLength(0);
      // The new card is inert for half a second: a press that was meant for the last one does nothing to it.
      await click(root, '[data-ask-later]');
      expect(posts(table)).toHaveLength(0);
      await settle();
      await click(root, '[data-ask-later]');
      await spin();
      expect(actions(table)).toEqual(['snooze']);
      expect(root.querySelector('[data-deck-later]')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it('the device settings decide the swipes: ← does nothing and → is Skip when so set', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ left: 'nothing', right: 'skip' });
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowLeft');
      expect(count(root)).toBe('1 of 2');
      await key(root, 'ArrowRight');
      expect(count(root)).toBe('2 of 2');
      expect(posts(table)).toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('the device default time is the one Later sends', async () => {
    const restore = wide();
    try {
      sortPreferencesStore().set({ left: 'skip', right: 'later', later: '4h' });
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      const before = Date.now();
      await key(root, 'ArrowRight');
      await spin();
      const sent = posts(table).find(each => (each.body as { action?: string }).action === 'snooze');
      const until = Date.parse((sent?.body as { until?: string } | undefined)?.until ?? '');
      expect(until - before).toBeGreaterThan(3.9 * 3_600_000);
      expect(until - before).toBeLessThan(4.1 * 3_600_000);
    } finally {
      restore();
    }
  });

  it('→ is Later: where nothing is kept here the card leaves only after the yes, then the bar says "Back at … · Change · Undo"; Undo brings the card back', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const gate = slow(table);
      const root = await open(table);
      await key(root, 'ArrowRight');
      // Still on its way: the card stays, no bar yet.
      expect(count(root)).toBe('1 of 2');
      expect(root.querySelector('[data-deck-later]')).toBeNull();
      await interact(() => gate.release('sent'));
      await spin();
      expect(count(root)).toBe('2 of 2');
      expect(root.querySelector('[data-deck-later]')?.textContent).toContain('tomorrow');
      // The line names the card that went, while the NEXT card is already on screen.
      expect(root.querySelector('[data-deck-later] span')?.textContent).toMatch(/^Ask 1: back at /u);
      await interact(() => gate.release('sent'));
    } finally {
      restore();
    }
  });

  it('Later, then Undo: a snooze, then an unsnooze, and the card is back', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(actions(table)).toEqual(['snooze']);
      expect(count(root)).toBe('2 of 2');
      // The next card is new for half a second: Undo waits for it too.
      await settle();
      await click(root, '[data-deck-undo-button]');
      await spin();
      expect(actions(table)).toEqual(['snooze', 'unsnooze']);
      expect(count(root)).toBe('1 of 2');
    } finally {
      restore();
    }
  });

  it('while the next card is new, Undo and Change are drawn disabled and a press does nothing; after half a second they work', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      // The next card is new: the buttons say they are off, and a press at this moment has no effect.
      const undo = root.querySelector<HTMLButtonElement>('[data-deck-undo-button]');
      const change = root.querySelector<HTMLButtonElement>('[data-deck-change]');
      expect(undo?.disabled).toBe(true);
      expect(change?.disabled).toBe(true);
      await click(root, '[data-deck-undo-button]');
      await spin();
      expect(actions(table)).toEqual(['snooze']);
      // Half a second later they are on, and Undo undoes.
      await settle();
      expect(root.querySelector<HTMLButtonElement>('[data-deck-undo-button]')?.disabled).toBe(false);
      await click(root, '[data-deck-undo-button]');
      await spin();
      expect(actions(table)).toEqual(['snooze', 'unsnooze']);
    } finally {
      restore();
    }
  });

  it('a refused Undo says "Could not undo: ..." with the machine\'s words, and keeps the bar', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      await settle();
      table.world.daemon.answer = { status: 409, message: 'It moved.' };
      await click(root, '[data-deck-undo-button]');
      await spin();
      expect(root.querySelector('[data-deck-notice]')?.textContent).toBe('Could not undo: It moved.');
      expect(root.querySelector('[data-deck-later]')).not.toBeNull();
    } finally {
      restore();
    }
  });

  it('Change is exactly one new snooze', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      await key(root, 'ArrowRight');
      await settle();
      await click(root, '[data-deck-change]');
      const hour = [...root.querySelectorAll('[data-deck-change-row] button')].find(b => b.textContent === '1 hour');
      await interact(() => (hour as HTMLElement).click());
      await spin();
      expect(actions(table)).toEqual(['snooze', 'snooze']);
    } finally {
      restore();
    }
  });

  it("a refused Later comes again at the end with the machine's words, and leaves no bar", async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      table.world.daemon.answer = { status: 409, message: 'It moved.' };
      const root = await open(table);
      await key(root, 'ArrowRight');
      expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A2');
      expect(root.querySelector('[data-deck-later]')).toBeNull();
      expect(root.querySelector('[data-deck-notice]')?.textContent).toContain('“Ask 1” was not taken. It moved.');
      await settle();
      await skipFrom(root);
      expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
    } finally {
      restore();
    }
  });

  it('a Later nobody knows arrived keeps the card and says so', async () => {
    const restore = wide();
    try {
      const table = worldOf(choice(1), choice(2));
      const gate = slow(table);
      const root = await open(table);
      await key(root, 'ArrowRight');
      await interact(() => gate.release('maybe'));
      await spin();
      expect(count(root)).toBe('1 of 2');
      expect(root.querySelector('[data-deck-notice]')?.textContent).toContain('Not sure');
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

  it('let go of an item that was rewritten meanwhile says "This changed", also while its new notes are still being read', async () => {
    const restore = touch();
    try {
      const table = worldOf(choice(1), choice(2));
      const root = await open(table);
      const stage = root.querySelector<HTMLElement>('[data-deck-stage]');
      const at = (type: string, x: number) =>
        interact(
          () =>
            void stage?.dispatchEvent(
              Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
                pointerType: 'touch',
                pointerId: 1,
                clientX: x,
                clientY: 200,
              }),
            ),
        );
      await at('pointerdown', 200);
      await at('pointermove', 700);
      expect(root.querySelector('.fy-deck__pill')?.textContent).toBe('Later');
      // The ferret rewrites it under the finger, and the notes of the new version do not come.
      table.world.daemon.routes = { 'GET /v1/agenda/asks/:ask/:child': () => new Promise(() => undefined) };
      table.world.daemon.asks['A1'] = choice(1, { version: 2 });
      await interact(() => table.world.changed());
      await spin();
      expect(root.textContent).toContain('Reading the ferret’s notes');
      await at('pointerup', 700);
      await spin();
      expect(root.querySelector('[data-deck-notice]')?.textContent).toBe(CHANGED);
      expect(root.querySelector('[data-ask-page]')?.getAttribute('data-ask')).toBe('A1');
      expect(posts(table)).toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('X works while an act is on its way', async () => {
    const table = worldOf(choice(1), choice(2));
    const gate = slow(table);
    let closed = 0;
    const root = await open(table, () => {
      closed += 1;
    });
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await click(root, '[data-deck-close]');
    expect(closed).toBe(1);
    await interact(() => gate.release('sent'));
  });

  it('leaves a typed value (Vault draws it) out of the deck and says it is in the list', async () => {
    const table = worldOf(choice(2));
    const rows = [row(1, { type: 'input' }), row(2)];
    mounted = await mountShell(
      <Deck after={after} onClose={() => {}} place="Inbox" rows={rows} runtime={table.runtime} start={rows} />,
    );
    await spin();
    await settle();
    const root = mounted.container;
    expect(count(root)).toBe('1 of 1');
    await skipFrom(root);
    expect(root.querySelector('[data-deck-typed]')?.textContent).toBe('1 item wants a typed value. It is in the list.');
    // Never "Your inbox is empty." beside items that still want a typed value.
    expect(root.textContent).not.toContain('inbox is empty');
  });

  it('ends on "You skipped 1. Look at it again?" with Review skipped and Later when something was skipped', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await skipFrom(root);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(root.querySelector('[data-deck-stay]')?.textContent).toBe('You skipped 1. Look at it again?');
    expect(root.textContent).not.toContain('All sorted');
    expect(root.textContent).not.toContain('inbox is empty');
  });

  it('ends on "Your inbox is empty." with the way back when nothing is left', async () => {
    const table = worldOf(choice(1), choice(2));
    const root = await open(table);
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    await settle();
    await click(root, '[data-answer="choice-0"]');
    await spin();
    expect(root.querySelector('[data-deck-done]')?.textContent).toContain('Your inbox is empty.');
    // One heading: the end never says itself twice.
    expect(root.textContent?.match(/inbox is empty/gu)).toHaveLength(1);
    expect(root.textContent).not.toContain('All sorted');
    expect(root.textContent).not.toContain('Nothing is open');
    expect([...root.querySelectorAll('button')].some(b => b.textContent === 'Back to Inbox')).toBe(true);
  });
});

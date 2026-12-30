/** THE END OF THE DECK on screen: the question for the skipped ones, Review skipped, an empty inbox, new ones, ones that came back, Later. */

import { afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import type { AskRow } from '../../../../contract/index.ts';
import type { Elsewhere } from '../../../../app/features/deck/deck-end.ts';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { resetSortPreferencesStore, SORT_PREFERENCES_SLOT } from '../../../../app/lib/sort-preferences.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  globalThis.localStorage?.removeItem(SORT_PREFERENCES_SLOT);
  resetSortPreferencesStore();
  await mounted?.unmount();
  mounted = null;
  laterNow = [];
});

const choice = (n: number) => full(n, { type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }] });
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
const skipFrom = async (root: ParentNode): Promise<void> => {
  await click(root, '[data-ask-more]');
  await click(document.body, { text: 'Skip' });
  await settle();
};

/** The deck over a list that a test can change while it is open. */
const live: { set: (rows: readonly AskRow[]) => void } = { set: () => undefined };
function Host({ start, onClose, children }: { start: readonly AskRow[]; onClose: () => void; children: ReactNode }) {
  const [rows, setRows] = useState(start);
  live.set = setRows;
  return (
    <>
      {children}
      <HostDeck onClose={onClose} rows={rows} start={start} />
    </>
  );
}
let table: ReturnType<typeof tableOf>;
/** What the page says is open outside the deck's rows. */
let elsewhereNow: Elsewhere | undefined;
/** What the lists hold under Later, and whether the page was asked to show it. */
let laterNow: readonly AskRow[] = [];
let shownLater = 0;
function HostDeck({
  rows,
  start,
  onClose,
}: {
  rows: readonly AskRow[];
  start: readonly AskRow[];
  onClose: () => void;
}) {
  return (
    <Deck
      after={after}
      elsewhere={elsewhereNow}
      later={laterNow}
      onLater={() => {
        shownLater += 1;
      }}
      onClose={onClose}
      place="Inbox"
      rows={rows}
      runtime={table.runtime}
      start={start}
    />
  );
}

const open = async (n: number, onClose: () => void = () => undefined, more = 0, elsewhere?: Elsewhere) => {
  elsewhereNow = elsewhere;
  shownLater = 0;
  const world = askWorld();
  for (let each = 1; each <= n + more; each += 1) world.daemon.asks[`A${each}`] = choice(each);
  table = tableOf(world);
  timers.length = 0;
  const start = Array.from({ length: n }, (_, each) => row(each + 1));
  mounted = await mountShell(
    <Host onClose={onClose} start={start}>
      {null}
    </Host>,
  );
  await spin();
  await settle();
  return mounted.container;
};
const card = (root: ParentNode) => root.querySelector('[data-ask-page]')?.getAttribute('data-ask');
const count = (root: ParentNode) => root.querySelector('.fy-ask-head [data-deck-count] .sr-only')?.textContent;
const done = (root: ParentNode) => root.querySelector('[data-deck-done]');
/** The presses of the end itself; the line of the last act has its own way back. */
const labels = (root: ParentNode) =>
  [...(done(root)?.querySelectorAll('.fy-deck__done-tools button') ?? [])].map(b => b.textContent);
const variant = (root: ParentNode, text: string) =>
  [...(done(root)?.querySelectorAll('button') ?? [])].find(b => b.textContent === text)?.dataset.variant;
const answer = async (root: ParentNode) => {
  await click(root, '[data-answer="choice-0"]');
  await spin();
  await settle();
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

describe('the end of the deck: the skipped ones', () => {
  it('asks "You skipped 3. Look at them again?" with ONE filled button, Review skipped, and a quiet Later', async () => {
    const root = await open(3);
    for (let each = 0; each < 3; each += 1) await skipFrom(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 3. Look at them again?');
    expect(labels(root)).toEqual(['Review skipped', 'Later']);
    expect(variant(root, 'Review skipped')).toBe('primary');
    expect(variant(root, 'Later')).toBe('quiet');
    expect(done(root)?.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  });

  it('Review skipped starts the deck anew with those alone, in the same order', async () => {
    const root = await open(3);
    await skipFrom(root); // A1
    await answer(root); // A2 answered
    await skipFrom(root); // A3
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 2. Look at them again?');
    await click(root, '[data-deck-review]');
    await settle();
    expect(card(root)).toBe('A1');
    expect(count(root)).toBe('1 of 2');
    expect(done(root)).toBeNull();
    await skipFrom(root);
    expect(card(root)).toBe('A3');
    expect(count(root)).toBe('2 of 2');
  });

  it('a skip in the review asks the same question again, and never starts a pass by itself', async () => {
    const root = await open(2);
    await skipFrom(root);
    await skipFrom(root);
    await click(root, '[data-deck-review]');
    await settle();
    await skipFrom(root);
    await skipFrom(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 2. Look at them again?');
    expect(card(root)).toBeUndefined();
    await spin();
    await settle();
    expect(card(root)).toBeUndefined();
    expect(done(root)).not.toBeNull();
  });

  it('answering the last skipped one in the review ends on the empty inbox', async () => {
    const root = await open(2);
    await skipFrom(root);
    await skipFrom(root);
    await click(root, '[data-deck-review]');
    await settle();
    await answer(root);
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('Your inbox is empty.');
  });

  it('Back to it on a card of the first pass works in the review pass too', async () => {
    const root = await open(2);
    await skipFrom(root);
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 1. Look at it again?');
    await click(root, '[data-deck-review]');
    await settle();
    expect(card(root)).toBe('A1');
    await click(root, '[data-deck-back-to-it]');
    await spin();
    await settle();
    expect(card(root)).toBe('A2');
  });

  it('says it all in one place: the last answer and its way back stand under the heading, and one press leads back', async () => {
    let closed = 0;
    const root = await open(1, () => {
      closed += 1;
    });
    await answer(root);
    const deck = root.querySelector('[data-deck]');
    expect([...(deck?.children ?? [])].map(each => each.hasAttribute('data-deck-done'))).toEqual([true]);
    expect([...(done(root)?.children ?? [])].map(each => each.textContent)).toEqual([
      'Your inbox is empty.',
      expect.stringMatching(/^Answered: .+Back to it$/u),
      'Back to Inbox',
    ]);
    // No second way back beside that press.
    expect(root.querySelector('[data-deck-close]')).toBeNull();
    await click(root, '[data-deck-leave]');
    expect(closed).toBe(1);
  });

  it('Later closes the deck and starts no pass', async () => {
    let closed = 0;
    const root = await open(2, () => {
      closed += 1;
    });
    await skipFrom(root);
    await skipFrom(root);
    await click(root, '[data-deck-leave]');
    expect(closed).toBe(1);
  });

  it('a refused answer that comes back at the end stands before the question', async () => {
    const root = await open(2);
    await skipFrom(root); // A1 skipped
    table.world.daemon.answer = { status: 409, message: 'It moved.' };
    await click(root, '[data-answer="choice-0"]'); // A2, refused
    await spin();
    await settle();
    // The refused one is a card again: no question yet.
    expect(done(root)).toBeNull();
    expect(card(root)).toBe('A2');
    await skipFrom(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 2. Look at them again?');
  });
});

describe('the end of the deck: what is left open besides', () => {
  it('says "Your inbox is empty." and offers the way back when nothing is left', async () => {
    const root = await open(1);
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('Your inbox is empty.');
    expect(labels(root)).toEqual(['Back to Inbox']);
  });

  const NOTHING: Elsewhere = { requests: 0, updates: 0, needs: 0, cut: false };
  it('with a Request and updates open outside the deck it says "All sorted." and what is open, never empty', async () => {
    const root = await open(1, () => undefined, 0, { ...NOTHING, requests: 2, updates: 3 });
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('All sorted.');
    expect(done(root)?.querySelector('[data-deck-elsewhere]')?.textContent).toBe(
      'Still open: 2 requests and 3 updates.',
    );
    expect(root.textContent).not.toContain('inbox is empty');
    expect(labels(root)).toEqual(['Back to Inbox']);
  });

  it('with the other filter holding questions it says so', async () => {
    const root = await open(1, () => undefined, 0, { ...NOTHING, needs: 1 });
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('All sorted.');
    expect(done(root)?.querySelector('[data-deck-elsewhere]')?.textContent).toBe('Still open: 1 item that needs you.');
  });

  it('a cut read is never empty: there may be more in the list', async () => {
    const root = await open(1, () => undefined, 0, { ...NOTHING, cut: true });
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('All sorted.');
    expect(done(root)?.querySelector('[data-deck-elsewhere]')?.textContent).toBe('There may be more in the list.');
    expect(root.textContent).not.toContain('inbox is empty');
  });

  it('says what is open even when something was skipped, and keeps the question', async () => {
    const root = await open(1, () => undefined, 0, { ...NOTHING, requests: 1 });
    await skipFrom(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 1. Look at it again?');
    expect(done(root)?.querySelector('[data-deck-elsewhere]')?.textContent).toBe('Still open: 1 request.');
  });

  it('names an item that came in meanwhile and never says empty while it waits; its button is the filled one', async () => {
    const root = await open(1, () => undefined, 1);
    await answer(root);
    await interact(() => live.set([row(1), row(2)]));
    await spin();
    expect(done(root)?.querySelector('h2')?.textContent).toBe('All sorted.');
    expect(done(root)?.textContent).toContain('1 new item came in while you sorted.');
    expect(root.textContent).not.toContain('inbox is empty');
    expect(variant(root, 'Sort the new ones')).toBe('primary');
    await click(root, '[data-deck-sort-new]');
    await settle();
    expect(card(root)).toBe('A2');
  });

  it('with skipped and new ones both left, Review skipped is filled and Sort the new ones is quiet', async () => {
    const root = await open(1, () => undefined, 1);
    await skipFrom(root);
    await interact(() => live.set([row(1), row(2)]));
    await spin();
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 1. Look at it again?');
    expect(done(root)?.textContent).toContain('1 new item came in while you sorted.');
    expect(variant(root, 'Review skipped')).toBe('primary');
    expect(variant(root, 'Sort the new ones')).toBe('quiet');
    expect(done(root)?.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  });

  it('an item answered here that the list dropped and holds again is named like a new one; one still on its way out is not', async () => {
    const root = await open(2);
    await answer(root);
    await answer(root);
    // Both answered, the list has not dropped them yet: on their way out.
    expect(done(root)?.querySelector('h2')?.textContent).toBe('Your inbox is empty.');
    // The list drops A1 and A2 ...
    await interact(() => live.set([]));
    await spin();
    expect(done(root)?.querySelector('h2')?.textContent).toBe('Your inbox is empty.');
    // ... and A1 is open again (something happened).
    await interact(() => live.set([row(1)]));
    await spin();
    expect(done(root)?.querySelector('h2')?.textContent).toBe('All sorted.');
    expect(done(root)?.textContent).toContain('1 new item came in while you sorted.');
    await click(root, '[data-deck-sort-new]');
    await settle();
    expect(card(root)).toBe('A1');
  });

  it('is not empty while something is put off, also what was put off long before: that line is the end, with the press that shows it', async () => {
    laterNow = [
      row(8, { waiting: 'snoozed', snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() }),
      row(9, { waiting: 'snoozed', snoozedUntil: new Date(Date.now() + 90 * 3_600_000).toISOString() }),
    ];
    const root = await open(1);
    await answer(root);
    expect(done(root)?.querySelector('h2')?.textContent).toMatch(
      /^2 are put off\. The next comes back at \d+:\d\d [AP]M (today|tomorrow)\.$/u,
    );
    expect(root.textContent).not.toContain('inbox is empty');
    expect(done(root)?.textContent?.match(/put off/gu), 'said once').toHaveLength(1);
    expect(labels(root)).toEqual(['Show them', 'Back to Inbox']);
    await click(root, '[data-deck-show-later]');
    expect(shownLater).toBe(1);
  });

  it('says it in a line of its own beside the question about the skipped ones', async () => {
    laterNow = [row(8, { waiting: 'snoozed' })];
    const root = await open(1);
    await skipFrom(root);
    expect(done(root)?.querySelector('h2')?.textContent).toBe('You skipped 1. Look at it again?');
    expect(done(root)?.querySelector('[data-deck-back]')?.textContent).toBe('1 is put off.');
    expect(done(root)?.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  });

  it('says when it comes back after a Later, which is not open; an Undo takes the line away', async () => {
    const restore = wide();
    try {
      const root = await open(1);
      await interact(() =>
        root
          .querySelector('[data-deck]')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
      );
      await spin();
      expect(done(root)?.querySelector('h2')?.textContent).toBe('1 is put off. It comes back at 9:00 AM tomorrow.');
      expect(root.textContent).not.toContain('inbox is empty');
      await settle();
      await click(root, '[data-deck-undo-button]');
      await spin();
      expect(card(root)).toBe('A1');
      expect(done(root)).toBeNull();
    } finally {
      restore();
    }
  });

  it('goes by the list once that shows it under Later: one its ferret closed then is not put off any more', async () => {
    const restore = wide();
    try {
      const root = await open(1);
      await interact(() =>
        root
          .querySelector('[data-deck]')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
      );
      await spin();
      const sent = table.world.daemon.asked.find(each => JSON.stringify(each.body ?? {}).includes('snooze'));
      const until = /\d{4}-\d\d-\d\dT[\d:.]+Z/u.exec(JSON.stringify(sent?.body))?.[0];
      expect(until).toBeDefined();
      laterNow = [row(1, { waiting: 'snoozed', ...(until === undefined ? {} : { snoozedUntil: until }) })];
      await interact(() => live.set([]));
      expect(done(root)?.querySelector('h2')?.textContent).toBe('1 is put off. It comes back at 9:00 AM tomorrow.');
      laterNow = [];
      await interact(() => live.set([]));
      expect(done(root)?.querySelector('h2')?.textContent).toBe('Your inbox is empty.');
    } finally {
      restore();
    }
  });
});

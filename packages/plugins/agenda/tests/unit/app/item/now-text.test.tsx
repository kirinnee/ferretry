/**
 * A VERY LONG "NOW" (an item stored before the limit) shows its first lines and "Show all", so the question under it is in reach; a text of today, a text a
 * few lines longer, one a press rests on and one with nothing under it stand whole. Made-up words only.
 */
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AgendaRoundRest, roundWords } from '../../../../app/features/agenda/agenda-round.tsx';
import { MergeCardsHere } from '../../../../app/features/agenda/merge-cards-here.tsx';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import { click, mountShell } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
/** A line is 24 px high; the text's box is as high as its lines. */
const kept = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
let lines = 0;
Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
  configurable: true,
  get(this: HTMLElement) {
    return this.className === 'fy-now-text' ? lines * 24 : 0;
  },
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
afterAll(() => {
  if (kept === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
  else Object.defineProperty(HTMLElement.prototype, 'scrollHeight', kept);
});
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'front', label: 'Front' },
    { id: 'back', label: 'Back' },
  ],
  recommended: 'front',
  why: 'Everybody comes in there.',
};
const SAYS = 'Every door was looked at.\n\nThe last door is the red one.\n\nPick a door.';
const roundOf = (action: unknown, says = SAYS): AgendaRound =>
  ({
    id: 'A9',
    etag: 'etag-1',
    state: 'open',
    action,
    agenda: {
      title: 'Which door?',
      premise: 'A lock without a key',
      whereWeAre: says,
      context: '',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action, after: 'I order it.' }],
    },
    page: {
      type: 'choice',
      overview: [{ label: 'You wanted', text: 'A lock without a key' }],
      leftOut: ['tabs'],
      tabs: [],
    },
  }) as unknown as AgendaRound;
const draw = async (
  high: number,
  action: unknown = CHOICE,
  more: { readonly allows?: boolean } = {},
  { says, cards = false }: { readonly says?: string; readonly cards?: boolean } = {},
) => {
  lines = high;
  const round = roundOf(action, says);
  mounted = await mountShell(
    <MergeCardsHere when={cards}>
      <AgendaRoundRest
        id="A9"
        round={round}
        words={roundWords(round, undefined, { cards: [], told: round.agenda.whereWeAre, inTitle: false }, false)}
        {...more}
      />
    </MergeCardsHere>,
  );

  const { container: root } = mounted;
  return {
    all: () => click(root, '[data-now-all]'),
    text: () => root.querySelector('.fy-now-text'),
    press: () => root.querySelector<HTMLButtonElement>('[data-now-all]'),
  };
};

describe('a very long Now', () => {
  it('shows its first lines, all of it on Show all, and the first lines again on Show less', async () => {
    const page = await draw(40);
    expect(page.text()?.hasAttribute('data-folded')).toBe(true);
    // No word is cut: all of it is on the page, behind the fold.
    expect(page.text()?.textContent).toContain('The last door is the red one.');
    expect(page.press()?.textContent).toBe('Show all');
    await page.all();
    expect(page.text()?.hasAttribute('data-folded')).toBe(false);
    expect(page.press()?.getAttribute('aria-expanded')).toBe('true');
    expect(page.press()?.textContent).toBe('Show less');
    await page.all();
    expect(page.text()?.hasAttribute('data-folded')).toBe(true);
  });

  it('a text a few lines over ten stands whole', async () => {
    const page = await draw(14);
    expect(page.press()).toBeNull();
    expect(page.text()?.hasAttribute('data-folded')).toBe(false);
  });

  it('one that a press which allows something rests on is never folded', async () => {
    const page = await draw(40, CHOICE, { allows: true });
    expect(page.press()).toBeNull();
    expect(page.text()?.hasAttribute('data-folded')).toBe(false);
  });

  it('one that holds a merge box or a live task is never folded; where no box may stand the token is a word like any other', async () => {
    // Not the last paragraph: that one is what is asked, and stands over the answers.
    const holding = (box: string): string => SAYS.replace('Pick a door.', `${box}\n\nPick a door.`);
    for (const box of ['[[board:F12]]', '[[task:F12 "The shed"]]', '%merge:octo-fake/garden#7']) {
      const boxed = await draw(40, CHOICE, {}, { says: holding(box), cards: true });
      expect(boxed.press(), box).toBeNull();
      expect(boxed.text()?.hasAttribute('data-folded')).toBe(false);
      await mounted?.unmount();
    }
    const says = holding('%merge:octo-fake/garden#7');
    const plain = await draw(40, CHOICE, {}, { says });
    expect(plain.press()?.textContent).toBe('Show all');
  });

  it('a Got it has nothing under it to reach: whole', async () => {
    const page = await draw(40, { type: 'got-it' });
    expect(page.press()).toBeNull();
  });
});

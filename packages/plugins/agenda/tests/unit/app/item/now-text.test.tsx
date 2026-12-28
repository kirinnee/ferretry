/**
 * A VERY LONG "NOW" (an item stored before the limit) shows its first lines and "Show all", so the question under it is in reach; a text of today, a text a
 * few lines longer, one a press rests on and one with nothing under it stand whole. Made-up words only.
 */
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AgendaRoundRest, roundWords } from '../../../../app/features/agenda/agenda-round.tsx';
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
const roundOf = (action: unknown): AgendaRound =>
  ({
    id: 'A9',
    etag: 'etag-1',
    state: 'open',
    action,
    agenda: {
      title: 'Which door?',
      premise: 'A lock without a key',
      whereWeAre: 'Every door was looked at.\n\nThe last door is the red one.\n\nPick a door.',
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
const draw = async (high: number, action: unknown = CHOICE, more: { readonly allows?: boolean } = {}) => {
  lines = high;
  const round = roundOf(action);
  mounted = await mountShell(<AgendaRoundRest id="A9" round={round} words={roundWords(round, undefined)} {...more} />);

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

  it('a Got it has nothing under it to reach: whole', async () => {
    const page = await draw(40, { type: 'got-it' });
    expect(page.press()).toBeNull();
  });
});

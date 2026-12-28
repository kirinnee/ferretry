import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { interact, mount, registerDom } from '../../support/dom.ts';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { NUMBER_CARD_DELAY_MS, NumberCard } from '../../../src/ui/number-card.tsx';

registerDom();
/** What the page had before this file: every file shares one process, so the next one must find it again. */
const pageMatchMedia = window.matchMedia;
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
const wait = async (ms: number): Promise<void> => clock.advance(ms);
const card = () => document.querySelector('[data-number-card-popover]');
const facts = { kind: 'task', stands: 'In progress', needsYou: true } as const;

const setFinger = (on: boolean): void => {
  (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: on && query.includes('coarse'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
};

afterEach(() => {
  clock.restore();
  (window as unknown as { matchMedia: unknown }).matchMedia = pageMatchMedia;
});

describe('the card on a number', () => {
  test('a pointer at rest opens it after the delay; leaving closes it; a pass over it opens nothing', async () => {
    setFinger(false);
    const mounted = await mount(<NumberCard facts={facts}>#12</NumberCard>);
    const number = mounted.container.querySelector('[data-number-card]') as HTMLElement;
    await interact(async () => {
      number.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await wait(20);
      number.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      await wait(NUMBER_CARD_DELAY_MS + 60);
    });
    expect(card()).toBeNull();
    await interact(async () => {
      number.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await wait(NUMBER_CARD_DELAY_MS + 60);
    });
    expect(card()?.textContent).toContain('A task');
    expect(card()?.textContent).toContain('In progress');
    expect(card()?.textContent).toContain('Yes, it waits for you.');
    expect(card()?.getAttribute('role')).toBe('tooltip');
    await interact(async () => {
      number.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(card()).toBeNull();
    await mounted.unmount();
  });

  test('the keyboard: the number takes the focus, the card opens with it, Escape closes it, the facts are read with the number either way', async () => {
    setFinger(false);
    const mounted = await mount(<NumberCard facts={facts}>#12</NumberCard>);
    const number = mounted.container.querySelector('[data-number-card]') as HTMLElement;
    expect(number.tagName).toBe('BUTTON');
    const spoken = document.getElementById(number.getAttribute('aria-describedby') ?? '');
    expect(spoken?.textContent).toBe('A task. Where it stands: In progress. Needs you: Yes, it waits for you.');
    await interact(() => number.focus());
    expect(card()).not.toBeNull();
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(card()).toBeNull();
    await interact(() => number.focus());
    await interact(() => number.blur());
    expect(card()).toBeNull();
    await mounted.unmount();
  });

  test('on a phone nothing: the number stands as it is and takes no focus', async () => {
    setFinger(true);
    const mounted = await mount(<NumberCard facts={facts}>#12</NumberCard>);
    expect(mounted.container.querySelector('[data-number-card]')).toBeNull();
    expect(mounted.container.textContent).toBe('#12');
    await mounted.unmount();
  });

  test('a private thing: its number only, no card and no focus', async () => {
    setFinger(false);
    const mounted = await mount(<NumberCard facts={{ ...facts, isPrivate: true }}>#12</NumberCard>);
    expect(mounted.container.querySelector('[data-number-card]')).toBeNull();
    expect(mounted.container.textContent).toBe('#12');
    await mounted.unmount();
  });
});

describe('the card on a number inside a row (within)', () => {
  const row = (extra = '') => (
    <button type="button">
      Row title{' '}
      <NumberCard facts={facts} within>
        #12
      </NumberCard>
      {extra}
    </button>
  );

  test('no tab stop of its own, nothing nested; the facts are text inside the row', async () => {
    setFinger(false);
    const mounted = await mount(row());
    const number = mounted.container.querySelector('[data-number-card]') as HTMLElement;
    expect(number.tagName).toBe('SPAN');
    expect(number.tabIndex).toBe(-1);
    expect(mounted.container.querySelectorAll('button')).toHaveLength(1);
    expect(mounted.container.textContent).toContain(
      'A task. Where it stands: In progress. Needs you: Yes, it waits for you.',
    );
    await mounted.unmount();
  });

  test('the pointer at rest on the number opens it, leaving closes it', async () => {
    setFinger(false);
    const mounted = await mount(row());
    const number = mounted.container.querySelector('[data-number-card]') as HTMLElement;
    await interact(async () => {
      number.dispatchEvent(new MouseEvent('mouseenter'));
      await wait(NUMBER_CARD_DELAY_MS + 60);
    });
    expect(card()?.textContent).toContain('In progress');
    await interact(async () => {
      number.dispatchEvent(new MouseEvent('mouseleave'));
    });
    expect(card()).toBeNull();
    await mounted.unmount();
  });

  test("the row's own button taking the focus opens it; blur and Escape close it", async () => {
    setFinger(false);
    const mounted = await mount(row());
    const host = mounted.container.querySelector('button') as HTMLElement;
    await interact(() => host.focus());
    expect(card()).not.toBeNull();
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(card()).toBeNull();
    await interact(() => host.blur());
    await interact(() => host.focus());
    await interact(() => host.blur());
    expect(card()).toBeNull();
    await mounted.unmount();
  });

  test('on a phone and for a private thing: only the number', async () => {
    setFinger(true);
    const phone = await mount(row());
    expect(phone.container.querySelector('[data-number-card]')).toBeNull();
    await phone.unmount();
    setFinger(false);
    const hidden = await mount(
      <button type="button">
        <NumberCard facts={{ ...facts, isPrivate: true }} within>
          #12
        </NumberCard>
      </button>,
    );
    expect(hidden.container.querySelector('[data-number-card]')).toBeNull();
    await hidden.unmount();
  });
});

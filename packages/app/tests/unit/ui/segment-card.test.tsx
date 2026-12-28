/** A small named card: its name and sign, its words, and "More" only for words longer than it may be. */
import { afterEach, describe, expect, it } from 'bun:test';
import { SegmentCard } from '../../../src/ui/segment-card.tsx';
import { interact, type Mounted, mount, registerDom } from '../../support/dom.ts';

registerDom();
let view: Mounted | null = null;
/** happy-dom lays nothing out: the words are as high as a test says, and the box shows at most `room`. */
const heights = { words: 0, room: 0 };
const own = (name: 'offsetHeight' | 'clientHeight'): PropertyDescriptor | undefined =>
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
const before = { offsetHeight: own('offsetHeight'), clientHeight: own('clientHeight') };
const pretend = (): void => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => heights.words });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => heights.room });
};
afterEach(async () => {
  await view?.unmount();
  view = null;
  for (const name of ['offsetHeight', 'clientHeight'] as const) {
    const was = before[name];
    if (was === undefined) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    else Object.defineProperty(HTMLElement.prototype, name, was);
  }
});

const show = async (short?: boolean): Promise<HTMLElement> => {
  view = await mount(
    <SegmentCard label="Premise" segment="based" {...(short === undefined ? {} : { short })}>
      <p>Tea needs hot water.</p>
    </SegmentCard>,
  );
  return view.container as HTMLElement;
};

describe('a small named card', () => {
  it('has a quiet word beside its label only when one is given, outside the name a screen reader says', async () => {
    expect((await show()).querySelector('.kt-seg-card__note')).toBeNull();
    await view?.unmount();
    view = await mount(
      <SegmentCard label="Ask" note={<span>from you</span>} segment="wanted">
        <p>Tea needs hot water.</p>
      </SegmentCard>,
    );
    const root = view.container as HTMLElement;
    expect(root.querySelector('.kt-seg-card__note')?.textContent).toBe('from you');
    expect(root.querySelector('h3')?.textContent).toBe('Ask');
  });

  it('is a section named by its label, in the colour role of its segment, with the sign hidden from a screen reader', async () => {
    const root = await show();
    const card = root.querySelector('section');
    expect(card?.getAttribute('data-seg')).toBe('based');
    expect(document.getElementById(card?.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Premise');
    expect(card?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(card?.textContent).toBe('PremiseTea needs hot water.');
  });

  it('has no button for words that fit', async () => {
    pretend();
    Object.assign(heights, { words: 40, room: 40 });
    expect((await show(true)).querySelector('button')).toBeNull();
  });

  it('shows the rest of longer words on a press, and less again', async () => {
    pretend();
    Object.assign(heights, { words: 300, room: 100 });
    const root = await show(true);
    const button = root.querySelector('button');
    expect([button?.textContent, button?.getAttribute('aria-expanded')]).toEqual(['More', 'false']);
    expect(root.querySelector('[data-long]')).not.toBeNull();
    await interact(() => button?.click());
    expect([button?.textContent, button?.getAttribute('aria-expanded')]).toEqual(['Less', 'true']);
    expect(root.querySelector('[data-open]')).not.toBeNull();
    expect(root.querySelector('[data-long]')).toBeNull();
    await interact(() => button?.click());
    expect(button?.textContent).toBe('More');
  });
});

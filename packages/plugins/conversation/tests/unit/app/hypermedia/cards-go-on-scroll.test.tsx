/**
 * A PART'S SMALL CARD AND THE TEXT THAT SCROLLS UNDER IT: the card is told that the pointer left, which is how Durian closes it, once per wait; not when something
 * else scrolls, not when it has its own place in the text, and not after the last text is gone. What a reader sees is `marks-under-bars.realworld.test.ts`.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { installManualClock, mount, must } from '@ferretry/app/testing';
import { CARD_GOING_ATTRIBUTE, useCardsGoOnScroll } from '../../../../app/hypermedia/cards-go-on-scroll.ts';

let view: Awaited<ReturnType<typeof mount>> | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

function Text({ card }: { readonly card: string }) {
  useCardsGoOnScroll();
  return (
    <div className="dh-doc">
      <figure className="part">
        <button data-note-id="1" type="button">
          Mon
        </button>
        <button type="button">Open</button>
        <div className={card}>
          <p data-words="">12 litres</p>
        </div>
      </figure>
    </div>
  );
}
const drawn = async (card: string) => {
  view = await mount(
    <>
      <div data-page="">
        <Text card={card} />
        <Text card="words" />
      </div>
      <div data-elsewhere="" />
    </>,
  );
  const root = view.container;
  const left: string[] = [];
  const open = must(root.querySelector('.part > div'), 'the card');
  open.addEventListener('pointerout', event => left.push((event as PointerEvent).pointerType));
  const scroll = (where: string): unknown => must(root.querySelector(where), where).dispatchEvent(new Event('scroll'));
  return { left, scroll, open };
};

describe('a small card of a part', () => {
  it('is told once that the pointer left when what holds it scrolls, however often that says so', async () => {
    const { left, scroll, open } = await drawn('dh-pop');
    scroll('[data-page]');
    expect(open.hasAttribute(CARD_GOING_ATTRIBUTE)).toBe(true);
    scroll('[data-page]');
    scroll('[data-page]');
    expect(left).toEqual(['mouse']);
  });

  it('is in sight again when the text stands still and it is still open', async () => {
    const { scroll, open } = await drawn('dh-pop');
    const clock = installManualClock();
    try {
      scroll('[data-page]');
      clock.advance(200);
      scroll('[data-page]');
      clock.advance(200);
      expect(open.hasAttribute(CARD_GOING_ATTRIBUTE), 'the text scrolled 200 ms ago').toBe(true);
      clock.advance(50);
      expect(open.hasAttribute(CARD_GOING_ATTRIBUTE)).toBe(false);
    } finally {
      clock.restore();
    }
  });

  it('is out of sight while the text scrolls, and is not told to go, where the keyboard stands on its mark', async () => {
    const { left, scroll, open } = await drawn('dh-pop');
    const [mark, other] = view?.container.querySelectorAll('button') ?? [];
    must(mark ?? null, 'the mark').focus();
    // A note's card stands beside the parts.
    must(open.closest('.dh-doc'), 'the text').append(open);
    scroll('[data-page]');
    expect(left).toEqual([]);
    expect(open.hasAttribute(CARD_GOING_ATTRIBUTE)).toBe(true);
    must(other ?? null, 'a button that opens no card').focus();
    scroll('[data-page]');
    expect(left).toEqual(['mouse']);
  });

  it('stays when another box scrolls, or its own words', async () => {
    const { left, scroll, open } = await drawn('dh-pop');
    scroll('[data-elsewhere]');
    scroll('[data-words]');
    open.dispatchEvent(new Event('scroll'));
    expect(left).toEqual([]);
    expect(open.hasAttribute(CARD_GOING_ATTRIBUTE)).toBe(false);
  });

  it('stays where it has a place of its own in the text', async () => {
    const { left, scroll } = await drawn('dh-pop dh-pop-slotted');
    scroll('[data-page]');
    expect(left).toEqual([]);
  });

  it('is left alone once no text is drawn any more', async () => {
    await drawn('dh-pop');
    await view?.unmount();
    view = null;
    const page = document.createElement('div');
    page.innerHTML = '<div class="dh-doc"><div class="dh-pop"></div></div>';
    document.body.append(page);
    let told = 0;
    page.addEventListener('pointerout', () => {
      told += 1;
    });
    page.dispatchEvent(new Event('scroll'));
    page.remove();
    expect(told).toBe(0);
  });
});

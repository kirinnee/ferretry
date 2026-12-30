/** A press meant for one question never answers another one that came under the finger, and a press that counts for nothing says so. */
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { forgetStoodPress, STOOD_STILL, SurePresses } from '../../../src/index.ts';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
} from '../../../src/testing/index.ts';

ensureDom();

interface Card {
  readonly id: string;
  readonly version?: number;
  /** It stands in a row that is shut. */
  readonly shut?: boolean;
  /** Its answers let nothing through. */
  readonly calm?: boolean;
}

let clock: ManualClock;
let mounted: Mounted | undefined;
let answered: string[] = [];
const wait = (ms: number): Promise<void> => interact(() => clock.advance(ms));

beforeEach(() => {
  clock = installManualClock();
  answered = [];
  STOOD_STILL.ms = 500;
  forgetStoodPress();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  clock.restore();
});

const drawn = (cards: readonly Card[]) => (
  <SurePresses>
    {cards.map(({ id, version, shut, calm }) => (
      <div
        data-press-calm={calm ? '' : undefined}
        data-press-of={id}
        data-press-version={version}
        hidden={shut}
        key={id}
      >
        <button data-yes={id} onClick={() => answered.push(`yes ${id} ${version ?? ''}`.trim())} type="button">
          Allow
        </button>
        <button data-no={id} data-press-at-once="" onClick={() => answered.push(`no ${id}`)} type="button">
          No
        </button>
      </div>
    ))}
    <button data-other="" onClick={() => answered.push('other')} type="button">
      Read more
    </button>
  </SurePresses>
);

const open = async (...cards: readonly Card[]) => {
  const page = await mount(drawn(cards));
  mounted = page;
  const find = (selector: string): HTMLElement => {
    const found = page.container.querySelector<HTMLElement>(selector);
    if (found === null) throw new Error(`no ${selector}`);
    return found;
  };
  return {
    find,
    show: (...next: readonly Card[]) => page.render(drawn(next)),
    press: (selector: string) => interact(() => find(selector).click()),
    finger: (what: string, selector: string) =>
      interact(() => find(selector).dispatchEvent(new Event(what, { bubbles: true }))),
    key: async (key: string, selector: string, repeat = false): Promise<boolean> => {
      let went = true;
      await interact(() => {
        went = find(selector).dispatchEvent(
          new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }),
        );
      });
      return went;
    },
    said: () => page.container.querySelector('[data-press-said]')?.textContent,
  };
};

/** After any press, one that came too soon too, a yes waits a second. */
const SECOND = 1_100;
const TOO_SOON = 'Too soon, not sent. Press again.';
const CHANGED = 'Not sent: this changed while you had it open. Look again, then press.';

it('takes no yes on a card that has just come into the place of another, says so, and then counts', async () => {
  const page = await open({ id: 'one' }, { id: 'two' });
  await wait(600);
  await page.show({ id: 'three' });

  await page.press('[data-yes=three]');
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);

  await wait(SECOND);
  await page.press('[data-yes=three]');
  expect([answered, page.said()]).toEqual([['yes three'], undefined]);
});

it('takes no yes on a card that moved up because the one above it went, though the card itself is old', async () => {
  const page = await open({ id: 'one' }, { id: 'two' });
  let top = 200;
  page.find('[data-yes=two]').getBoundingClientRect = () => ({ left: 0, top, width: 90, height: 0 }) as DOMRect;
  await wait(600);
  top = 100;
  await page.show({ id: 'two' });

  await page.press('[data-yes=two]');
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);

  await wait(SECOND);
  await page.press('[data-yes=two]');
  expect(answered).toEqual(['yes two']);
});

it('sends nothing when the question went between the finger coming down and going up, a No neither', async () => {
  const page = await open({ id: 'one' });
  await wait(600);
  await page.finger('pointerdown', '[data-no=one]');
  await page.show({ id: 'two' });
  await wait(600);

  await page.press('[data-no=two]');
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);

  await page.press('[data-no=two]');
  expect(answered).toEqual(['no two']);
});

it('says so when the button went from under the finger, for then no button gets the click', async () => {
  const page = await open({ id: 'one' }, { id: 'two' });
  page.find('[data-yes=one]').getBoundingClientRect = () => ({ left: 0, top: 300, width: 90, height: 44 }) as DOMRect;
  await page.finger('pointerdown', '[data-yes=one]');
  page.find('[data-yes=one]').getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
  await page.show({ id: 'two' });
  await interact(() => document.body.dispatchEvent(new Event('pointerup', { bubbles: true })));
  await wait(100);
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);

  await wait(4_100);
  expect(page.said()).toBeUndefined();
});

it('takes a No at once, but not as the second tap on something else', async () => {
  const page = await open({ id: 'one' }, { id: 'two' });
  await page.press('[data-no=one]');
  await page.press('[data-no=two]');
  expect([answered, page.said()]).toEqual([['no one'], TOO_SOON]);

  await wait(600);
  await page.press('[data-no=two]');
  expect(answered).toEqual(['no one', 'no two']);
});

it('holds the first press after a question changed in place, however late, and the next one counts', async () => {
  const page = await open({ id: 'one', version: 1 });
  await wait(600);
  await page.show({ id: 'one', version: 2 });
  await wait(8_000);

  await page.press('[data-yes=one]');
  expect([answered, page.said()]).toEqual([[], CHANGED]);
  await page.press('[data-yes=one]');
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);

  await wait(SECOND);
  await page.press('[data-yes=one]');
  expect(answered).toEqual(['yes one 2']);
});

for (const every of [300, 500, 900])
  it(`gives a finger that presses every ${every} ms nothing when another question comes under it, and still takes its No`, async () => {
    const page = await open({ id: 'one' });
    await wait(600);
    await page.show({ id: 'two' });
    for (let press = 0; press < 8; press += 1) {
      await page.press('[data-yes=two]');
      await wait(every);
    }
    expect([answered, page.said()]).toEqual([[], TOO_SOON]);
    await page.press('[data-no=two]');
    expect(answered).toEqual(['no two']);
  });

it('makes an answer that lets nothing through wait for its own half second only, never for a yes that came too soon', async () => {
  const page = await open({ id: 'one' }, { id: 'pick', calm: true });
  await page.press('[data-yes=one]');
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);
  await wait(600);
  await page.press('[data-yes=one]');
  expect(answered).toEqual([]);
  await page.press('[data-yes=pick]');
  expect(answered).toEqual(['yes pick']);
});

it('calls nothing changed that changed in a row nobody had open', async () => {
  const page = await open({ id: 'one', version: 1, shut: true });
  await wait(600);
  await page.show({ id: 'one', version: 2, shut: true });
  await wait(600);
  await page.show({ id: 'one', version: 2 });
  await wait(600);

  await page.press('[data-yes=one]');
  expect(answered).toEqual(['yes one 2']);
});

it('answers nothing with a key that is held down, and a key counts like a finger', async () => {
  const page = await open({ id: 'one' });
  await wait(600);
  expect(await page.key('Enter', '[data-yes=one]', true)).toBe(false);
  expect(await page.key('a', '[data-yes=one]', true)).toBe(true);
  expect(await page.key('Enter', '[data-other]', true)).toBe(true);
  expect(await page.key(' ', '[data-yes=one]')).toBe(true);
  await page.show({ id: 'two' });
  await wait(600);

  await page.press('[data-yes=two]');
  expect([answered, page.said()]).toEqual([[], TOO_SOON]);
});

it('leaves a button that answers nothing alone', async () => {
  const page = await open({ id: 'one' });
  await page.finger('pointerdown', '[data-other]');
  await page.press('[data-other]');
  expect([answered, page.said()]).toEqual([['other'], undefined]);
});

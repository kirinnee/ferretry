/**
 * THE ONE CARD OF A REQUEST, drawn by its number: whole only where its kind said so, never pressed by chance, one row of answers wherever it stands,
 * and no window over a card that is in front of the person.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import {
  forgetStoodPress,
  openRequest,
  PageCoveredProvider,
  publishRequestFeed,
  REQUEST_WAITS,
  RequestBody,
  RequestButtons,
  RequestEnd,
  type RequestCard,
  RequestHere,
  type RequestHereProps,
  RequestLine,
  requestOpens,
  NOT_HERE_WORDS,
  STOOD_STILL,
  useRequestsOnScreen,
  useStillReading,
} from '../../../src/index.ts';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  unseenFoot,
} from '../../../src/testing/index.ts';

ensureDom();

const DAEMON = 'alpha';
/** The page's time moves only here. */
let clock: ManualClock;
/** Nothing new is drawn before a wait is over: where a button comes in the middle of one and must have stood, wait twice. */
const wait = (ms: number): Promise<void> =>
  interact(async () => {
    for (let spent = 0; spent < ms; spent += 1) {
      clock.advance(1);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

let answered: string[] = [];
type Seen = 'card' | 'start' | 'end' | 'named' | 'foot';
let sights: ((share: number, only?: Seen) => void)[] = [];
/** The card, its first line, its end and its answers at the foot of a page come into sight, or only one of them. */
const sees = (share: number, only?: Seen): void => {
  for (const tell of sights) tell(share, only);
};
let mounted: Mounted | undefined;
const realObserver = globalThis.IntersectionObserver;

beforeEach(() => {
  clock = installManualClock();
  answered = [];
  sights = [];
  STOOD_STILL.ms = 60;
  forgetStoodPress();
  globalThis.IntersectionObserver = class {
    #what: Seen = 'card';
    #isOff = false;
    constructor(tell: (seen: readonly unknown[]) => void) {
      sights.push((share, only) => {
        if (this.#isOff || (only !== undefined && only !== this.#what)) return;
        tell([
          {
            isIntersecting: share > 0,
            intersectionRatio: share,
            intersectionRect: { height: 0 },
            rootBounds: { height: 800 },
          },
        ]);
      });
    }
    observe(element: Element): void {
      this.#what = element.hasAttribute('data-request-end')
        ? element.getAttribute('data-request-end') === 'kind'
          ? 'named'
          : 'end'
        : element.hasAttribute('data-request-start')
          ? 'start'
          : element.hasAttribute('data-request-here')
            ? 'card'
            : 'foot';
    }
    disconnect(): void {
      this.#isOff = true;
    }
  } as unknown as typeof IntersectionObserver;
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  publishRequestFeed(DAEMON, undefined);
  requestOpens.take(DAEMON);
  globalThis.IntersectionObserver = realObserver;
  STOOD_STILL.ms = 500;
  clock.restore();
});

const cardOf = (patch: Partial<RequestCard> = {}): RequestCard => ({
  key: 'r12',
  ask: 'A12',
  pending: true,
  anywhere: true,
  raisedAt: '2026-12-28T10:00:00.000Z',
  version: '1',
  title: 'Tal wants to push the garden',
  render: ({ onDone, surface }) => (
    <div data-kind="">
      <p>What it lets through. Drawn in {surface}.</p>
      <RequestButtons>
        <button data-yes="" onClick={() => answered.push(`yes ${patch.version ?? '1'}`)} type="button">
          Allow
        </button>
        <button
          data-no=""
          onClick={() => {
            answered.push('no');
            onDone();
          }}
          type="button"
        >
          No
        </button>
      </RequestButtons>
    </div>
  ),
  ...patch,
});

let reads = 0;
const list = (cards: readonly RequestCard[], more: { readonly reading?: number; readonly failed?: number } = {}) =>
  publishRequestFeed(DAEMON, { cards, reading: 0, failed: 0, read: () => (reads += 1), ...more });

const here = async (props: Partial<RequestHereProps> = {}, around: (card: ReactNode) => ReactNode = card => card) => {
  mounted = await mount(<>{around(<RequestHere ask="A12" daemon={DAEMON} surface="item" {...props} />)}</>);
  const root = mounted.container;
  return {
    root,
    find: (selector: string) => root.querySelector<HTMLElement>(selector),
    press: (selector: string) => interact(() => root.querySelector<HTMLElement>(selector)?.click()),
  };
};

/** A card in the text of a page that stands in front of the person, whole. */
const inFront = async (props: Partial<RequestHereProps> = {}) => {
  const page = await here(props);
  await interact(() => sees(1));
  return page;
};

/** A page with a foot, where the answers of a card stand. */
function Dock({ children }: { readonly children: (place: HTMLElement | null) => ReactNode }) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  return (
    <>
      {children(place)}
      <footer ref={setPlace} />
    </>
  );
}

describe('which card stands here', () => {
  it('is drawn whole only where its kind said so; one that says nothing is the way to the window, with nothing of the card', async () => {
    const { anywhere: _, ...silent } = cardOf({ render: () => <input data-code="" defaultValue="123456" /> });
    list([silent]);
    const page = await here();
    expect(page.find('[data-code]')).toBeNull();
    expect(page.root.textContent).toBe('Tal wants to push the gardenOpen the request');
    await page.press('[data-request-open]');
    expect(requestOpens.take(DAEMON)).toBe('A12');
  });

  it('says its title once in a list, where the row above has it: the card keeps it as its name', async () => {
    list([cardOf()]);
    const page = await here({ surface: 'list' });
    expect(page.find('h3')).toBeNull();
    expect(page.find('[data-request-here="card"]')?.getAttribute('aria-label')).toBe('Tal wants to push the garden');
    await mounted?.unmount();
    expect((await here({ surface: 'chat' })).find('h3')?.textContent).toBe('Tal wants to push the garden');
  });

  it('is found by its number alone, on its machine', async () => {
    list([cardOf({ ask: 'A13', key: 'r13' })]);
    const page = await here();
    expect(page.find('[data-kind]')).toBeNull();
    await interact(() => list([cardOf({ ask: 'A13', key: 'r13' }), cardOf()]));
    expect(page.find('[data-kind]')?.textContent).toContain('Drawn in item');
  });

  it('says that it reads, and with no card in hand leads to the page of the Request', async () => {
    let went = 0;
    const page = await here({ onPage: () => (went += 1) });
    expect(page.find('[data-request-here="reading"]')).not.toBeNull();
    await interact(() => list([], { failed: 1 }));
    await page.press('[data-request-open]');
    expect([went, requestOpens.take(DAEMON)]).toEqual([1, undefined]);
  });
});

describe('a press', () => {
  it('counts only after the card has stood for half a second, and one press holds the next', async () => {
    list([cardOf()]);
    const page = await inFront();
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    // It looks alive, so a press that did nothing says so.
    expect(page.find('[data-request-too-soon]')).not.toBeNull();
    await wait(230);
    expect(page.find('[data-kind]')?.closest('[inert]')).toBeNull();
    await page.press('[data-yes]');
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('does nothing on a button that has just moved, says so, and counts once it has stood still', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    const button = page.find('[data-yes]') as HTMLElement;
    let top = 0;
    button.getBoundingClientRect = () => ({ left: 0, top, width: 330, height: 0 }) as DOMRect;
    top = 40;
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    expect(page.find('[data-request-too-soon]')?.textContent).toBe('Too soon, not sent. Press again.');
    await wait(230);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
    expect(page.find('[data-request-too-soon]')).toBeNull();
  });

  it('says that nothing was sent until the next letter is typed in it, or another version comes', async () => {
    const withBox = (version: string) =>
      cardOf({
        version,
        render: () => (
          <RequestButtons>
            <input data-word="" />
            <button data-yes="" type="button">
              Send
            </button>
          </RequestButtons>
        ),
      });
    list([withBox('1')]);
    const page = await inFront();
    const said = () => page.find('[data-request-too-soon]') !== null;
    await page.press('[data-yes]');
    await wait(5_000);
    expect(said()).toBe(true);
    await interact(() => page.find('[data-word]')?.dispatchEvent(new Event('input', { bubbles: true })));
    expect(said()).toBe(false);
    await interact(() => list([withBox('2')]));
    await interact(() => sees(1));
    await page.press('[data-yes]');
    expect(said()).toBe(true);
    await interact(() => list([withBox('3')]));
    expect(said()).toBe(false);
  });

  it('says it too when the card moved the button away under the finger, for then no button gets the click', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    const button = page.find('[data-yes]') as HTMLElement;
    let top = 100;
    button.getBoundingClientRect = () => ({ left: 0, top, width: 330, height: 44 }) as DOMRect;
    const finger = (what: string, where: Element = button) =>
      interact(() => where.dispatchEvent(new Event(what, { bubbles: true })));
    // Down, the card grows, up: the browser hands the click to what holds both places.
    const press = async (grows: number, last = 'pointerup') => {
      await finger('pointerdown');
      top += grows;
      await finger(last, document.body);
      if (last === 'pointerup') await interact(() => page.root.click());
      await wait(130);
      return page.find('[data-request-too-soon]') !== null;
    };
    // A finger that slides off on purpose, and one that scrolls the page, pressed nothing.
    expect([await press(0), await press(40, 'pointercancel')]).toEqual([false, false]);
    expect([await press(40), answered]).toEqual([true, []]);
  });

  it('leaves a press that did reach its button alone', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    const button = page.find('[data-yes]') as HTMLElement;
    await interact(() => button.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await interact(() => document.body.dispatchEvent(new Event('pointerup', { bubbles: true })));
    await page.press('[data-yes]');
    await wait(130);
    expect([answered, page.find('[data-request-too-soon]')]).toEqual([['yes 1'], null]);
  });

  it('sends nothing when another version comes under the finger or the focus, and says so', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    page.find('[data-yes]')?.focus();
    await interact(() => list([cardOf({ version: '2' })]));
    // Enter on a focused button comes as a click.
    await interact(() => (document.activeElement as HTMLElement | null)?.click());
    expect(answered).toEqual([]);
    await interact(() => sees(1));
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    expect(page.find('[data-request-too-soon]')).not.toBeNull();
    await wait(230);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 2']);
  });

  it('says it in a line that stood there before, right above the buttons: the words push nothing', async () => {
    list([cardOf()]);
    for (const foot of [false, true]) {
      const page = await here({}, card =>
        foot ? (
          <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
        ) : (
          card
        ),
      );
      await interact(() => sees(1));
      await wait(230);
      const shape = (): string[] =>
        [...page.root.querySelectorAll('[data-request-note], button')].map(each =>
          each.matches('button') ? (each.textContent ?? '') : 'the line',
        );
      expect(shape()).toEqual(['the line', 'Allow', 'No']);
      const line = page.find('[data-request-note]') as HTMLElement;
      expect([line.textContent, line.className.includes('min-h-[1.5em]')]).toEqual(['', true]);
      const yes = page.find('[data-yes]') as HTMLElement;
      yes.getBoundingClientRect = () => ({ left: 0, top: 40, width: 330, height: 0 }) as DOMRect;
      await page.press('[data-yes]');
      expect([shape(), page.find('[data-request-note]') === line, line.textContent !== '']).toEqual([
        ['the line', 'Allow', 'No'],
        true,
        true,
      ]);
      await mounted?.unmount();
    }
  });

  it('gives that line to what a button waits for as well, and a press that came too soon goes before it', async () => {
    list([
      cardOf({
        render: () => (
          <RequestButtons note="Read to the end first">
            <button data-yes="" type="button">
              Allow
            </button>
          </RequestButtons>
        ),
      }),
    ]);
    const page = await inFront();
    expect(page.find('[data-request-note]')?.textContent).toBe('Read to the end first');
    await page.press('[data-yes]');
    expect(page.find('[data-request-note]')?.textContent).toBe('Too soon, not sent. Press again.');
  });

  it('counts on a button that a press draws smaller: its middle stays where it was', async () => {
    list([cardOf()]);
    const page = await inFront();
    const button = page.find('[data-yes]') as HTMLElement;
    let scale = 1;
    button.getBoundingClientRect = () => {
      const width = 330 * scale;
      return { left: (330 - width) / 2, top: 22, width, height: 0 } as DOMRect;
    };
    await wait(300);
    scale = 0.96;
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('counts on a button a look lifts under the mouse and pushes down under the press, and not on one that went further', async () => {
    list([cardOf()]);
    const page = await inFront();
    const button = page.find('[data-yes]') as HTMLElement;
    let at = -2;
    button.getBoundingClientRect = () => ({ left: at, top: at, width: 330, height: 0 }) as DOMRect;
    await wait(300);
    at = 3;
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
    await wait(230);
    at = 10;
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('does nothing on a button that has just come to say something else', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    (page.find('[data-yes]') as HTMLElement).textContent = 'Merge';
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
  });

  it('does nothing on a card that lay under something until just now: a double tap in a window ends in the window', async () => {
    list([cardOf()]);
    const page = await inFront();
    const button = page.find('[data-yes]') as HTMLElement;
    button.getBoundingClientRect = () => ({ left: 0, top: 0, width: 330, height: 44 }) as DOMRect;
    const over = document.createElement('dialog');
    let top: Element = over;
    const real = document.elementFromPoint;
    document.elementFromPoint = () => top;
    try {
      await wait(200);
      // A dialog that only switches the page off: the page itself is what shows there.
      top = document.documentElement;
      await wait(200);
      top = button;
      await page.press('[data-yes]');
      expect(answered).toEqual([]);
      await wait(200);
      await page.press('[data-yes]');
      expect(answered).toEqual(['yes 1']);
    } finally {
      document.elementFromPoint = real;
    }
  });

  it('does nothing on a button that was off and comes free under the finger, until it has stood free', async () => {
    let free = (): void => undefined;
    const Held = () => {
      const [off, setOff] = useState(true);
      free = () => setOff(false);
      return (
        <RequestButtons>
          <button data-yes="" disabled={off} onClick={() => answered.push('merge')} type="button">
            Merge
          </button>
        </RequestButtons>
      );
    };
    list([cardOf({ render: () => <Held /> })]);
    const page = await inFront();
    await wait(300);
    await interact(() => free());
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await wait(230);
    await page.press('[data-yes]');
    expect(answered).toEqual(['merge']);
  });

  it('counts at once on a button that stood there greyed for the person’s own typing, never while it is off for another reason', async () => {
    let set = (_off: boolean, _waits: boolean): void => undefined;
    const Typed = () => {
      const [[off, waits], put] = useState([true, true]);
      set = (nowOff, nowWaits) => put([nowOff, nowWaits]);
      return (
        <RequestButtons>
          <button
            data-waits-for-typing={waits ? '' : undefined}
            data-yes=""
            disabled={off}
            onClick={() => answered.push('send')}
            type="button"
          >
            Send
          </button>
        </RequestButtons>
      );
    };
    list([cardOf({ render: () => <Typed /> })]);
    const page = await inFront();
    await wait(300);
    await interact(() => set(false, true));
    await page.press('[data-yes]');
    expect(answered).toEqual(['send']);
    await interact(() => set(true, false));
    await wait(300);
    await interact(() => set(false, true));
    await page.press('[data-yes]');
    expect(answered).toEqual(['send']);
  });

  it('answers what was seen: a new version says that it is new and takes no press at first', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    await interact(() => list([cardOf({ version: '2' })]));
    expect(page.find('[data-request-changed]')).not.toBeNull();
    await interact(() => sees(1));
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await wait(230);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 2']);
  });
});

describe('the row of answers', () => {
  it("stands at the page's bottom when the page gives a place: the same row, once, with the same guard", async () => {
    list([cardOf()]);
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    // Not seen yet: the bottom leads to the card, it answers nothing.
    expect(page.find('[data-yes]')).toBeNull();
    expect(page.find('footer [data-request-look]')?.textContent).toBe('See the request');
    // A blink is not seen: a page that still builds shows the card until the words above it push it down.
    await interact(() => sees(1));
    await wait(40);
    await interact(() => sees(0));
    await wait(90);
    expect(page.find('[data-yes]')).toBeNull();
    expect(page.find('footer [data-request-look]')).not.toBeNull();
    await interact(() => sees(1));
    await wait(70);
    expect(page.find('footer [data-request-look]')).toBeNull();
    expect(page.root.querySelectorAll('[data-yes]')).toHaveLength(1);
    expect(page.find('footer [data-yes]')).not.toBeNull();
    await page.press('footer [data-yes]');
    expect(answered).toEqual([]);
    await wait(130);
    await page.press('footer [data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('is one sentence and no button on a device that may not answer: in the card and at the foot, seen or not', async () => {
    list([cardOf({ notHere: true })]);
    const inCard = await here();
    expect(inCard.root.textContent).toContain('What it lets through.');
    expect(inCard.root.textContent).toContain(NOT_HERE_WORDS);
    expect(inCard.root.querySelector('[data-yes], [data-no]')).toBeNull();
    await mounted?.unmount();
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    for (const share of [0, 1]) {
      await interact(() => sees(share));
      await wait(70);
      expect(page.find('footer')?.textContent).toBe(NOT_HERE_WORDS);
      expect(page.find('footer button')).toBeNull();
    }
  });

  it('comes only when the end of the card stood in sight, and the way to it brings the end', async () => {
    list([cardOf()]);
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    await interact(() => sees(1, 'card'));
    await interact(() => sees(1, 'start'));
    await wait(90);
    expect(page.find('[data-yes]')).toBeNull();
    const went: unknown[] = [];
    const end = page.find('[data-request-end]') as HTMLElement;
    end.scrollIntoView = how => void went.push(how);
    await page.press('footer [data-request-look]');
    expect(went).toEqual([{ block: 'end', behavior: 'smooth' }]);
    await interact(() => sees(1, 'end'));
    await wait(70);
    expect(page.find('footer [data-yes]')).not.toBeNull();
  });

  it('does not count as seen while the card still reads what it allows', async () => {
    let done = (): void => undefined;
    const Reads = () => {
      const [reads, setReads] = useState(true);
      done = () => setReads(false);
      useStillReading(reads);
      return null;
    };
    const card = cardOf();
    list([{ ...card, render: props => [<Reads key="reads" />, <div key="card">{card.render(props)}</div>] }]);
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    await interact(() => sees(1));
    await wait(200);
    expect(page.find('[data-yes]')).toBeNull();
    expect(page.find('footer [data-request-look]')).not.toBeNull();
    await interact(() => done());
    await wait(40);
    expect(page.find('[data-yes]')).toBeNull();
    await wait(40);
    expect(page.find('footer [data-yes]')).not.toBeNull();
  });

  it('says over the buttons at the foot what came of a press, for the end of the card may be out of sight', async () => {
    list([
      cardOf({
        render: () => (
          <RequestButtons says={<p data-refused="">Nothing was allowed.</p>}>
            <button data-yes="" type="button">
              Yes
            </button>
          </RequestButtons>
        ),
      }),
    ]);
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    // Also while the way to the request stands there: a No can be refused before the end was seen.
    expect(page.find('footer [data-refused]')).not.toBeNull();
    expect(page.find('footer [data-yes]')).toBeNull();
    await interact(() => sees(1));
    await wait(150);
    const said = page.find('footer [data-refused]') as HTMLElement;
    const yes = page.find('footer [data-yes]') as HTMLElement;
    expect(page.root.querySelectorAll('[data-refused]')).toHaveLength(1);
    expect(said.compareDocumentPosition(yes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
    expect(said.closest('[data-request-buttons]')).toBeNull();
    // A press on a button that has just moved says so there too, and nowhere else.
    const at = { top: 40 };
    yes.getBoundingClientRect = () => ({ left: 0, top: at.top, width: 330, height: 0 }) as DOMRect;
    await page.press('footer [data-yes]');
    expect(page.find('footer [data-request-note] [data-request-too-soon]')).not.toBeNull();
    expect(page.root.querySelectorAll('[data-request-too-soon]')).toHaveLength(1);
  });

  it('says it under the buttons in the card itself, so no button moves', async () => {
    list([
      cardOf({
        render: () => (
          <RequestButtons says={<p data-refused="">Nothing was allowed.</p>}>
            <button data-yes="" type="button">
              Yes
            </button>
          </RequestButtons>
        ),
      }),
    ]);
    const page = await inFront();
    const said = page.find('[data-refused]') as HTMLElement;
    const yes = page.find('[data-yes]') as HTMLElement;
    expect(yes.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  /** A kind that has an answer that gives nothing, and one that forgets where the way to the request belongs. */
  const twoAnswers = (forgets = false) =>
    cardOf({
      render: ({ onDone }) => (
        <RequestButtons>
          {look => (
            <>
              {look !== undefined && !forgets ? (
                look
              ) : (
                <button data-yes="" onClick={() => answered.push('yes')} type="button">
                  Allow
                </button>
              )}
              <button
                data-no=""
                data-request-at-once=""
                onClick={() => {
                  answered.push('no');
                  onDone();
                }}
                type="button"
              >
                No
              </button>
            </>
          )}
        </RequestButtons>
      ),
    });
  const docked = () =>
    here({}, () => <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>);

  it('has the answer that gives nothing at once, in the place where it stays; the yes comes when the end was seen', async () => {
    list([twoAnswers()]);
    const page = await docked();
    const no = page.find('footer [data-no]');
    expect([page.find('[data-yes]') === null, page.root.querySelectorAll('[data-request-look]').length]).toEqual([
      true,
      1,
    ]);
    await interact(() => sees(1));
    await wait(70);
    expect([page.find('footer [data-yes]') !== null, page.find('[data-request-look]')]).toEqual([true, null]);
    // The very same button: a finger that is down on it is not lost.
    expect(page.find('footer [data-no]')).toBe(no);
  });

  /** The window's card; `next` puts another version in its place. */
  const inWindow = async () => {
    let next = (_card: RequestCard): void => undefined;
    const Shown = ({ at }: { readonly at: HTMLElement | null }) => {
      const [card, setCard] = useState<RequestCard>(twoAnswers());
      next = setCard;
      const nothing = () => undefined;
      return <RequestBody buttonsAt={at} card={card} live onDone={nothing} onRefresh={nothing} surface="window" />;
    };
    const page = await here({}, () => <Dock>{place => <Shown at={place} />}</Dock>);
    return { ...page, next: (card: RequestCard) => next(card) };
  };

  it('draws no yes early on a page that may still build under its card: it would stand for a blink and go again', async () => {
    list([twoAnswers()]);
    const page = await docked();
    await interact(() => sees(1));
    expect([page.find('[data-yes]') === null, page.find('footer [data-request-look]') !== null]).toEqual([true, true]);
  });

  it('draws the yes of the window at once when the end is in sight from the start, and counts a press when both half seconds are over: not one after the other', async () => {
    const page = await inWindow();
    await interact(() => sees(1));
    expect([page.find('footer [data-yes]') !== null, page.find('[data-request-look]')]).toEqual([true, null]);
    // A press that came too soon, and then the one second (120 ms here) it asks for: the two half seconds ran out in it, side by side.
    await page.press('footer [data-yes]');
    expect([answered, page.find('[data-request-too-soon]') !== null]).toEqual([[], true]);
    await wait(125);
    await page.press('footer [data-yes]');
    expect(answered).toEqual(['yes']);
  });

  it('takes the yes back when the end leaves the sight before, and then draws it only once the end was seen: nothing swings', async () => {
    const page = await inWindow();
    const stands = (): string => (page.find('footer [data-yes]') === null ? 'the way' : 'the yes');
    const seen: string[] = [];
    for (const share of [1, 0, 1, 0, 1]) {
      await interact(() => sees(share));
      seen.push(stands());
    }
    expect(seen).toEqual(['the yes', 'the way', 'the way', 'the way', 'the way']);
    await wait(90);
    expect(stands()).toBe('the yes');
    // Another version begins anew, and may be longer: nothing is drawn early for it.
    await interact(() => page.next({ ...twoAnswers(), version: '2' }));
    expect(stands()).toBe('the way');
    await wait(90);
    expect([stands(), answered]).toEqual(['the yes', []]);
  });

  it('takes a No before the end was seen', async () => {
    list([twoAnswers()]);
    const page = await docked();
    // The foot comes a moment after the card, and its buttons are looked at every tenth of a second.
    await wait(200);
    await page.press('footer [data-no]');
    expect(answered).toEqual(['no']);
  });

  it('does not count the end while a picture of the card is still loading: it has no height yet', async () => {
    const card = cardOf();
    list([{ ...card, render: props => [<img alt="" key="form" />, <div key="card">{card.render(props)}</div>] }]);
    const page = await docked();
    const picture = page.find('img') as HTMLImageElement;
    let isLoaded = false;
    Object.defineProperty(picture, 'complete', { get: () => isLoaded });
    await interact(() => sees(1));
    await wait(200);
    expect(page.find('[data-yes]')).toBeNull();
    isLoaded = true;
    await wait(70);
    expect(page.find('footer [data-yes]')).not.toBeNull();
  });

  it('is read up to the place its kind names, and to its own end once that place is gone', async () => {
    let shows = (_on: boolean): void => undefined;
    const Named = ({ children }: { readonly children: ReactNode }) => {
      const [on, setOn] = useState(true);
      shows = setOn;
      return (
        <>
          <div className="relative">What it asks for.{on ? <RequestEnd /> : null}</div>
          <p>A folded picture.</p>
          {children}
        </>
      );
    };
    const card = cardOf();
    list([{ ...card, render: props => <Named>{card.render(props)}</Named> }]);
    const page = await docked();
    const brought: (string | null)[] = [];
    for (const each of page.root.querySelectorAll('[data-request-end]'))
      each.scrollIntoView = () => brought.push(each.getAttribute('data-request-end'));
    await interact(() => sees(1, 'start'));
    await wait(90);
    await page.press('footer [data-request-look]');
    expect(brought).toEqual(['kind']);
    await interact(() => sees(1, 'named'));
    await wait(90);
    expect(page.find('footer [data-yes]')).not.toBeNull();
    await mounted?.unmount();
    const other = await docked();
    await interact(() => shows(false));
    await interact(() => sees(1, 'start'));
    await interact(() => sees(1, 'named'));
    await wait(90);
    expect(other.find('footer [data-yes]')).toBeNull();
    await interact(() => sees(1, 'end'));
    await wait(90);
    expect(other.find('footer [data-yes]')).not.toBeNull();
  });

  it('stops a yes that a kind draws before the end was seen', async () => {
    list([twoAnswers(true)]);
    const page = await docked();
    await wait(200);
    await page.press('footer [data-yes]');
    expect(answered).toEqual([]);
    await interact(() => sees(1));
    await wait(230);
    await page.press('footer [data-yes]');
    expect(answered).toEqual(['yes']);
  });

  it('holds in the window too, and there a card without such a row keeps its own buttons', async () => {
    const inWindow = (card: RequestCard) =>
      here({}, () => (
        <Dock>
          {place => (
            <RequestBody
              buttonsAt={place}
              card={card}
              live
              onDone={() => undefined}
              onRefresh={() => undefined}
              surface="window"
            />
          )}
        </Dock>
      ));
    const page = await inWindow(cardOf());
    expect([page.find('[data-yes]') === null, page.find('footer [data-request-look]') !== null]).toEqual([true, true]);
    await interact(() => sees(1));
    await wait(70);
    expect([page.find('footer [data-yes]') !== null, page.find('[data-request-look]')]).toEqual([true, null]);
    await mounted?.unmount();
    const bare = await inWindow(cardOf({ render: () => <button data-send="" type="button" /> }));
    expect([bare.find('[data-send]') !== null, bare.find('footer button')]).toEqual([true, null]);
    // A form keeps its buttons in the card, whose end may lie below the edge: its line stands at the foot.
    await wait(150);
    (bare.find('[data-send]') as HTMLElement).getBoundingClientRect = () =>
      ({ left: 0, top: 40, width: 330, height: 0 }) as DOMRect;
    await bare.press('[data-send]');
    expect(bare.find('footer [data-request-too-soon]')).not.toBeNull();
    expect(bare.root.querySelectorAll('[data-request-note]')).toHaveLength(1);
    await mounted?.unmount();
    expect(await unseenFoot(twoAnswers())).toEqual({ look: true, atOnce: ['No'], other: [] });
    expect((await unseenFoot(twoAnswers(true))).other).toEqual(['Allow']);
  });

  it('leads to a card on an item that has its buttons in itself', async () => {
    list([cardOf({ render: () => <button data-send="" type="button" /> })]);
    const page = await docked();
    expect(page.find('footer [data-request-look]')).not.toBeNull();
    await interact(() => sees(1));
    await wait(70);
    expect(page.find('footer button')).toBeNull();
  });

  it('is nowhere while that place is not on the page yet', async () => {
    list([cardOf()]);
    const page = await here({ buttonsAt: null });
    expect([page.find('[data-yes]') === null, page.find('[data-kind]') === null]).toEqual([true, false]);
  });
});

describe('a card with a press of its own after its Request was answered (the Undo of a change)', () => {
  const undoCard = (patch: Partial<RequestCard> = {}): RequestCard =>
    cardOf({
      pending: false,
      afterwards: true,
      title: 'Changed Limits for ferrets',
      render: () => <p data-undo-line="">Changed. You can undo it for 8 s.</p>,
      ...patch,
    });

  it('stands in the chat, on an item and in a list, in place of the line that says the Request ended, while the machine lists it', async () => {
    for (const surface of ['chat', 'item', 'list'] as const) {
      list([undoCard()]);
      const page = await here({ surface, over: <RequestLine words="Allowed" who="you" when="3:14 PM" /> });
      expect(page.find('[data-undo-line]')?.textContent, surface).toContain('You can undo it');
      expect(page.root.textContent, surface).not.toContain('Allowed · you');
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('says nothing of "the request changed" when the open card gives way to the Undo card of the same Request', async () => {
    list([cardOf({ version: 'open-1', title: 'Change Limits for ferrets?' })]);
    const page = await here({ surface: 'chat' });
    await interact(() => list([undoCard({ version: 'gone-2' })]));
    expect(page.find('[data-undo-line]')).not.toBeNull();
    expect(page.find('[data-request-changed]')).toBeNull();
    expect(page.root.textContent).not.toContain('The request changed');
    // Another version of an open card is still said.
    await interact(() => list([cardOf({ version: 'open-3' })]));
    expect(page.find('[data-request-changed]')).not.toBeNull();
  });

  it('is there for a page that is loaded anew while the seconds run: the first list that comes has it', async () => {
    const page = await here({ surface: 'chat', over: <RequestLine words="Allowed" who="you" when="3:14 PM" /> });
    expect(page.root.textContent).toBe('Allowed · you · 3:14 PM');
    await interact(() => list([undoCard()]));
    expect(page.find('[data-undo-line]')).not.toBeNull();
    await interact(() => list([]));
    await wait(5);
    expect(page.root.textContent).toBe('Allowed · you · 3:14 PM');
  });

  it('is not a card that waits: a card without the flag, answered, leaves only the line of how it ended', async () => {
    list([undoCard({ afterwards: undefined as never })]);
    const page = await here({ surface: 'chat', over: <RequestLine words="Allowed" who="you" when="3:14 PM" /> });
    expect(page.find('[data-undo-line]')).toBeNull();
    expect(page.root.textContent).toBe('Allowed · you · 3:14 PM');
  });
});

describe('a Request that is over', () => {
  it('answered elsewhere: no press is left on it, and the record takes its place', async () => {
    list([cardOf()]);
    let end: (over: ReactNode) => void = () => undefined;
    const Page = () => {
      const [over, setOver] = useState<ReactNode>();
      end = setOver;
      return <RequestHere ask="A12" daemon={DAEMON} over={over} surface="chat" />;
    };
    const page = await here({}, () => <Page />);
    await wait(90);
    await interact(() => list([]));
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    expect(page.find('[data-kind]')?.closest('[inert]')).not.toBeNull();
    await interact(() => end(<RequestLine when="3:14 PM" who="you" words="Allowed" />));
    expect(page.root.textContent).toBe('Allowed · you · 3:14 PM');
    expect(page.find('button')).toBeNull();
  });

  it('answered here: no button stays, and the list is read again', async () => {
    list([cardOf()]);
    const page = await inFront();
    await wait(230);
    const before = reads;
    await page.press('[data-no]');
    expect(answered).toEqual(['no']);
    expect(page.find('button')).toBeNull();
    expect(reads).toBe(before + 1);
  });
});

describe('nothing stands for ever', () => {
  const real = { ...REQUEST_WAITS };
  beforeEach(() => Object.assign(REQUEST_WAITS, { gone: 80, done: 80, read: 80 }));
  afterEach(() => Object.assign(REQUEST_WAITS, real));

  it('an answer that did not count brings the card back, and so does the same thing asked again', async () => {
    const same = cardOf();
    list([same]);
    const page = await inFront();
    await wait(230);
    await page.press('[data-no]');
    expect(page.root.textContent).toBe('Answered.');
    await wait(120);
    expect(page.find('[data-kind]')).not.toBeNull();
    await interact(() => sees(1));
    await wait(230);
    await page.press('[data-no]');
    await interact(() => list([]));
    expect(page.root.textContent).toBe('Answered.');
    await interact(() => list([same]));
    expect(page.find('[data-kind]')).not.toBeNull();
  });

  it('a card that is not listed, with no record of its end, is never called over: the way to it, and the card again when it is listed', async () => {
    let went = 0;
    list([cardOf()]);
    const page = await here({ onPage: () => (went += 1) });
    for (const away of [() => list([], { failed: 1 }), () => publishRequestFeed(DAEMON, undefined)]) {
      await interact(away);
      await wait(120);
      expect(page.root.textContent).toBe('Tal wants to push the gardenOpen the request');
      await page.press('[data-request-open]');
      await interact(() => list([cardOf()]));
      expect(page.find('[data-kind]')).not.toBeNull();
    }
    expect(went).toBe(2);
  });

  it('"Reading" gives way to the request, with a machine that is away and with a kind that never answers', async () => {
    const page = await inFront();
    await interact(() => list([], { reading: 1 }));
    expect(page.find('[data-request-here="reading"]')).not.toBeNull();
    await wait(120);
    expect(page.find('[data-request-open]')).not.toBeNull();
  });
});

describe('no window over a card in front of the person', () => {
  const seen: ReadonlySet<string>[] = [];
  const Window = () => {
    seen.push(useRequestsOnScreen(DAEMON));
    return null;
  };
  const held = (): boolean => seen.at(-1)?.has('A12') === true;
  const real = REQUEST_WAITS.away;
  beforeEach(() => {
    REQUEST_WAITS.away = 60;
  });
  afterEach(() => {
    REQUEST_WAITS.away = real;
  });

  it('a card that a growing chat pushes out and brings back brings no window; one that stays out does', async () => {
    list([cardOf()]);
    await here({}, card => (
      <>
        <Window />
        {card}
      </>
    ));
    await interact(() => sees(1));
    const before = seen.length;
    await interact(() => sees(0));
    await wait(20);
    await interact(() => sees(1));
    await wait(90);
    expect(seen.slice(before).every(asks => asks.has('A12'))).toBe(true);
    await interact(() => sees(0));
    expect(held()).toBe(true);
    await wait(90);
    expect(held()).toBe(false);
  });

  it('holds while its answers stand in sight at the foot of a page, though the card itself is under the edge', async () => {
    list([cardOf()]);
    await here({}, () => (
      <>
        <Window />
        <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
      </>
    ));
    await interact(() => sees(0));
    expect(held()).toBe(false);
    await interact(() => sees(1, 'foot'));
    expect(held()).toBe(true);
    await interact(() => sees(0, 'foot'));
    await wait(90);
    expect(held()).toBe(false);
  });

  it('holds only while the card is really in sight, and never one that is only the way to the window', async () => {
    list([cardOf()]);
    await here({}, card => (
      <>
        <Window />
        {card}
      </>
    ));
    expect(held()).toBe(false);
    await interact(() => sees(1));
    expect(held()).toBe(true);
    await interact(() => sees(0.05));
    await wait(90);
    expect(held()).toBe(false);
    await interact(() => sees(1));
    const { anywhere: _, ...silent } = cardOf();
    await interact(() => list([silent]));
    expect(held()).toBe(false);
  });

  it('keeps its place after the press for as long as the list still holds the request, so the window never opens with the card just answered', async () => {
    list([cardOf()]);
    const page = await here({}, card => (
      <>
        <Window />
        {card}
      </>
    ));
    await interact(() => sees(1));
    await wait(230);
    expect(held()).toBe(true);
    const before = seen.length;
    await page.press('[data-no]');
    expect(answered).toEqual(['no']);
    expect(page.find('[data-kind]')).toBeNull();
    expect(seen.slice(before).every(asks => asks.has('A12'))).toBe(true);
    expect(held()).toBe(true);
    await interact(() => list([]));
    expect(held()).toBe(false);
  });

  it('lets go when the answer did not count: the machine still asks, the card is back, and only one in sight holds the window off', async () => {
    const real = REQUEST_WAITS.done;
    REQUEST_WAITS.done = 80;
    try {
      list([cardOf()]);
      const page = await here({}, card => (
        <>
          <Window />
          {card}
        </>
      ));
      await interact(() => sees(1));
      await wait(230);
      await page.press('[data-no]');
      await wait(120);
      // The card is back before the hold ends, so there is no moment between the two for the window.
      expect(page.find('[data-kind]')).not.toBeNull();
      expect(held()).toBe(true);
      await wait(500);
      expect(held()).toBe(false);
      await interact(() => sees(1));
      expect(held()).toBe(true);
    } finally {
      REQUEST_WAITS.done = real;
    }
  });

  it('a page that goes on at the answer takes the card away: still no window for it, until the list drops it, changes it, or somebody opens it', async () => {
    const GoesOn = () => {
      const [on, setOn] = useState(false);
      return on ? (
        <p>the next item</p>
      ) : (
        <RequestHere ask="A12" daemon={DAEMON} onAnswered={() => setOn(true)} surface="item" />
      );
    };
    const ends: (() => void)[] = [
      () => list([]),
      () => list([cardOf({ version: '2' })]),
      () => openRequest({ daemon: DAEMON, ask: 'A12' }),
    ];
    for (const end of ends) {
      forgetStoodPress();
      list([cardOf()]);
      const page = await here({}, () => (
        <>
          <Window />
          <GoesOn />
        </>
      ));
      await interact(() => sees(1));
      await wait(230);
      const before = seen.length;
      await page.press('[data-no]');
      expect(page.root.textContent).toBe('the next item');
      expect(seen.slice(before).every(asks => asks.has('A12'))).toBe(true);
      // Read again with the same card: the machine has not caught up yet.
      await interact(() => list([cardOf()]));
      expect(held()).toBe(true);
      await interact(end);
      expect(held()).toBe(false);
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('keeps its place when the record says it is over before the list does, and holds nothing once both do', async () => {
    list([cardOf()]);
    const page = await here({ over: <RequestLine words="Allowed" /> }, card => (
      <>
        <Window />
        {card}
      </>
    ));
    expect(page.root.textContent).toContain('Allowed');
    expect(held()).toBe(true);
    await interact(() => list([]));
    expect(held()).toBe(false);
  });

  it('does not hold a card on a page under a sheet', async () => {
    list([cardOf()]);
    await here({}, card => (
      <PageCoveredProvider value={true}>
        <Window />
        {card}
      </PageCoveredProvider>
    ));
    await interact(() => sees(1));
    expect(held()).toBe(false);
  });
});

describe('a card whose answers stand in its own text (a chat, a list)', () => {
  /** In these rows a button must have stood for 120 ms, and after any press the next one waits 120 ms: one second in the app. */
  const SECOND = 120;
  const inChat = async (card: RequestCard = cardOf()) => {
    list([card]);
    return await here({ surface: 'chat' });
  };
  const look = '[data-request-look]';

  for (const surface of ['chat', 'list'] as const)
    it(`gives no yes in a ${surface} while nothing of it was in sight: the way to it stands there`, async () => {
      list([cardOf()]);
      const page = await here({ surface });
      await wait(200);
      await page.press('[data-yes]');
      expect(answered).toEqual([]);
      expect(page.find('[data-yes]')).toBeNull();
      expect(page.find(look)?.textContent).toBe('See the request');
    });

  /** Whether this stands under the mark of the first line, so that a card without it in sight gives no yes. */
  const isUnderMark = (root: HTMLElement, selector: string): boolean => {
    const mark = root.querySelector('[data-request-start]') as HTMLElement;
    const line = root.querySelector(selector) as HTMLElement;
    return (mark.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  };

  for (const surface of ['chat', 'item'] as const)
    it(`begins at its heading in the ${surface}: what is asked may stand there alone`, async () => {
      list([cardOf({ title: 'Four lines on a phone' })]);
      const page = await here({ surface });
      expect(isUnderMark(page.root, 'h3')).toBe(true);
      // The rest of it in sight, the upper edge of the heading not.
      await interact(() => sees(1, 'end'));
      await wait(3 * SECOND);
      expect(page.find('[data-yes]') === null).toBe(true);
      const went: Element[] = [];
      const mark = page.find('[data-request-start]') as HTMLElement;
      mark.scrollIntoView = () => void went.push(mark);
      await page.press(look);
      expect(went).toHaveLength(1);
    });

  it('begins above the line that says that the request changed', async () => {
    const page = await inChat();
    await interact(() => sees(1));
    await interact(() => list([cardOf({ version: '2' })]));
    expect(isUnderMark(page.root, '[data-request-changed]')).toBe(true);
    await interact(() => sees(1, 'end'));
    await wait(3 * SECOND);
    expect(page.find('[data-yes]') === null).toBe(true);
  });

  it('draws no heading of its own in a list, whose row says it', async () => {
    list([cardOf()]);
    const page = await here({ surface: 'list' });
    expect([page.find('h3') === null, page.find('[data-request-start]') === null]).toEqual([true, false]);
  });

  it('gives no yes in a chat that rolled to its end, however long it stands there: its first line was never in sight', async () => {
    const page = await inChat();
    await interact(() => sees(1, 'end'));
    await wait(6 * SECOND);
    expect(page.find('[data-yes]')).toBeNull();
    expect(page.find(look)).not.toBeNull();
    expect(answered).toEqual([]);
  });

  it('gives the yes once the first line and then the end stood in sight, never both together', async () => {
    const page = await inChat();
    await interact(() => sees(1, 'start'));
    await wait(70);
    await interact(() => sees(0, 'start'));
    await wait(70);
    expect(page.find('[data-yes]')).toBeNull();
    await interact(() => sees(1, 'end'));
    await wait(2 * SECOND);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('asks nothing more of a short card that is whole in sight: its yes is drawn at once and counts after its rest', async () => {
    const page = await inChat();
    await interact(() => sees(1));
    expect(page.find('[data-yes]')).not.toBeNull();
    expect(page.find(look)).toBeNull();
    // And the tenth of a second in which the buttons are looked at.
    await wait(SECOND + 110);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  for (const [every, surface] of [36, 60, 108].flatMap(ms => [[ms, 'chat'] as const, [ms, 'foot of an item'] as const]))
    it(`takes no press of a finger that presses every ${(every * 1000) / SECOND} ms at the ${surface} while another request comes under it`, async () => {
      list([cardOf()]);
      const page =
        surface === 'chat'
          ? await here({ surface })
          : await here({}, () => (
              <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
            ));
      await interact(() => sees(1));
      await wait(2 * SECOND);
      // The first one goes, for a moment nothing stands there, and another one comes.
      await interact(() => list([]));
      await wait(every);
      await interact(() => list([cardOf({ version: '2' })]));
      await interact(() => sees(1));
      for (let press = 0; press < 12; press += 1) {
        await wait(press === 0 ? every - 1 : every);
        await page.press(page.find('[data-yes]') === null ? look : '[data-yes]');
      }
      expect(answered).toEqual([]);
      // Who stops for a second gets through.
      await wait(SECOND + 20);
      await page.press('[data-yes]');
      expect(answered).toEqual(['yes 2']);
    });

  it('lets a No through at once after a yes that came too soon', async () => {
    const page = await inChat(
      cardOf({
        render: () => (
          <RequestButtons>
            {way => (
              <>
                {way ?? (
                  <button data-yes="" onClick={() => answered.push('yes')} type="button">
                    Allow
                  </button>
                )}
                <button data-no="" data-request-at-once="" onClick={() => answered.push('no')} type="button">
                  No
                </button>
              </>
            )}
          </RequestButtons>
        ),
      }),
    );
    await interact(() => sees(1));
    await wait(80);
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await page.press('[data-no]');
    expect(answered).toEqual(['no']);
  });

  for (const [every, surface] of [36, 60, 108].flatMap(ms => [[ms, 'chat'] as const, [ms, 'window'] as const]))
    it(`gives a finger that presses every ${(every * 1000) / SECOND} ms nothing in the ${surface} where a kind has a button before its yes`, async () => {
      // "I have looked at the change as it is now", and the yes in its very place.
      const Kind = () => {
        const [looked, setLooked] = useState(false);
        return (
          <RequestButtons>
            <button data-same="" onClick={() => (looked ? answered.push('yes') : setLooked(true))} type="button">
              {looked ? 'Allow' : 'I have looked at it'}
            </button>
          </RequestButtons>
        );
      };
      const card = cardOf({ render: () => <Kind /> });
      list([card]);
      const nothing = () => undefined;
      const page =
        surface === 'chat'
          ? await here({ surface })
          : await here({}, () => (
              <Dock>
                {place => (
                  <RequestBody
                    buttonsAt={place}
                    card={card}
                    live
                    onDone={nothing}
                    onRefresh={nothing}
                    surface="window"
                  />
                )}
              </Dock>
            ));
      await interact(() => sees(1));
      await wait(2 * SECOND);
      for (let press = 0; press < 12; press += 1) {
        await page.press('[data-same]');
        await wait(every);
      }
      expect([page.find('[data-same]')?.textContent, answered]).toEqual(['Allow', []]);
      await wait(SECOND + 20);
      await page.press('[data-same]');
      expect(answered).toEqual(['yes']);
    });

  it('gives the way back of a card just allowed at once, though nothing of it is in sight: after its own half second, not by the finger that goes on', async () => {
    const after = cardOf({
      version: '2',
      pending: false,
      afterwards: true,
      render: () => (
        <RequestButtons>
          {way => (
            <>
              {way ?? (
                <button data-keep="" onClick={() => answered.push('keep')} type="button">
                  Keep
                </button>
              )}
              <button data-undo="" data-request-at-once="" onClick={() => answered.push('undo')} type="button">
                Undo
              </button>
            </>
          )}
        </RequestButtons>
      ),
    });
    const page = await inChat();
    await interact(() => sees(1));
    await wait(2 * SECOND);
    await page.press('[data-yes]');
    await interact(() => list([after]));
    await wait(20);
    await page.press('[data-undo]');
    expect([answered, page.find('[data-keep]') === null, page.find(look) !== null]).toEqual([['yes 1'], true, true]);
    // Half a second (60 ms here) and the tenth in which the buttons are looked at: no whole second, for its time runs.
    await wait(60);
    await page.press('[data-undo]');
    expect(answered).toEqual(['yes 1', 'undo']);
  });

  it('begins anew for another version, and not for the same one read in again', async () => {
    const page = await inChat();
    await interact(() => sees(1));
    await wait(2 * SECOND);
    await interact(() => sees(0));
    await interact(() => list([cardOf()]));
    expect(page.find('[data-yes]')).not.toBeNull();
    await interact(() => list([cardOf({ version: '2' })]));
    expect(page.find('[data-yes]')).toBeNull();
    await interact(() => sees(1, 'end'));
    await wait(6 * SECOND);
    expect(page.find('[data-yes]')).toBeNull();
  });

  it('leads to the first line, as the reader\u2019s own scroll, and from there to the end: never round in a circle', async () => {
    const page = await inChat();
    const went: string[] = [];
    const wheels: number[] = [];
    page.root.addEventListener('wheel', event => void wheels.push((event as WheelEvent).deltaY));
    for (const mark of ['start', 'end'])
      (page.find(`[data-request-${mark}]`) as HTMLElement).scrollIntoView = how =>
        void went.push(`${mark} ${(how as ScrollIntoViewOptions).block}`);
    await page.press(look);
    expect(went).toEqual(['start start']);
    expect(wheels).toEqual([-1]);
    await interact(() => sees(1, 'start'));
    await wait(70);
    await wait(SECOND);
    await page.press(look);
    expect(went).toEqual(['start start', 'end end']);
    expect(wheels).toEqual([-1]);
  });

  it('is reached by the keyboard: the way to it and then the yes are buttons that take the focus', async () => {
    const page = await inChat();
    page.find(look)?.focus();
    expect(document.activeElement).toBe(page.find(look));
    await interact(() => sees(1));
    await wait(2 * SECOND);
    const yes = page.find('[data-yes]');
    yes?.focus();
    expect(document.activeElement).toBe(yes);
    expect(yes?.closest('[inert]')).toBeNull();
    await interact(() => yes?.click());
    expect(answered).toEqual(['yes 1']);
  });

  /** Lays the marks out: `top` says where each stands now. */
  const laid = (root: ParentNode, top: Record<'start' | 'end', number>): void => {
    for (const mark of ['start', 'end'] as const)
      (root.querySelector(`[data-request-${mark}]`) as HTMLElement).getBoundingClientRect = () =>
        new DOMRect(0, top[mark], 300, 1);
  };

  it('does not count a first line that only rolls by, however slowly', async () => {
    const page = await inChat();
    const top = { start: 0, end: 900 };
    laid(page.root, top);
    const real = document.elementFromPoint;
    document.elementFromPoint = () => page.find('[data-kind]');
    try {
      await interact(() => sees(1, 'start'));
      for (let step = 0; step < 6; step += 1) {
        top.start -= 20;
        await wait(60);
      }
      await interact(() => sees(0, 'start'));
      await interact(() => sees(1, 'end'));
      await wait(3 * SECOND);
      expect(page.find('[data-yes]')).toBeNull();
    } finally {
      document.elementFromPoint = real;
    }
  });

  it('does not count while something lies over it', async () => {
    const page = await inChat();
    laid(page.root, { start: 0, end: 90 });
    const over = document.body.appendChild(document.createElement('div'));
    const real = document.elementFromPoint;
    let hit: Element | null = over;
    document.elementFromPoint = () => hit;
    try {
      await interact(() => sees(1));
      await wait(3 * SECOND);
      await page.press('[data-yes]');
      expect(answered).toEqual([]);
      hit = page.find('[data-kind]');
      await wait(SECOND);
      await wait(2 * SECOND);
      await page.press('[data-yes]');
      expect(answered).toEqual(['yes 1']);
    } finally {
      document.elementFromPoint = real;
      over.remove();
    }
  });

  it('shows the way and no yes once the time of a covered card is over: a button that can not count must not look awake', async () => {
    const page = await inChat();
    laid(page.root, { start: 0, end: 90 });
    const real = document.elementFromPoint;
    document.elementFromPoint = () => document.body;
    try {
      await interact(() => sees(1));
      expect(page.find('[data-yes]')).not.toBeNull();
      await wait(SECOND);
      expect([page.find('[data-yes]') === null, page.find(look) !== null]).toEqual([true, true]);
    } finally {
      document.elementFromPoint = real;
    }
  });

  it('counts under a small thing that floats in the middle, as the way to the latest message does in a chat', async () => {
    const page = await inChat();
    laid(page.root, { start: 0, end: 90 });
    const real = document.elementFromPoint;
    const kind = page.find('[data-kind]');
    // The marks are 300 wide: the middle of the lower one lies under something.
    document.elementFromPoint = (x, y) => (x === 150 && y > 50 ? document.body : kind);
    try {
      await interact(() => sees(1));
      await wait(2 * SECOND);
      await page.press('[data-yes]');
      expect(answered).toEqual(['yes 1']);
    } finally {
      document.elementFromPoint = real;
    }
  });

  it('gives a card that came by itself under a finger a whole second, at the speed of life: the press every 900 ms does not count', async () => {
    STOOD_STILL.ms = 500;
    const page = await inChat();
    await interact(() => sees(1));
    // No card heard the press before: it fell where nothing stood.
    await wait(600);
    await wait(280);
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await wait(900);
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await wait(1_100);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('gives the finger that pressed See the request a whole second at the foot of an item, at the speed of life: the yes comes into its place', async () => {
    STOOD_STILL.ms = 500;
    list([cardOf()]);
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    await interact(() => sees(1, 'start'));
    await interact(() => sees(1, 'foot'));
    await wait(600);
    await interact(() => sees(1, 'end'));
    await wait(450);
    // The end counts 50 ms after this press.
    await page.press(`footer ${look}`);
    await wait(100);
    await wait(700);
    expect(page.find('footer [data-yes]')).not.toBeNull();
    await page.press('footer [data-yes]');
    expect(answered).toEqual([]);
    await wait(1_100);
    await page.press('footer [data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('does not count an end that stood in sight while the text under its first line was still being read in', async () => {
    let ends = (): void => undefined;
    const Reads = ({ children }: { readonly children: ReactNode }) => {
      const [reads, setReads] = useState(false);
      ends = () => setReads(now => !now);
      useStillReading(reads);
      return <>{children}</>;
    };
    const base = cardOf();
    const page = await inChat({ ...base, render: props => <Reads>{base.render(props)}</Reads> });
    await interact(() => sees(1, 'start'));
    await wait(80);
    // The first line was seen. Now a part begins to read, and the end stands in sight over what is to come.
    await interact(() => ends());
    await interact(() => sees(1, 'end'));
    await wait(3 * SECOND);
    expect([page.find('[data-yes]') === null, page.find(look) !== null]).toEqual([true, true]);
    await interact(() => ends());
    await wait(80);
    expect(page.find('[data-yes]')).not.toBeNull();
  });

  it('holds a form whose answers stand in the row too when no button sent it, until the whole was in sight', async () => {
    const page = await inChat(
      cardOf({
        render: () => (
          <form
            onSubmit={event => {
              event.preventDefault();
              answered.push('sent');
            }}
          >
            <input aria-label="Its word" />
            <RequestButtons>
              <button data-yes="" type="submit">
                Allow
              </button>
            </RequestButtons>
          </form>
        ),
      }),
    );
    // As a password manager sends it.
    const send = () =>
      interact(() => void page.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await send();
    expect(answered).toEqual([]);
    await interact(() => sees(1));
    await wait(2 * SECOND);
    await send();
    expect(answered).toEqual(['sent']);
  });

  it('counts its rest from the moment it lies free: a page that closes under a finger gives the next press nothing', async () => {
    const page = await inChat();
    laid(page.root, { start: 0, end: 90 });
    const over = document.body.appendChild(document.createElement('div'));
    const real = document.elementFromPoint;
    let hit: Element | null = page.find('[data-kind]');
    document.elementFromPoint = () => hit;
    try {
      await interact(() => sees(1));
      await wait(3 * SECOND);
      const yes = page.find('[data-yes]') as HTMLElement;
      yes.getBoundingClientRect = () => new DOMRect(0, 60, 90, 44);
      hit = over;
      await wait(3 * SECOND);
      // The press that closed the page above fell on that page: no card heard it.
      hit = yes;
      for (let press = 0; press < 6; press += 1) {
        await wait(108);
        await page.press('[data-yes]');
      }
      expect(answered).toEqual([]);
      await wait(SECOND + 20);
      await page.press('[data-yes]');
      expect(answered).toEqual(['yes 1']);
    } finally {
      document.elementFromPoint = real;
      over.remove();
    }
  });

  it.each(['by itself', 'with what the person writes in it'] as const)(
    'has another end once its text grew %s, or not',
    async why => {
      const Real = globalThis.ResizeObserver;
      let resized = (): void => undefined;
      globalThis.ResizeObserver = class {
        constructor(hear: () => void) {
          resized = hear;
        }
        observe(): void {}
        disconnect(): void {}
      } as unknown as typeof ResizeObserver;
      try {
        const base = cardOf();
        const page = await inChat({
          ...base,
          render: props => [<textarea key="box" />, <div key="card">{base.render(props)}</div>],
        });
        const body = page.find('[data-request-body] > div') as HTMLElement;
        let height = 200;
        body.getBoundingClientRect = () => new DOMRect(0, 0, 300, height);
        await interact(() => sees(1));
        await wait(2 * SECOND);
        expect(page.find('[data-yes]')).not.toBeNull();
        await interact(() => resized());
        expect(page.find('[data-yes]')).not.toBeNull();
        await interact(() => sees(0, 'end'));
        height = 900;
        if (why !== 'by itself') page.find('textarea')?.focus();
        await interact(() => resized());
        if (why !== 'by itself') {
          expect(page.find('[data-yes]')).not.toBeNull();
          return;
        }
        expect(page.find('[data-yes]')).toBeNull();
        await interact(() => sees(1, 'end'));
        await wait(2 * SECOND);
        expect(page.find('[data-yes]')).not.toBeNull();
      } finally {
        globalThis.ResizeObserver = Real;
      }
    },
  );

  it('holds a form of its own too: its button and Enter in its field lead to what was not seen', async () => {
    const sent: string[] = [];
    const page = await inChat(
      cardOf({
        render: () => (
          <form
            onSubmit={event => {
              event.preventDefault();
              sent.push('sent');
            }}
          >
            <input />
            <button data-send="" type="submit">
              Send
            </button>
          </form>
        ),
      }),
    );
    let looks = 0;
    (page.find('[data-request-start]') as HTMLElement).scrollIntoView = () => {
      looks += 1;
    };
    const enter = () =>
      interact(() => page.find('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await wait(SECOND);
    await page.press('[data-send]');
    await enter();
    expect(sent).toEqual([]);
    expect(looks).toBe(2);
    await interact(() => sees(1));
    await wait(2 * SECOND);
    await enter();
    expect(sent).toEqual(['sent']);
  });
});

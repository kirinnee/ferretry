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
  RequestButtons,
  type RequestCard,
  RequestAlongProvider,
  RequestHere,
  type RequestHereProps,
  RequestLine,
  requestOpens,
  NOT_HERE_WORDS,
  STOOD_STILL,
  useRequestsOnScreen,
} from '../../../src/index.ts';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
} from '../../../src/testing/index.ts';

ensureDom();

const DAEMON = 'alpha';
/** The page's time moves only here. */
let clock: ManualClock;
const wait = (ms: number): Promise<void> =>
  interact(async () => {
    for (let spent = 0; spent < ms; spent += 1) {
      clock.advance(1);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

let answered: string[] = [];
type Seen = 'card' | 'end' | 'named' | 'foot';
let sights: ((share: number, only?: Seen) => void)[] = [];
/** The card, its end and its answers at the foot of a page come into sight, or only one of them. */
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

  it('shows its title letter by letter: what somebody says yes to may be a branch or a path', async () => {
    const title = 'Tal wants to push _old_branch_ and build/*old* to `beds`';
    list([cardOf({ title })]);
    const page = await here();
    expect(page.find('h3')?.textContent).toBe(title);
    expect(page.find('[data-request-here="card"]')?.getAttribute('aria-label')).toBe(title);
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
    const page = await here();
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    // It looks alive, so a press that did nothing says so.
    expect(page.find('[data-request-too-soon]')).not.toBeNull();
    await wait(90);
    expect(page.find('[data-kind]')?.closest('[inert]')).toBeNull();
    await page.press('[data-yes]');
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('does nothing on a button that has just moved, says so, and counts once it has stood still', async () => {
    list([cardOf()]);
    const page = await here();
    await wait(90);
    const button = page.find('[data-yes]') as HTMLElement;
    let top = 0;
    button.getBoundingClientRect = () => ({ left: 0, top, width: 330, height: 0 }) as DOMRect;
    top = 40;
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    expect(page.find('[data-request-too-soon]')?.textContent).toBe('Too soon, not sent. Press again.');
    await wait(90);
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
    const page = await here();
    const said = () => page.find('[data-request-too-soon]') !== null;
    await page.press('[data-yes]');
    await wait(5_000);
    expect(said()).toBe(true);
    await interact(() => page.find('[data-word]')?.dispatchEvent(new Event('input', { bubbles: true })));
    expect(said()).toBe(false);
    await interact(() => list([withBox('2')]));
    await page.press('[data-yes]');
    expect(said()).toBe(true);
    await interact(() => list([withBox('3')]));
    expect(said()).toBe(false);
  });

  it('says it too when the card moved the button away under the finger, for then no button gets the click', async () => {
    list([cardOf()]);
    const page = await here();
    await wait(150);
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
    const page = await here();
    await wait(150);
    const button = page.find('[data-yes]') as HTMLElement;
    await interact(() => button.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await interact(() => document.body.dispatchEvent(new Event('pointerup', { bubbles: true })));
    await page.press('[data-yes]');
    await wait(130);
    expect([answered, page.find('[data-request-too-soon]')]).toEqual([['yes 1'], null]);
  });

  it('sends nothing when another version comes under the finger or the focus, and says so', async () => {
    list([cardOf()]);
    const page = await here();
    await wait(90);
    page.find('[data-yes]')?.focus();
    await interact(() => list([cardOf({ version: '2' })]));
    // Enter on a focused button comes as a click.
    await interact(() => (document.activeElement as HTMLElement | null)?.click());
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    expect(page.find('[data-request-too-soon]')).not.toBeNull();
    await wait(90);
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
      if (foot) await interact(() => sees(1));
      await wait(150);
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
    const page = await here();
    expect(page.find('[data-request-note]')?.textContent).toBe('Read to the end first');
    await page.press('[data-yes]');
    expect(page.find('[data-request-note]')?.textContent).toBe('Too soon, not sent. Press again.');
  });

  it('counts on a button that a press draws smaller: its middle stays where it was', async () => {
    list([cardOf()]);
    const page = await here();
    const button = page.find('[data-yes]') as HTMLElement;
    let scale = 1;
    button.getBoundingClientRect = () => {
      const width = 330 * scale;
      return { left: (330 - width) / 2, top: 22, width, height: 0 } as DOMRect;
    };
    await wait(200);
    scale = 0.96;
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('counts on a button a look lifts under the mouse and pushes down under the press, and not on one that went further', async () => {
    list([cardOf()]);
    const page = await here();
    const button = page.find('[data-yes]') as HTMLElement;
    let at = -2;
    button.getBoundingClientRect = () => ({ left: at, top: at, width: 330, height: 0 }) as DOMRect;
    await wait(200);
    at = 3;
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
    await wait(90);
    at = 10;
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 1']);
  });

  it('does nothing on a button that has just come to say something else', async () => {
    list([cardOf()]);
    const page = await here();
    await wait(90);
    (page.find('[data-yes]') as HTMLElement).textContent = 'Merge';
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
  });

  it('does nothing on a card that lay under something until just now: a double tap in a window ends in the window', async () => {
    list([cardOf()]);
    const page = await here();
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
    const page = await here();
    await wait(300);
    await interact(() => free());
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await wait(90);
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
    const page = await here();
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
    const page = await here();
    await wait(90);
    await interact(() => list([cardOf({ version: '2' })]));
    expect(page.find('[data-request-changed]')).not.toBeNull();
    await page.press('[data-yes]');
    expect(answered).toEqual([]);
    await wait(90);
    await page.press('[data-yes]');
    expect(answered).toEqual(['yes 2']);
  });
});

describe('the row of answers', () => {
  it("stands at the page's bottom when the page gives a place: the same row, once, with the same half second", async () => {
    list([cardOf()]);
    const page = await here({}, () => (
      <Dock>{place => <RequestHere ask="A12" buttonsAt={place} daemon={DAEMON} surface="item" />}</Dock>
    ));
    // Nothing waits for the end of the card: the yes stands there from the start, once, with no way to the card in its place.
    expect(page.root.querySelectorAll('[data-yes]')).toHaveLength(1);
    expect(page.find('footer [data-yes]')).not.toBeNull();
    expect(page.find('[data-request-look]')).toBeNull();
    // It has not stood still yet: a press on it counts for nothing, and one after its half second counts.
    await page.press('footer [data-yes]');
    expect(answered).toEqual([]);
    await wait(90);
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
    const page = await here();
    const said = page.find('[data-refused]') as HTMLElement;
    const yes = page.find('[data-yes]') as HTMLElement;
    expect(yes.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0);
  });

  it('is nowhere while that place is not on the page yet', async () => {
    list([cardOf()]);
    const page = await here({ buttonsAt: null });
    expect([page.find('[data-yes]'), page.find('[data-kind]') === null]).toEqual([null, false]);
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
    const page = await here();
    await wait(90);
    const before = reads;
    await page.press('[data-no]');
    expect(answered).toEqual(['no']);
    expect(page.find('button')).toBeNull();
    expect(reads).toBe(before + 1);
  });
});

describe('the words in the host message box', () => {
  const around = (along: (() => (() => void) | undefined) | null) => (card: ReactNode) => (
    <RequestAlongProvider along={along}>{card}</RequestAlongProvider>
  );
  /** A card with a press the machine takes, one it answers by itself (another device decided), and one that only opens a page. */
  const kind = (): RequestCard =>
    cardOf({
      render: ({ onDone, onTaken }) => (
        <RequestButtons>
          <button data-take="" onClick={() => (onTaken?.(), onDone())} type="button">
            Take
          </button>
          <button data-elsewhere="" onClick={() => onDone()} type="button">
            Decided elsewhere
          </button>
          <button data-open="" type="button">
            Open
          </button>
        </RequestButtons>
      ),
    });

  it('are read at the press and follow it once the card says the machine took it, once', async () => {
    list([kind()]);
    const order: string[] = [];
    const asked: string[] = [];
    const page = await here(
      {},
      around(() => {
        asked.push('read');
        return () => order.push('message');
      }),
    );
    await wait(90);
    expect(asked).toEqual([]);
    await page.press('[data-take]');
    expect(asked).toHaveLength(1);
    expect(order).toEqual(['message']);
  });

  it('never follow a card that was decided on another device, or a press that only opens a page', async () => {
    list([kind()]);
    const order: string[] = [];
    const page = await here(
      {},
      around(() => () => order.push('message')),
    );
    await wait(90);
    await page.press('[data-open]');
    await page.press('[data-elsewhere]');
    expect(order).toEqual([]);
  });

  it('with nothing in the box, or no host box, the press is the answer alone', async () => {
    list([kind()]);
    const nothing = await here(
      {},
      around(() => undefined),
    );
    await wait(90);
    await nothing.press('[data-take]');
    expect(nothing.find('button')).toBeNull();
    await mounted?.unmount();
    list([kind()]);
    const none = await here({}, around(null));
    await wait(90);
    await none.press('[data-take]');
    expect(none.find('button')).toBeNull();
  });
});

describe('nothing stands for ever', () => {
  const real = { ...REQUEST_WAITS };
  beforeEach(() => Object.assign(REQUEST_WAITS, { gone: 80, done: 80, read: 80 }));
  afterEach(() => Object.assign(REQUEST_WAITS, real));

  it('an answer that did not count brings the card back, and so does the same thing asked again', async () => {
    const same = cardOf();
    list([same]);
    const page = await here();
    await wait(90);
    await page.press('[data-no]');
    expect(page.root.textContent).toBe('Answered.');
    await wait(120);
    expect(page.find('[data-kind]')).not.toBeNull();
    await wait(90);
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
    const page = await here();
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
    await wait(80);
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
      await wait(80);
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
      await wait(80);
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

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import { ReadToEnd } from '../../../src/ui/read-to-end.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const measure = (box: HTMLElement, sizes: { client: number; scroll: number; top: number }): void => {
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: sizes.client });
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: sizes.scroll });
  Object.defineProperty(box, 'scrollTop', { configurable: true, value: sizes.top });
};

describe('a text that is allowed only after its end was in sight', () => {
  it('says nothing is read while the box has no height, and the whole text is in the box', async () => {
    const heard: boolean[] = [];
    const view = await mount(<ReadToEnd text={'one\ntwo\nthree'} onRead={isRead => heard.push(isRead)} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    expect(box.textContent).toBe('one\ntwo\nthree');
    expect(heard.at(-1)).toBe(false);
    await view.unmount();
  });

  it('is read when the person scrolled to the end, and stays read after it is scrolled back or resized', async () => {
    const heard: boolean[] = [];
    const view = await mount(<ReadToEnd text="a very long command" onRead={isRead => heard.push(isRead)} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    measure(box, { client: 200, scroll: 1000, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(false);
    measure(box, { client: 200, scroll: 1000, top: 500 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(false);
    measure(box, { client: 200, scroll: 1000, top: 798 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    // Scrolled back to the top: it was read, and nothing takes that back.
    const heardBefore = heard.length;
    measure(box, { client: 200, scroll: 1000, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.length).toBe(heardBefore);
    await view.unmount();
  });

  it('a text that lacks only a little in its box gets that room, and is still not read before its end was in sight; one that lacks more, or stands on a page, stays as it is', async () => {
    for (const [lacks, page, isRoomier] of [
      [4, false, true],
      [48, false, true],
      [49, false, false],
      [700, false, false],
      [30, true, false],
    ] as const) {
      const heard: boolean[] = [];
      const view = await mount(<ReadToEnd page={page} text="a command" onRead={isRead => heard.push(isRead)} />);
      const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
      const before = box.className;
      measure(box, { client: 256, scroll: 256 + lacks, top: 0 });
      await interact(() => box.dispatchEvent(new Event('scroll')));
      expect([lacks, page, box.className !== before]).toEqual([lacks, page, isRoomier]);
      // The room alone reads nothing: the box is measured again. (Up to four pixels count as the end, as ever.)
      expect(heard.at(-1)).toBe(lacks <= 4);
      await view.unmount();
    }
  });

  it('is read at once when everything fits', async () => {
    const heard: boolean[] = [];
    const view = await mount(<ReadToEnd text="short" onRead={isRead => heard.push(isRead)} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    measure(box, { client: 120, scroll: 120, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    await view.unmount();
  });

  it('a text that fits its own box is not read while its end is below the edge of the part that scrolls, or of the window', async () => {
    const heard: boolean[] = [];
    const view = await mount(
      <div data-around="" style={{ overflowY: 'auto' }}>
        <ReadToEnd text="short" onRead={isRead => heard.push(isRead)} />
      </div>,
    );
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    const around = must(view.container.querySelector<HTMLElement>('[data-around]'), 'the part that scrolls');
    const end = must(view.container.querySelector<HTMLElement>('[data-read-end]'), 'the end');
    const stands = (element: HTMLElement, top: number, bottom: number): void => {
      element.getBoundingClientRect = () => new DOMRect(0, top, 300, bottom - top);
    };
    const putFindBack = rememberOwn(document, 'elementFromPoint');
    document.elementFromPoint = () => end;
    // Its one line stands right over the end.
    const putRectsBack = rememberOwn(Range.prototype, 'getClientRects');
    Range.prototype.getClientRects = () =>
      [new DOMRect(8, end.getBoundingClientRect().top - 20, 200, 16)] as unknown as DOMRectList;
    measure(box, { client: 120, scroll: 120, top: 0 });
    stands(around, 100, 400);
    stands(box, 330, 450);
    stands(end, 448, 449);
    const scrolled = async (): Promise<void> => {
      await interact(() => around.dispatchEvent(new Event('scroll')));
    };
    await scrolled();
    expect(heard.at(-1)).toBe(false);
    // Inside that part, but the part itself reaches below the window.
    stands(around, 100, window.innerHeight + 400);
    stands(end, window.innerHeight + 99, window.innerHeight + 100);
    await scrolled();
    expect(heard.at(-1)).toBe(false);
    stands(box, 200, 320);
    stands(end, 318, 319);
    await scrolled();
    expect(heard.at(-1)).toBe(true);
    // Seen once, it stays read when it goes out of sight again.
    stands(end, 900, 901);
    await scrolled();
    expect(heard.at(-1)).toBe(true);
    putFindBack();
    putRectsBack();
    await view.unmount();
  });

  describe('the end has to STAY in sight', () => {
    const STAYS = 500;
    let clock: ReturnType<typeof installManualClock>;
    beforeEach(() => {
      clock = installManualClock();
    });
    afterEach(() => clock.restore());
    const waits = (ms: number) => interact(() => clock.advance(ms));
    const open = async () => {
      const heard: boolean[] = [];
      const waiting: boolean[] = [];
      const view = await mount(
        <div data-around="">
          <ReadToEnd
            onRead={isRead => heard.push(isRead)}
            onStays={stays => waiting.push(stays)}
            page
            staysMs={STAYS}
            text="a long command"
          />
          <div data-foot="" />
        </div>,
      );
      const find = (what: string) => must(view.container.querySelector<HTMLElement>(what), what);
      const box = find('[data-read-to-end]');
      const end = find('[data-read-end]');
      /** What stands over the end of the text, by what the browser finds there. */
      const over = { hit: end as Element | null };
      const putFindBack = rememberOwn(document, 'elementFromPoint');
      document.elementFromPoint = () => over.hit;
      const stands = async (top: number, width = 300): Promise<void> => {
        end.getBoundingClientRect = () => new DOMRect(0, top, width, 1);
        await interact(() => box.dispatchEvent(new Event('scroll')));
      };
      /** The page moves it by itself: nobody scrolled. */
      const slides = (top: number): void => {
        end.getBoundingClientRect = () => new DOMRect(0, top, 300, 1);
      };
      measure(box, { client: 120, scroll: 120, top: 0 });
      const close = async (): Promise<void> => {
        putFindBack();
        await view.unmount();
      };
      return { heard, waiting, box, end, over, stands, slides, find, close };
    };

    it('a short text comes free by itself, with no event at all', async () => {
      const { heard, waiting, stands, close } = await open();
      await stands(100);
      expect([heard.at(-1), waiting.at(-1)]).toEqual([false, true]);
      await waits(STAYS * 2);
      expect([heard.at(-1), waiting.at(-1)]).toEqual([true, false]);
      await close();
    });

    it('one look is not enough: it takes the whole time', async () => {
      const { heard, stands, close } = await open();
      await stands(100);
      await waits(STAYS - 1);
      expect(heard).not.toContain(true);
      await waits(STAYS / 5 + 1);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    it('read while the page still puts itself in place, and pushed away by it: not read; once somebody touched it, it stays read', async () => {
      const { heard, slides, find, close } = await open();
      slides(100);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      const said = heard.length;
      await waits(STAYS);
      expect(heard.length).toBe(said);
      slides(window.innerHeight + 90);
      await waits(STAYS / 5 + 1);
      expect(heard.at(-1)).toBe(false);
      slides(100);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      // It moves and stays in sight: still read. Another part of the page that scrolls is nobody's doing.
      slides(140);
      await waits(STAYS / 5 + 1);
      expect(heard.at(-1)).toBe(true);
      await interact(() => find('[data-foot]').dispatchEvent(new Event('scroll')));
      slides(window.innerHeight + 90);
      await waits(STAYS / 5 + 1);
      expect(heard.at(-1)).toBe(false);
      slides(100);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await interact(() => document.dispatchEvent(new Event('pointerdown')));
      slides(window.innerHeight + 90);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    for (const kind of ['pointerdown', 'keydown', 'click'])
      it(`the text slid away and the page has not looked since: ${kind} looks first, and the yes is gone before the press counts`, async () => {
        const { heard, slides, close } = await open();
        const press = () => interact(() => document.dispatchEvent(new Event(kind)));
        slides(100);
        await waits(STAYS * 2);
        expect(heard.at(-1)).toBe(true);
        slides(window.innerHeight + 90);
        // The clock stands still: no look of its own.
        expect(heard.at(-1)).toBe(true);
        await press();
        expect(heard.at(-1)).toBe(false);
        // No dead end: brought back, it is read anew; a press with the end in sight takes nothing away, and holds from then on.
        slides(100);
        await waits(STAYS * 2);
        expect(heard.at(-1)).toBe(true);
        await press();
        slides(window.innerHeight + 90);
        await waits(STAYS * 2);
        await press();
        expect(heard.at(-1)).toBe(true);
        await close();
      });

    it('a page that nobody touched for a while is in place: read stays read', async () => {
      const { heard, slides, close } = await open();
      slides(100);
      await waits(STAYS * 13);
      slides(window.innerHeight + 90);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    it('the time begins only when the text stands still', async () => {
      const { heard, slides, close } = await open();
      for (let step = 0; step < 12; step += 1) {
        slides(100 + step * 4);
        await waits(STAYS / 5);
      }
      expect(heard).not.toContain(true);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    it('a page that is busy earns nothing: only the clock counts, never a scroll', async () => {
      const { heard, stands, close } = await open();
      for (let events = 0; events < 12; events += 1) await stands(100);
      expect(heard).not.toContain(true);
      // One look to see that it stands still, then the time.
      await waits(STAYS + STAYS / 5 + 1);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    it('a break begins the time anew', async () => {
      const { heard, stands, close } = await open();
      await stands(100);
      await stands(window.innerHeight + 90);
      await waits(STAYS * 2);
      expect(heard).not.toContain(true);
      await stands(100);
      expect(heard).not.toContain(true);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    it('with another part over it the time does not run; once that part is gone the text comes free by itself', async () => {
      const { heard, over, end, stands, find, close } = await open();
      await stands(100);
      over.hit = find('[data-foot]');
      await waits(STAYS * 2);
      expect(heard).not.toContain(true);
      // A dialog that switched the whole page off, and a place that is not on the screen.
      over.hit = document.body;
      await waits(STAYS * 2);
      over.hit = null;
      await waits(STAYS * 2);
      expect(heard).not.toContain(true);
      // What holds the text is no cover.
      over.hit = find('[data-around]');
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      expect(end.isConnected).toBe(true);
      await close();
    });

    it('a page in the background earns no time', async () => {
      const { heard, stands, close } = await open();
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      try {
        await stands(100);
        await waits(STAYS * 2);
        expect(heard).not.toContain(true);
      } finally {
        Reflect.deleteProperty(document, 'visibilityState');
      }
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await close();
    });

    /** Gives the words of the text a row on the screen, the text itself a room of a hundred pixels. */
    const drawn = (box: HTMLElement) => {
      const line = { top: 100 };
      const putRectsBack = rememberOwn(Range.prototype, 'getClientRects');
      const sized = document.createElement('p');
      sized.textContent = 'one';
      const low = document.createElement('p');
      low.textContent = 'two';
      box.prepend(sized, low);
      for (const part of [sized, low]) part.getBoundingClientRect = () => new DOMRect(0, line.top, 300, 20);
      Range.prototype.getClientRects = function (this: Range) {
        const own = this.startContainer.parentElement;
        const top = own === sized ? line.top : own === low ? line.top + 60 : undefined;
        return (top === undefined ? [] : [new DOMRect(8, top, 200, 16)]) as unknown as DOMRectList;
      };
      return {
        line,
        done: (): void => {
          putRectsBack();
        },
      };
    };

    it('with its first line above the edge it never comes free by itself; up and down again it does', async () => {
      const { heard, waiting, box, stands, close } = await open();
      const { line, done } = drawn(box);
      line.top = -30;
      await stands(60);
      await waits(STAYS * 4);
      expect([heard.includes(true), waiting.at(-1)]).toEqual([false, false]);
      expect(box.hasAttribute('data-read-began')).toBe(false);
      // The first line in sight, the last one not: a head over the text can take the room for both at once.
      line.top = window.innerHeight - 40;
      await stands(window.innerHeight + 40);
      await waits(STAYS);
      expect(heard).not.toContain(true);
      // The way to the end asks for this: the first line was seen.
      expect(box.hasAttribute('data-read-began')).toBe(true);
      line.top = -30;
      await stands(60);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      done();
      await close();
    });

    it('a first line that stood there for two looks alone, before the page moved it away, is not seen; one that stands for three is', async () => {
      for (const [looks, isSeen] of [
        [1, false],
        [2, false],
        [3, true],
      ] as const) {
        const { heard, box, stands, close } = await open();
        const { line, done } = drawn(box);
        // Out of sight, so nothing is counted before the row begins; the end below the edge.
        line.top = -30;
        await stands(window.innerHeight + 40);
        line.top = 100;
        await waits((STAYS / 5) * looks);
        line.top = -30;
        await stands(60);
        await waits(STAYS * 2);
        expect([looks, box.hasAttribute('data-read-began'), heard.at(-1)]).toEqual([looks, isSeen, isSeen]);
        done();
        await close();
      }
    });

    it('two looks, a break and two looks more are not three in a row', async () => {
      const { heard, box, stands, close } = await open();
      const { line, done } = drawn(box);
      line.top = -30;
      await stands(60);
      for (let time = 0; time < 3; time += 1) {
        line.top = 100;
        await waits((STAYS / 5) * 2);
        line.top = -30;
        await waits(STAYS / 5);
      }
      expect([box.hasAttribute('data-read-began'), heard.includes(true)]).toEqual([false, false]);
      done();
      await close();
    });

    it('a text that stands whole and still waits no longer for its first line: both are counted side by side', async () => {
      const { heard, waiting, box, stands, close } = await open();
      const { done } = drawn(box);
      await stands(200);
      expect([heard.at(-1), waiting.at(-1)]).toEqual([false, true]);
      await waits(STAYS - 1);
      expect(heard).not.toContain(true);
      await waits(STAYS / 5 + 1);
      expect(heard.at(-1)).toBe(true);
      done();
      await close();
    });

    it('a first line that only passes by is not seen, and content that grew asks for its first line anew', async () => {
      const { heard, box, stands, close } = await open();
      const { line, done } = drawn(box);
      await stands(200);
      line.top = -30;
      await stands(60);
      await waits(STAYS * 2);
      expect(heard).not.toContain(true);
      line.top = 100;
      await waits(STAYS / 5 + 1);
      line.top = -30;
      measure(box, { client: 400, scroll: 400, top: 0 });
      await waits(STAYS * 2);
      expect(heard).not.toContain(true);
      done();
      await close();
    });

    it('content that grows after it was read has to stay in sight anew', async () => {
      const { heard, box, stands, close } = await open();
      await stands(100);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      measure(box, { client: 400, scroll: 400, top: 0 });
      await stands(100);
      expect(heard.at(-1)).toBe(false);
      await waits(STAYS * 2);
      expect(heard.at(-1)).toBe(true);
      await close();
    });
  });

  it('belongs to one text: another text in the same box is not read until its own end was in sight', async () => {
    const heard: boolean[] = [];
    const onRead = (isRead: boolean): void => {
      heard.push(isRead);
    };
    const view = await mount(<ReadToEnd text="first long text" onRead={onRead} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    measure(box, { client: 200, scroll: 1000, top: 800 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    // The ferret writes the question again: a new box that begins at its top, not read.
    await view.render(<ReadToEnd text="second long text" onRead={onRead} />);
    const next = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the new box');
    expect(next).not.toBe(box);
    expect(next.scrollTop).toBe(0);
    measure(next, { client: 200, scroll: 1000, top: 0 });
    await interact(() => next.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(false);
    measure(next, { client: 200, scroll: 1000, top: 800 });
    await interact(() => next.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    // A short text after it: a new box; once it fits, read.
    await view.render(<ReadToEnd text="short" onRead={onRead} />);
    expect(heard.at(-1)).toBe(false);
    const last = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the last box');
    measure(last, { client: 200, scroll: 200, top: 0 });
    await interact(() => last.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    await view.unmount();
  });

  it('draws its children instead of the plain text, while the text still keys the box', async () => {
    const view = await mount(
      <ReadToEnd text="**bold** words" onRead={() => undefined}>
        <strong data-drawn="">bold</strong> words
      </ReadToEnd>,
    );
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    expect(box.querySelector('[data-drawn]')?.textContent).toBe('bold');
    expect(box.textContent).not.toContain('**');
    await view.unmount();
  });

  it('is not read any more when the content grows after it was said read (a part that loads late)', async () => {
    const heard: boolean[] = [];
    const view = await mount(
      <ReadToEnd text="loads later" onRead={isRead => heard.push(isRead)}>
        <span data-part="">short for a moment</span>
      </ReadToEnd>,
    );
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    // Everything fits: read at once.
    measure(box, { client: 120, scroll: 120, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    // The long text grows in: the box keeps its size, the content is longer, the person is at the top.
    measure(box, { client: 120, scroll: 2000, top: 0 });
    await interact(() => {
      box.appendChild(document.createElement('p'));
    });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(false);
    // Read to the new end: read again.
    measure(box, { client: 120, scroll: 2000, top: 1880 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    await view.unmount();
  });
});

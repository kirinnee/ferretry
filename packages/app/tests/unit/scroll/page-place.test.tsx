/**
 * A PAGE THAT THE SHELL'S OWN MAIN AREA SCROLLS IS FOUND WHERE IT WAS LEFT: a long design, read far down, left by a link and come back to
 * with Back, or loaded anew. The box that scrolls stands AROUND the region the shell remembers places in.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { PageScrollRegion } from '../../../src/scroll/page-scroll-region.tsx';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';
import { holdPageTime } from '../../support/page-time.ts';
import { bootApp, entryOf, manifestOf, pass, settle } from '../shell/frame-fixtures.tsx';

/** What the tab's own storage does for a reload. */
const storage = () => {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
};

/** How tall the main area's content is: what a page holds, by `data-tall` on anything in it. */
let before: readonly (readonly [object, string, PropertyDescriptor | undefined])[] = [];
/** Lays a measure over the one the page's elements have, until the row is over. */
const measures = (name: string, own: PropertyDescriptor): void => {
  for (const on of [Element.prototype, HTMLElement.prototype]) {
    before = [[on, name, Object.getOwnPropertyDescriptor(on, name)], ...before];
    Object.defineProperty(on, name, { configurable: true, ...own });
  }
};
let mounted: Mounted | undefined;
beforeEach(() => {
  before = [];
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  for (const [on, name, own] of before)
    if (own === undefined) Reflect.deleteProperty(on, name);
    else Object.defineProperty(on, name, own);
});
const measured = (): void => {
  measures('clientHeight', { get: () => 800 });
  measures('scrollHeight', {
    get(this: Element) {
      const tall = this.getAttribute('data-tall') ?? this.querySelector('[data-tall]')?.getAttribute('data-tall');
      return Number(tall ?? 800);
    },
  });
};
const box = (): HTMLElement => must(document.querySelector<HTMLElement>('.fy-main'), 'the main area');
/** The box moves and says so, as the browser does before the next frame. */
const moves = (top: number): void => {
  box().scrollTop = top;
  box().dispatchEvent(new Event('scroll'));
};
const shown = (memory: ScrollMemory, entry: string, tall: number) => (
  <main className="fy-main">
    <PageScrollRegion entryKey={entry} memory={memory}>
      <p data-tall={tall}>{entry}</p>
    </PageScrollRegion>
  </main>
);

describe('a page the main area scrolls', () => {
  const { wait } = holdPageTime();

  test('is found where it was left after Back, and a page opened afresh keeps none of it', async () => {
    const memory = new ScrollMemory(storage());
    mounted = await mount(shown(memory, 'design', 6000));
    measured();
    await interact(() => moves(2000));
    await wait(300);
    await mounted.render(shown(memory, 'short', 800));
    await interact(() => moves(0));
    await wait(300);
    expect(memory.page('short')).toEqual({ around: 0 });
    await mounted.render(shown(memory, 'design', 6000));
    expect(box().scrollTop).toBe(2000);
  });

  test('keeps the place it had when it is left before the box has come to rest', async () => {
    const memory = new ScrollMemory(storage());
    mounted = await mount(shown(memory, 'design', 6000));
    measured();
    await interact(() => moves(2000));
    await mounted.render(shown(memory, 'short', 800));
    expect(memory.page('design')).toEqual({ around: 2000 });
    await interact(() => moves(0));
    await wait(300);
    expect(memory.page('design')).toEqual({ around: 2000 });
    expect(memory.page('short')).toEqual({ around: 0 });
  });

  test('is written once the box rests, not at each step of a scroll', async () => {
    const kept = storage();
    let writes = 0;
    const setItem = (key: string, value: string): void => {
      writes += 1;
      kept.setItem(key, value);
    };
    const memory = new ScrollMemory({ ...kept, setItem });
    mounted = await mount(shown(memory, 'design', 6000));
    measured();
    for (let step = 1; step <= 10; step += 1) {
      await interact(() => moves(step * 100));
      await wait(40);
    }
    expect(writes).toBe(0);
    await wait(300);
    expect(writes).toBe(1);
    expect(memory.page('design')).toEqual({ around: 1000 });
  });

  test('keeps its old place when it was only slow, until the reader moves', async () => {
    const kept = storage();
    new ScrollMemory(kept).rememberPage('design', 'around', 2000);
    const memory = new ScrollMemory(kept);
    measured();
    mounted = await mount(shown(memory, 'design', 1300));
    await wait(10_100);
    expect(box().scrollTop).toBe(500);
    await interact(() => void box().dispatchEvent(new Event('scroll')));
    await wait(300);
    expect(memory.page('design')).toEqual({ around: 2000 });
    await interact(() => {
      box().dispatchEvent(new Event('wheel', { bubbles: true }));
      moves(400);
    });
    await wait(300);
    expect(memory.page('design')).toEqual({ around: 400 });
  });

  test('is found after a reload, as soon as its text is there', async () => {
    const kept = storage();
    new ScrollMemory(kept).rememberPage('design', 'around', 2000);
    const memory = new ScrollMemory(kept);
    measured();
    mounted = await mount(shown(memory, 'design', 800));
    expect(box().scrollTop).toBe(0);
    await wait(1_000);
    await mounted.render(shown(memory, 'design', 6000));
    await interact(() => void must(box().querySelector('[data-tall]'), 'the text').append(' and all of it'));
    await wait(5);
    expect(box().scrollTop).toBe(2000);
  });

  test('keeps the last step of a box inside the page too, under its own entry, when it is left before the next frame', async () => {
    const memory = new ScrollMemory(storage());
    const real = { ask: globalThis.requestAnimationFrame, stop: globalThis.cancelAnimationFrame };
    const frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = callback => frames.push(callback);
    globalThis.cancelAnimationFrame = () => undefined;
    const list = (entry: string) => (
      <main className="fy-main">
        <PageScrollRegion entryKey={entry} memory={memory}>
          <ul />
        </PageScrollRegion>
      </main>
    );
    const steps = (top: number): void => {
      const inside = must(document.querySelector('ul'), 'the list');
      inside.scrollTop = top;
      inside.dispatchEvent(new Event('scroll'));
    };
    try {
      mounted = await mount(list('first'));
      await interact(() => steps(120));
      await mounted.render(list('second'));
      must(document.querySelector('ul'), 'the list').scrollTop = 0;
      for (const frame of frames.splice(0)) frame(0);
      expect(memory.page('first')).toEqual({ '0': 120 });
      expect(memory.page('second')).toBeNull();
      await interact(() => steps(200));
      await mounted.render(list('third'));
      await interact(() => steps(340));
      await mounted.unmount();
      mounted = undefined;
    } finally {
      globalThis.requestAnimationFrame = real.ask;
      globalThis.cancelAnimationFrame = real.stop;
    }
    expect(memory.page('second')).toEqual({ '0': 200 });
    expect(memory.page('third')).toEqual({ '0': 340 });
  });

  test('leaves the reader alone who took the scroll bar of the box while the text was on its way', async () => {
    const kept = storage();
    new ScrollMemory(kept).rememberPage('design', 'around', 2000);
    const memory = new ScrollMemory(kept);
    measured();
    mounted = await mount(shown(memory, 'design', 800));
    await interact(() => void box().dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await mounted.render(shown(memory, 'design', 6000));
    await interact(() => void must(box().querySelector('[data-tall]'), 'the text').append(' and all of it'));
    await wait(5_000);
    expect(box().scrollTop).toBe(0);
  });
});

/**
 * A page as it is laid out: each `data-high` stands under the one before it and moves with the box. `data-high` of a chart is small until it
 * is drawn.
 */
const laidOut = (): void => {
  measured();
  const high = (each: Element): number => Number(each.getAttribute('data-high') ?? 0);
  measures('getBoundingClientRect', {
    value(this: Element) {
      if (this.matches('.fy-main')) return { top: 0, bottom: 800, height: 800, width: 400 };
      if (this.matches('[data-tall]')) {
        const height = [...this.children].reduce((sum, each) => sum + high(each), 0);
        return { top: -box().scrollTop, bottom: height - box().scrollTop, height, width: 400 };
      }
      if (!this.hasAttribute('data-high')) return { top: 0, bottom: 0, height: 0, width: 0 };
      let top = -box().scrollTop;
      for (let up = this.previousElementSibling; up !== null; up = up.previousElementSibling) top += high(up);
      return { top, bottom: top + high(this), height: high(this), width: 400 };
    },
  });
  measures('getClientRects', {
    value(this: Element) {
      return this.hasAttribute('data-high') ? [{}] : [];
    },
  });
};
const WORDS = ['one', 'two', 'three', 'four', 'five'];
const design = (memory: ScrollMemory, chart: number, words: readonly string[] = WORDS, tall = 6000) => (
  <main className="fy-main">
    <PageScrollRegion entryKey="design" memory={memory}>
      <article data-tall={tall}>
        <figure data-high={chart} />
        {words.map(word => (
          <p data-high={600} key={word}>
            {word}
          </p>
        ))}
      </article>
    </PageScrollRegion>
  </main>
);
const under = (word: string): number =>
  must(
    [...document.querySelectorAll('p')].find(each => each.textContent?.startsWith(word) === true),
    word,
  ).getBoundingClientRect().top;

describe('a page whose chart above the reader is drawn later', () => {
  const { wait } = holdPageTime();
  const readTo = async (memory: ScrollMemory, top: number): Promise<void> => {
    mounted = await mount(design(memory, 900));
    laidOut();
    await interact(() => moves(top));
    await wait(300);
  };

  test('stands at the line that was read, before the chart is drawn and after it', async () => {
    const kept = storage();
    const memory = new ScrollMemory(kept);
    await readTo(memory, 2000);
    const stood = under('three');
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    expect(under('three')).toBe(stood);
    expect(box().scrollTop).toBe(1200);
    await mounted?.render(design(memory, 900));
    await interact(
      () => void must(document.querySelector('figure'), 'the chart').append(document.createElement('svg')),
    );
    await wait(5);
    expect(under('three')).toBe(stood);
    expect(box().scrollTop).toBe(2000);
  });

  test('notes nothing on the way back: a page that is built twice finds the reader’s place both times', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    const left = memory.page('design');
    const stood = under('three');
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    await interact(() => void box().dispatchEvent(new Event('scroll')));
    await wait(300);
    expect(memory.page('design')).toEqual(left);
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    expect(under('three')).toBe(stood);
    // Once it stands, its place is the one it has now.
    await wait(600);
    expect(memory.page('design')).toEqual({ around: 1200, 'line:0.3:5': 100, 'line:0.4:4': 700 });
  });

  test('lets the reader go who scrolls on while the page is still held: what is drawn later moves nothing any more', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    expect(box().scrollTop).toBe(1200);
    expect(box().style.overflowAnchor).toBe('none');
    await interact(() => {
      box().dispatchEvent(new Event('wheel', { bubbles: true }));
      moves(1500);
    });
    // The browser, and what keeps the line under columns, hold the line from here on: one holder at a time.
    expect(box().style.overflowAnchor).toBe('');
    await mounted?.render(design(memory, 900));
    await interact(
      () => void must(document.querySelector('figure'), 'the chart').append(document.createElement('svg')),
    );
    await wait(1_000);
    expect(box().scrollTop).toBe(1500);
  });

  const draws = async (memory: ScrollMemory, high: number): Promise<void> => {
    await mounted?.render(design(memory, high));
    await interact(
      () => void must(document.querySelector('figure'), 'the chart').append(document.createElement('svg')),
    );
    await wait(5);
  };
  test('holds the line for a chart that comes after the page was quiet, and no longer once that stands', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    const stood = under('three');
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    await wait(3_000);
    await draws(memory, 900);
    expect(under('three')).toBe(stood);
    expect(box().scrollTop).toBe(2000);
    await wait(600);
    expect(box().style.overflowAnchor).toBe('');
    await draws(memory, 1_000);
    expect(box().scrollTop).toBe(2000);
  });

  test('gives the page back at the end of its patience when nothing more comes', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    await wait(10_100);
    expect(box().style.overflowAnchor).toBe('');
    await draws(memory, 900);
    expect(box().scrollTop).toBe(1200);
  });

  test('gives the page back at once when another hand than the reader’s moved it, a search in the page for one', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    await wait(1_000);
    expect(box().style.overflowAnchor).toBe('none');
    const at = box().scrollTop;
    await interact(() => moves(at - 700));
    await draws(memory, 900);
    expect(box().scrollTop).toBe(at - 700);
    expect(box().style.overflowAnchor).toBe('');
  });

  /** The line stands, the chart over it is missing, and the page was quiet. */
  const isHeld = async (memory: ScrollMemory): Promise<void> => {
    await readTo(memory, 2000);
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    await wait(1_000);
    expect(box().style.overflowAnchor).toBe('none');
  };
  test.each([
    ['somewhere in the page', () => 500],
    ['to the very end of the page', () => box().scrollHeight - box().clientHeight],
  ])('hears another hand at once, %s, and keeps where it went', async (_, to) => {
    const memory = new ScrollMemory(storage());
    await isHeld(memory);
    const at = to();
    await interact(() => moves(at));
    expect(box().style.overflowAnchor).toBe('');
    await wait(300);
    expect(memory.page('design')).toMatchObject({ around: at });
    await draws(memory, 900);
    await wait(10_000);
    expect(box().scrollTop).toBe(at);
  });

  test('leaves another hand its place when the page grows before that move was heard', async () => {
    const memory = new ScrollMemory(storage());
    await isHeld(memory);
    // A browser says that a box moved at the next frame: what is drawn in between comes first.
    box().scrollTop = 500;
    await draws(memory, 900);
    expect(box().scrollTop).toBe(500);
    expect(box().style.overflowAnchor).toBe('');
    expect(memory.page('design')).toMatchObject({ around: 500 });
  });

  test.each(['wheel', 'touchstart', 'pointerdown', 'keydown'])('is the reader’s again at the first %s', async type => {
    const memory = new ScrollMemory(storage());
    await isHeld(memory);
    const at = box().scrollTop;
    await interact(() => void box().dispatchEvent(new Event(type, { bubbles: true })));
    expect(box().style.overflowAnchor).toBe('');
    await draws(memory, 900);
    expect(box().scrollTop).toBe(at);
  });

  test('moves nothing at the end of its patience where the page is never as high again, and no frame is asked for while it is held', async () => {
    const memory = new ScrollMemory(storage());
    const real = globalThis.requestAnimationFrame;
    let asked = 0;
    await isHeld(memory);
    const at = box().scrollTop;
    globalThis.requestAnimationFrame = () => ++asked;
    try {
      await wait(10_100);
    } finally {
      globalThis.requestAnimationFrame = real;
    }
    expect(asked).toBe(0);
    expect(box().scrollTop).toBe(at);
    expect(box().style.overflowAnchor).toBe('');
  });

  test('takes the next line when the first is another one now, and the offset when none is known', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    const stood = under('four');
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100, ['one', 'two', 'three, written anew', 'four', 'five']));
    expect(under('four')).toBe(stood);
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100, ['a', 'whole', 'different', 'text!!', 'is here now']));
    expect(box().scrollTop).toBe(2000);
  });

  test('keeps the paragraphs beside a chart across the top edge, not the pieces inside it', async () => {
    const memory = new ScrollMemory(storage());
    const drawn = (pieces: number) => (
      <main className="fy-main">
        <PageScrollRegion entryKey="design" memory={memory}>
          <article data-tall={6000}>
            <figure data-high={pieces === 0 ? 900 : 1800}>
              {Array.from({ length: pieces }, (_, at) => `Bed ${at}`).map(name => (
                <span data-high={100} key={name}>
                  {name}
                </span>
              ))}
            </figure>
            {WORDS.map(word => (
              <p data-high={600} key={word}>
                {word}
              </p>
            ))}
          </article>
        </PageScrollRegion>
      </main>
    );
    mounted = await mount(drawn(18));
    laidOut();
    await interact(() => moves(1300));
    await wait(300);
    expect(memory.page('design')).toMatchObject({ around: 1300, 'line:0.1:3': 500 });
    await mounted.render(shown(memory, 'short', 800));
    await mounted.render(drawn(0));
    expect(under('one')).toBe(500);
    expect(box().scrollTop).toBe(400);
  });

  test('names the next line where one long text fills the box', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    must([...document.querySelectorAll('p')][2], 'three').setAttribute('data-high', '1800');
    await interact(() => moves(2200));
    await wait(300);
    expect(memory.page('design')).toEqual({ around: 2200, 'line:0.4:4': 1700 });
  });

  test('keeps no word of the page, and no line from before the last scroll', async () => {
    const kept = storage();
    const memory = new ScrollMemory(kept);
    await readTo(memory, 2000);
    expect(memory.page('design')).toEqual({ around: 2000, 'line:0.3:5': 100, 'line:0.4:4': 700 });
    await interact(() => moves(0));
    await wait(300);
    expect(memory.page('design')).toEqual({ around: 0, 'line:0:19': 0 });
  });

  /** A part across the top edge is drawn, or opens: what stands under it moves down and the box does not move. */
  const grows = (): void => must([...document.querySelectorAll('p')][1], 'two').setAttribute('data-high', '682');

  test('stands where the line was when it was left, not where it stood before a part in view was drawn', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    await interact(() => {
      grows();
      must(document.querySelector('figure'), 'the chart').append(document.createElement('svg'));
    });
    await wait(300);
    expect(memory.page('design')).toEqual({ around: 2000, 'line:0.3:5': 182, 'line:0.4:4': 782 });
    await mounted?.render(shown(memory, 'short', 800));
    await mounted?.render(design(memory, 100));
    expect(under('three')).toBe(182);
  });

  test('notes the lines anew also when something only has another size, and while the page changes all the time', async () => {
    const real = globalThis.ResizeObserver;
    const heard: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(changed: () => void) {
        heard.push(changed);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as never;
    try {
      const memory = new ScrollMemory(storage());
      await readTo(memory, 2000);
      grows();
      for (let step = 0; step < 6; step += 1) {
        for (const changed of heard) changed();
        await wait(50);
      }
      expect(memory.page('design')).toMatchObject({ 'line:0.3:5': 182 });
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  /** The box stops at the end of its page, as a real one does. */
  const stopsAtItsEnd = (): void => {
    let top = box().scrollTop;
    Object.defineProperty(box(), 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (to: number) => {
        top = Math.max(0, Math.min(to, box().scrollHeight - box().clientHeight));
      },
    });
  };
  const comesInParts = async (chart = 900): Promise<ScrollMemory> => {
    const memory = new ScrollMemory(storage());
    mounted = await mount(design(memory, 900, WORDS, 3900));
    laidOut();
    stopsAtItsEnd();
    await interact(() => moves(2000));
    await wait(300);
    await mounted.render(shown(memory, 'short', 800));
    await interact(() => moves(0));
    await mounted.render(design(memory, chart, WORDS.slice(0, 3), chart + 1800));
    expect(under('three')).toBe(200);
    return memory;
  };

  test('waits for the text under the line: a page too short to stand there has not come back yet', async () => {
    const memory = await comesInParts();
    await wait(1_000);
    await mounted?.render(design(memory, 900, WORDS, 3900));
    await wait(600);
    expect(under('three')).toBe(100);
    expect(memory.page('design')).toEqual({ around: 2000, 'line:0.3:5': 100, 'line:0.4:4': 700 });
  });

  test('does not take the offset for the line that is not reached yet', async () => {
    const memory = await comesInParts(1200);
    expect(box().scrollTop).toBe(2200);
    await mounted?.render(design(memory, 1200, WORDS, 4200));
    await wait(600);
    expect(under('three')).toBe(100);
    expect(box().scrollTop).toBe(2300);
  });

  test('stands at its end when the rest never comes, and keeps the place it was left at', async () => {
    const memory = await comesInParts();
    await wait(10_500);
    expect(under('three')).toBe(200);
    expect(memory.page('design')).toEqual({ around: 2000, 'line:0.3:5': 100, 'line:0.4:4': 700 });
  });

  test('measures nothing while it is unloaded, and writes the offset that was not written yet', async () => {
    const memory = new ScrollMemory(storage());
    await readTo(memory, 2000);
    grows();
    window.dispatchEvent(new Event('pagehide'));
    expect(memory.page('design')).toEqual({ around: 2000, 'line:0.3:5': 100, 'line:0.4:4': 700 });
    await interact(() => moves(2050));
    window.dispatchEvent(new Event('pagehide'));
    expect(memory.page('design')).toEqual({ around: 2050 });
  });
});

describe('Settings, which open a page at its top', () => {
  const demo = entryOf(
    manifestOf('demo', {
      ui: {
        settings: [
          { id: 'one', label: 'Tab one', order: 10, group: 'supervision' },
          { id: 'two', label: 'Tab two', order: 11, group: 'supervision' },
        ],
      },
    }),
    {
      screens: {},
      settings: { one: () => <p data-tall="6000">one</p>, two: () => <p data-tall="6000">two</p> },
    } as never,
  );
  const link = (name: string): HTMLAnchorElement =>
    must(
      [...document.querySelectorAll<HTMLAnchorElement>('.fy-settings-nav a.fy-tab')].find(
        each => each.textContent === name,
      ),
      name,
    );

  const tallBox = (): void => {
    measured();
    box().setAttribute('data-tall', '6000');
    box().style.overflowY = 'auto';
  };

  test('do so also when the box moved before they were drawn: a place alone is no reader who came back', async () => {
    const scroll = new ScrollMemory(storage());
    const path = '/d/d1/settings/demo/one';
    const app = await bootApp({ surfaces: [demo], machines: ['d1'], path, scroll, pairLater: true });
    mounted = app.view;
    await settle();
    expect(document.querySelector('.fy-settings')).toBeNull();
    tallBox();
    await interact(() => moves(300));
    await pass(300);
    expect(box().scrollTop).toBe(300);
    expect(scroll.page(String(window.history.state?.fyEntry))).toEqual({ around: 300 });
    await interact(() => app.pair('d1'));
    await settle();
    expect(link('Tab one').tabIndex).toBe(0);
    expect(document.querySelector('.fy-settings')?.getAttribute('data-settings-open')).toBe('panel');
    expect(box().scrollTop).toBe(0);
  });

  test('do so for another tab, and come back to the place a tab was left at', async () => {
    const scroll = new ScrollMemory(storage());
    const app = await bootApp({ surfaces: [demo], machines: ['d1'], path: '/d/d1/settings/demo/one', scroll });
    mounted = app.view;
    await settle();
    tallBox();
    await interact(() => moves(900));
    await settle();
    await interact(() => link('Tab two').click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/settings/demo/two');
    expect(box().scrollTop).toBe(0);
    await interact(() => window.history.back());
    await settle();
    await settle();
    expect(box().scrollTop).toBe(900);
  });
});

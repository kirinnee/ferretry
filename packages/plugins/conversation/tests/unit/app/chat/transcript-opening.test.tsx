/** An opening draws the newest pieces of a chat and the older ones behind them; the line a person reads stays where it is meanwhile. */
import { afterEach, expect, test } from 'bun:test';
import type { ChatScroll, ChatScrollSlot } from '@ferretry/app';
import { ensureDom, interact, mount, must, type Mounted } from '@ferretry/app/testing';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { pageClock } from '../../../support/app/page-clock.ts';

ensureDom();
const clock = pageClock();
const realRect = globalThis.Element.prototype.getBoundingClientRect;
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  globalThis.Element.prototype.getBoundingClientRect = realRect;
});

const rows = (length: number): TranscriptEntry[] =>
  Array.from({ length }, (_, index) => ({
    id: `r${index}`,
    kind: 'user',
    text: `Invented ${index}.`,
    records: [`r${index}`],
  }));
const drawn = (): number => must(view, 'the chat').container.querySelectorAll('[data-transcript-kind]').length;
const log = (): HTMLElement =>
  must(view?.container.querySelector<HTMLElement>('.fy-transcript') ?? undefined, 'the scroller');

/** The chat puts in one piece after the other, and React draws only when a wait ends: so time goes in short waits. */
const time = async (milliseconds: number): Promise<void> => {
  for (let left = milliseconds; left > 0; left -= 100) await clock.wait(Math.min(100, left));
};

test('an opening draws the newest rows, however many the page kept, and the older ones behind them', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} />);
  expect(drawn()).toBe(64);
  expect(view.container.textContent).toContain('Invented 319.');
  await time(900);
  expect(drawn()).toBe(64);
  await time(3_000);
  expect(drawn()).toBe(320);
  expect(view.container.querySelector('.fy-transcript-space')).toBeNull();
});

test('rows that come while the older ones wait are drawn, and none of the older ones is lost', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} />);
  await view.render(<Transcript daemonId="d" sessionId="s" entries={rows(360)} />);
  expect(view.container.textContent).toContain('Invented 359.');
  await time(4_000);
  expect(drawn()).toBe(360);
});

test('a chat that opens further up is drawn whole at once, so its kept place is the same line', async () => {
  const place = { read: () => ({ top: 500, atLatest: false }), write: () => {} };
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} readingPosition={place} />);
  expect(drawn()).toBe(320);
});

test('a row that is asked for is drawn although the older ones still wait', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} />);
  expect(view.container.textContent).not.toContain('Invented 5.');
  await interact(() => {
    log().dispatchEvent(new CustomEvent('conversation-reveal', { detail: { recordId: 'r5' } }));
  });
  expect(view.container.textContent).toContain('Invented 5.');
});

/**
 * Every drawn piece is 1,000 px high, every kept room as high as it says; the chat is 600 px high. A page held back takes
 * no room.
 */
const layOut = (): { readonly topOf: (piece: Element) => number } => {
  const scroller = log();
  const height = (element: Element): number =>
    element.matches('[data-staged]')
      ? 0
      : element.matches('[data-transcript-piece]')
        ? 1_000
        : element.matches('.fy-transcript-space')
          ? Number.parseFloat((element as HTMLElement).style.height)
          : 0;
  const topOf = (element: Element): number => {
    let top = -scroller.scrollTop;
    for (let before = element.previousElementSibling; before !== null; before = before.previousElementSibling)
      top += height(before);
    return top;
  };
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, get: () => 600 },
    scrollHeight: {
      configurable: true,
      get: () =>
        [...must(scroller.firstElementChild ?? undefined, 'the content').children].reduce(
          (sum, each) => sum + height(each),
          0,
        ),
    },
  });
  globalThis.Element.prototype.getBoundingClientRect = function (this: Element) {
    const piece = this.matches('[data-transcript-row]') ? this.closest('[data-transcript-piece]') : null;
    if (piece !== null) {
      const all = [...piece.querySelectorAll('[data-transcript-row]')];
      const each = height(piece) / all.length;
      return new DOMRect(0, topOf(piece) + all.indexOf(this) * each, 390, each);
    }
    const inside = this.matches('[data-transcript-piece], .fy-transcript-space');
    return new DOMRect(0, inside ? topOf(this) : 0, 390, inside ? height(this) : this === scroller ? 600 : 0);
  };
  return { topOf };
};

/** From the end of the chat, where it opens, a turn of the wheel up to `top`. */
const turnUpTo = async (scroller: HTMLElement, top: number): Promise<void> => {
  for (const to of [scroller.scrollHeight - 600, top])
    await interact(() => {
      if (to === top) scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -700, bubbles: true }));
      scroller.scrollTop = to;
      scroller.dispatchEvent(new Event('scroll'));
    });
};

test('the line a person reads does not move while older pieces are put in above it', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} />);
  const { topOf } = layOut();
  const scroller = log();
  await interact(() => {
    scroller.scrollTop = scroller.scrollHeight - 600;
    scroller.dispatchEvent(new Event('scroll'));
  });
  await interact(() => {
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -700, bubbles: true }));
    scroller.scrollTop -= 700;
    scroller.dispatchEvent(new Event('scroll'));
  });
  const reading = must([...scroller.querySelectorAll('[data-transcript-piece]')].at(-2), 'the piece in view');
  const before = topOf(reading);
  const began = drawn();
  const stood: number[] = [];
  for (let step = 0; step < 50; step += 1) {
    await clock.wait(100);
    stood.push(topOf(reading));
  }
  expect(drawn()).toBe(320);
  expect(began).toBeLessThan(320);
  expect([...new Set(stood)]).toEqual([before]);
});

test('an older page that is asked for ends the opening: what comes in is drawn while it is held back, and the line read stays', async () => {
  const history = (status: 'more' | 'loading') => ({ status, loadOlder: () => undefined });
  const chat = (entries: TranscriptEntry[], status: 'more' | 'loading') => (
    <Transcript daemonId="d" sessionId="s" entries={entries} history={history(status)} />
  );
  view = await mount(chat(rows(192), 'more'));
  const { topOf } = layOut();
  const scroller = log();
  await turnUpTo(scroller, 1_100);
  await clock.wait(100);
  expect(drawn()).toBeLessThan(192);
  const reading = must(scroller.querySelector('[data-transcript-piece="r32"]') ?? undefined, 'the piece in view');
  const before = topOf(reading);
  expect(before, 'the jump into rows that were not drawn yet moved nothing').toBe(-100);
  await view.render(chat(rows(192), 'loading'));
  expect(drawn()).toBe(192);
  expect(topOf(reading)).toBe(before);
  // A browser says now that the content has another height; here there is nobody to say it.
  await interact(() => {
    scroller.dispatchEvent(new Event('scroll'));
  });
  const older = rows(64).map(row => ({ ...row, id: `old-${row.id}`, records: [`old-${row.id}`] }));
  await view.render(chat([...older, ...rows(192)], 'more'));
  await time(300);
  expect(drawn()).toBe(256);
  expect(scroller.querySelector('.fy-transcript-space')).toBeNull();
  expect(topOf(reading)).toBe(before);
});

test('the older rows come although a ferret at work scrolls the chat to its end at every word', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} />);
  layOut();
  for (let word = 0; word < 40; word += 1) {
    await interact(() => {
      log().scrollTop = log().scrollHeight - 600;
      log().dispatchEvent(new Event('scroll'));
    });
    await clock.wait(100);
  }
  expect(drawn()).toBe(320);
});

test('steps that fold into a few lines do not count as a full window: older rows are drawn with them at the press', async () => {
  const steps = rows(320).map(
    (row, index): TranscriptEntry =>
      index < 200
        ? row
        : {
            id: `s${index}`,
            kind: 'tool',
            text: 'ran a tool',
            tools: [
              { key: `c${index}`, use: { name: 'Read', input: { path: 'invented.txt' } }, result: { text: 'x' } },
            ],
          },
  );
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={steps} />);
  expect(view.container.textContent).toContain('Invented 199.');
  expect(view.container.textContent).not.toContain('Invented 5.');
});

/** One chat's kept place, as the shell keeps it. */
const placeOf = (first: ChatScroll | null = null): ChatScrollSlot & { kept: ChatScroll | null } => ({
  kept: first,
  read() {
    return this.kept;
  },
  write(place) {
    this.kept = place;
  },
});
const rowNamed = (id: string): Element =>
  must(log().querySelector(`[data-transcript-row="${id}"]`) ?? undefined, `the row ${id}`);
const topOfRow = (id: string): number => rowNamed(id).getBoundingClientRect().top;
/** Turns up until the row begins `at` px under the top edge. */
const readsRow = async (id: string, at: number): Promise<void> => {
  await turnUpTo(log(), log().scrollTop + topOfRow(id) - at);
  await clock.wait(100);
};

/** The chat is closed, and with it goes the layout that was made up for it. */
const leave = async (): Promise<void> => {
  await view?.unmount();
  view = undefined;
  globalThis.Element.prototype.getBoundingClientRect = realRect;
};

test('a chat left before its older rows were drawn opens again at the line that was read, not at the pixel', async () => {
  const memory = placeOf();
  const chat = <Transcript daemonId="d" sessionId="s" entries={rows(320)} readingPosition={memory} />;
  view = await mount(chat);
  layOut();
  await readsRow('r260', 40);
  expect(topOfRow('r260')).toBe(40);
  await time(200);
  expect(drawn(), 'left while older rows still wait').toBeLessThan(320);
  const left = log().scrollTop;
  await leave();

  view = await mount(chat);
  layOut();
  await time(4_100);
  expect(drawn()).toBe(320);
  expect(topOfRow('r260')).toBe(40);
  expect(log().scrollTop).not.toBe(left);
});

test('so does one in which an older page came meanwhile, although its pieces are cut anew', async () => {
  const memory = placeOf();
  const older = rows(50).map(row => ({ ...row, id: `old-${row.id}`, records: [`old-${row.id}`] }));
  const chat = (entries: TranscriptEntry[]) => (
    <Transcript daemonId="d" sessionId="s" entries={entries} readingPosition={memory} />
  );
  view = await mount(chat(rows(192)));
  layOut();
  await time(4_000);
  await readsRow('r40', 40);
  await interact(() => {
    log().dispatchEvent(new Event('scroll'));
  });
  await view.render(chat([...older, ...rows(192)]));
  await time(300);
  await readsRow('r40', 40);
  await time(300);
  expect(rowNamed('r40').closest('[data-transcript-piece]')?.getAttribute('data-transcript-piece')).toBe('r32');
  await leave();

  view = await mount(chat([...older, ...rows(192)]));
  layOut();
  await time(4_100);
  expect(rowNamed('r40').closest('[data-transcript-piece]')?.getAttribute('data-transcript-piece')).not.toBe('r32');
  expect(topOfRow('r40')).toBe(40);
});

test('where the first row in view is gone, the next one below it is the place; where all are, the pixel is', async () => {
  const gone = { row: 'gone', at: -100 };
  for (const [kept, top] of [
    [[gone, { row: 'r64', at: 40 }], 1_960],
    [[gone], 500],
    [undefined, 500],
  ] as const) {
    const memory = placeOf({ top: 500, atLatest: false, ...(kept === undefined ? {} : { rows: kept }) });
    view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} readingPosition={memory} />);
    layOut();
    await time(4_100);
    expect(log().scrollTop).toBe(top);
    await leave();
  }
});

for (const [length, row, kept] of [
  [640, 'r300', ['r300']],
  [960, 'r300', ['r300']],
  [960, 'r100', ['r100']],
  [960, 'r320', ['gone', 'r320']],
] as const)
  test(`a chat of ${length} rows, too long to be drawn whole, opens again at the row ${kept.join(', then ')} it was left at`, async () => {
    const at = (name: string) => (name === row ? 40 : -60);
    const memory = placeOf({ top: 500, atLatest: false, rows: kept.map(name => ({ row: name, at: at(name) })) });
    view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(length)} readingPosition={memory} />);
    expect(drawn(), 'only what is near is drawn').toBeLessThan(200);
    layOut();
    await time(4_100);
    expect(topOfRow(row)).toBe(40);
    expect(drawn()).toBeLessThan(length);
  });

test('a fast switch to another chat writes no place of one under the other', async () => {
  const [one, other] = [placeOf(), placeOf()];
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(64)} readingPosition={one} />);
  layOut();
  await turnUpTo(log(), 300);
  await view.render(<Transcript daemonId="d" sessionId="t" entries={rows(64)} readingPosition={other} />);
  await time(400);
  expect(other.kept?.rows).toBeUndefined();
  expect(other.kept?.atLatest ?? true).toBe(true);
});

test('no older piece is put in while a person scrolls', async () => {
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows(320)} />);
  layOut();
  await interact(() => {
    log().scrollTop = log().scrollHeight - 600;
    log().dispatchEvent(new Event('scroll'));
  });
  await interact(() => {
    log().dispatchEvent(new WheelEvent('wheel', { deltaY: -700, bubbles: true }));
    log().scrollTop -= 700;
    log().dispatchEvent(new Event('scroll'));
  });
  await clock.wait(100); // what stands right above the reader is drawn in the next frame
  const turned = drawn();
  for (let turn = 0; turn < 20; turn += 1) {
    await interact(() => {
      log().dispatchEvent(new Event('scroll'));
    });
    await clock.wait(200);
  }
  expect(turned).toBeLessThan(320);
  expect(drawn()).toBe(turned);
  await time(4_000);
  expect(drawn()).toBe(320);
});

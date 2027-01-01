import { pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { ChatScrollSlot } from '@ferretry/app';
import { type TranscriptEntry, transcriptItems } from '../../../../app/chat/transcript-entries.ts';
import {
  followPinBlocked,
  gapFromBottom,
  JUMP_PILL_HIDE_PX,
  JUMP_PILL_SHOW_PX,
  jumpPillShown,
  jumpToLatestLabel,
  newTailRows,
  pinBlockedBySelection,
  prependedAbove,
  prependRestoreTarget,
  scrollIsByReader,
  scrollVerdict,
  turnsUp,
  TRANSCRIPT_INTENT_WINDOW_MS,
  TRANSCRIPT_REENGAGE_PX,
} from '../../../../app/chat/transcript-follow.ts';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';

// This file reads `window` in its own hooks, so it owns its DOM (a lone run has none until the first mount).
ensureDom();

const inside = { id: 'inside' } as unknown as Node;
const outside = { id: 'outside' } as unknown as Node;
const contains = (node: Node | null): boolean => node === inside;
const selection = (anchorNode: Node | null, focusNode: Node | null, isCollapsed = false, rangeCount = 1) => ({
  isCollapsed,
  rangeCount,
  anchorNode,
  focusNode,
});

const clock = pageClock();

describe('follow decisions', () => {
  test('a held selection blocks a pin only when it reaches into the transcript', () => {
    expect(pinBlockedBySelection(null, contains)).toBe(false);
    expect(pinBlockedBySelection(selection(inside, inside, true), contains)).toBe(false);
    expect(pinBlockedBySelection(selection(inside, inside, false, 0), contains)).toBe(false);
    expect(pinBlockedBySelection(selection(outside, outside), contains)).toBe(false);
    expect(pinBlockedBySelection(selection(outside, inside), contains)).toBe(true);
    expect(pinBlockedBySelection(selection(inside, outside), contains)).toBe(true);
    // A held pointer blocks on its own: the long-press window before a selection exists.
    expect(followPinBlocked(true, null, contains)).toBe(true);
    expect(followPinBlocked(false, null, contains)).toBe(false);
  });

  test('a scroll is the reader’s while a pointer is held or inside the intent window', () => {
    expect(scrollIsByReader(true, Number.NEGATIVE_INFINITY, 0)).toBe(true);
    expect(scrollIsByReader(false, 1_000, 1_000 + TRANSCRIPT_INTENT_WINDOW_MS - 1)).toBe(true);
    expect(scrollIsByReader(false, 1_000, 1_000 + TRANSCRIPT_INTENT_WINDOW_MS)).toBe(false);
  });

  test('measures the distance from the bottom, never negative', () => {
    expect(gapFromBottom({ scrollTop: 100, scrollHeight: 1_000, clientHeight: 200 })).toBe(700);
    expect(gapFromBottom({ scrollTop: 900, scrollHeight: 1_000, clientHeight: 200 })).toBe(0);
  });

  test('detaches only for a reader’s scroll-up that no shrink explains', () => {
    const memory = { lastScrollTop: 800, scrollHeight: 1_000, clientHeight: 200 };
    const up = { scrollTop: 600, scrollHeight: 1_000, clientHeight: 200 };
    expect(scrollVerdict(up, memory, { following: true, byReader: true })).toBe('detach');
    // Layout, not a person.
    expect(scrollVerdict(up, memory, { following: true, byReader: false })).toBe('stay');
    // Sub-pixel noise is not movement.
    expect(scrollVerdict({ ...up, scrollTop: 799.5 }, memory, { following: true, byReader: true })).toBe('stay');
    // The content or the viewport got shorter: scrollTop fell by itself.
    expect(scrollVerdict({ ...up, scrollHeight: 900 }, memory, { following: true, byReader: true })).toBe('stay');
    expect(scrollVerdict({ ...up, clientHeight: 150 }, memory, { following: true, byReader: true })).toBe('stay');
    // The viewport GREW and the browser clamped scrollTop to the new maximum: still not a person.
    expect(scrollVerdict({ ...up, clientHeight: 250 }, memory, { following: true, byReader: true })).toBe('stay');
  });

  test('a turn up leaves the end whatever the layout did in that frame', () => {
    // Measured in Chrome: a turn of 400 px took the pointer off the last message, and its time line of 18 px went with it.
    const memory = { lastScrollTop: 14_448, scrollHeight: 15_073, clientHeight: 625 };
    const turned = { scrollTop: 14_048, scrollHeight: 15_055, clientHeight: 625 };
    const up = { following: true, byReader: true, turnedUp: true };
    expect(scrollVerdict(turned, memory, up)).toBe('detach');
    // A gentle one, shorter than the line: the reader stands at the new end, and turned up all the same.
    expect(scrollVerdict({ ...turned, scrollTop: 14_430 }, memory, up)).toBe('detach');
    // The box of a message grows in that frame.
    expect(scrollVerdict({ ...memory, scrollTop: 14_440, clientHeight: 601 }, memory, up)).toBe('detach');
    // Nothing moved, or it was long ago.
    expect(scrollVerdict({ ...memory, scrollTop: 14_448 }, memory, up)).toBe('stay');
    expect(scrollVerdict(turned, memory, { ...up, byReader: false })).toBe('stay');
  });

  test('a turn up is the transcript’s own only where no box inside takes it, and never a zoom', () => {
    const viewport = document.createElement('div');
    viewport.innerHTML = '<p><b>words</b></p><pre><code>code</code></pre>';
    const target = must(viewport.querySelector('code'), 'the code');
    const turn = { deltaY: -4, ctrlKey: false, target };
    expect(turnsUp(turn, viewport)).toBe(true);
    must(viewport.querySelector('pre'), 'the box').scrollTop = 30;
    expect(turnsUp(turn, viewport)).toBe(false);
    expect(turnsUp({ ...turn, target: viewport.querySelector('b') }, viewport)).toBe(true);
    expect(turnsUp({ ...turn, target: viewport, ctrlKey: true }, viewport)).toBe(false);
    expect(turnsUp({ ...turn, target: viewport, deltaY: 4 }, viewport)).toBe(false);
  });

  test('re-engages inside the band only when not moving up', () => {
    const memory = { lastScrollTop: 600, scrollHeight: 1_000, clientHeight: 200 };
    const band = 1_000 - 200 - TRANSCRIPT_REENGAGE_PX;
    expect(
      scrollVerdict({ scrollTop: band, scrollHeight: 1_000, clientHeight: 200 }, memory, {
        following: false,
        byReader: true,
      }),
    ).toBe('reengage');
    expect(
      scrollVerdict({ scrollTop: band - 1, scrollHeight: 1_000, clientHeight: 200 }, memory, {
        following: false,
        byReader: true,
      }),
    ).toBe('stay');
    // Passing through the band on the way UP is leaving, not arriving.
    expect(
      scrollVerdict(
        { scrollTop: 780, scrollHeight: 1_000, clientHeight: 200 },
        { ...memory, lastScrollTop: 800 },
        {
          following: false,
          byReader: true,
        },
      ),
    ).toBe('stay');
  });

  test('counts rows that arrived at the tail', () => {
    expect(newTailRows(['a', 'b', 'c'], 'a', 1)).toBe(2);
    expect(newTailRows(['a', 'b'], 'b', 2)).toBe(0);
    expect(newTailRows([], 'b', 2)).toBe(0);
    expect(newTailRows(['a'], null, 0)).toBe(0);
    // A row that went away adds nothing to read.
    expect(newTailRows(['a', 'c'], 'b', 3)).toBe(0);
    // The old last row is gone but the list grew: at least one is new.
    expect(newTailRows(['x', 'y', 'z'], 'b', 2)).toBe(1);
  });

  test('a prepend is rows above a first row that is still there', () => {
    expect(prependedAbove(['old', 'a', 'b'], 'a')).toBe(true);
    expect(prependedAbove(['a', 'b'], 'a')).toBe(false);
    expect(prependedAbove(['b', 'c'], 'a')).toBe(false);
    expect(prependedAbove(['a'], null)).toBe(false);
  });

  test('restores the gap from the bottom, and never moves the reader up', () => {
    expect(prependRestoreTarget({ scrollTop: 100, scrollHeight: 2_000, clientHeight: 200 }, 300)).toBe(1_500);
    expect(prependRestoreTarget({ scrollTop: 1_600, scrollHeight: 2_000, clientHeight: 200 }, 300)).toBeUndefined();
    expect(prependRestoreTarget({ scrollTop: 100, scrollHeight: 2_000, clientHeight: 200 }, 0)).toBeUndefined();
  });

  test('labels the pill with a count only when there is one', () => {
    expect(jumpToLatestLabel(0)).toBe('Jump to latest');
    expect(jumpToLatestLabel(3)).toBe('3 new — jump to latest');
  });

  test('the pill takes more distance to appear than to leave, so drift near the tail never toggles it', () => {
    expect(jumpPillShown(false, false, 500)).toBe(false);
    expect(jumpPillShown(true, false, 500)).toBe(false);
    expect(jumpPillShown(false, true, JUMP_PILL_SHOW_PX)).toBe(false);
    expect(jumpPillShown(false, true, JUMP_PILL_SHOW_PX + 1)).toBe(true);
    expect(jumpPillShown(true, true, JUMP_PILL_SHOW_PX)).toBe(true);
    expect(jumpPillShown(true, true, JUMP_PILL_HIDE_PX + 1)).toBe(true);
    expect(jumpPillShown(true, true, JUMP_PILL_HIDE_PX)).toBe(false);
  });
});

describe('transcriptItems', () => {
  test('drops every notice but an alert and threads the visible row before each', () => {
    const entries: readonly TranscriptEntry[] = [
      { id: 'u', kind: 'user', text: 'where?' },
      { id: 'n', kind: 'notice', text: 'in=2 out=3' },
      { id: 'e', kind: 'notice', text: 'E1', alert: true },
      { id: 'a', kind: 'assistant', text: 'here' },
    ];
    expect(transcriptItems(entries).map(item => [item.entry.id, item.previous?.id])).toEqual([
      ['u', undefined],
      ['e', 'u'],
      ['a', 'e'],
    ]);
  });
});

// ---- the component, against a real DOM ----------------------------------------------------------

const rows = (count: number, prefix = 'row'): TranscriptEntry[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    kind: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    text: `${prefix} ${index}`,
  }));

/** happy-dom has no layout, so the scroller's height is stated — and can grow. */
const metrics = { scrollHeight: 2_000, clientHeight: 400 };
const scroller = (view: Mounted): HTMLElement => {
  const element = must(view.container.querySelector<HTMLElement>('[role="log"]'), 'the transcript scroller');
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => metrics.scrollHeight });
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => metrics.clientHeight });
  return element;
};
const pill = (view: Mounted): HTMLButtonElement | null => view.container.querySelector('.fy-jump-latest');
const scrollTo = async (element: HTMLElement, top: number): Promise<void> => {
  element.scrollTop = top;
  await interact(() => element.dispatchEvent(new Event('scroll')));
};
/** A reader's scroll: a wheel tick first, which is the input that proves it was them. */
const readerScroll = async (element: HTMLElement, top: number): Promise<void> => {
  await interact(() => element.dispatchEvent(new Event('wheel')));
  await scrollTo(element, top);
};
/** The wheel, up or down, and where the browser stands after it. */
const wheelTo = async (element: HTMLElement, deltaY: number, top: number): Promise<void> => {
  await interact(() => element.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true })));
  await scrollTo(element, top);
};
const wait = (ms: number) => clock.wait(ms);

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  metrics.scrollHeight = 2_000;
  metrics.clientHeight = 400;
  window.getSelection()?.removeAllRanges();
});

/** Mounts, sizes the scroller, then re-renders once so the open pin sees the stated height. */
const open = async (
  entries: readonly TranscriptEntry[],
  props: { busy?: boolean; pinSignal?: number; readingPosition?: ChatScrollSlot } = {},
) => {
  const view = await mount(<Transcript daemonId="d" entries={entries} sessionId="s" {...props} />);
  mounted = view;
  const element = scroller(view);
  await view.render(<Transcript daemonId="d" entries={[...entries]} sessionId="s" {...props} />);
  return { view, element };
};

describe('Transcript follow', () => {
  test('opens at the latest message and stays there as rows arrive', async () => {
    const first = rows(4);
    const { view, element } = await open(first, { busy: true });
    expect(element.getAttribute('aria-live')).toBe('polite');
    // The working line stands at the box now (the dock's work place), never at the tail of the log.
    expect(view.container.textContent).not.toContain('Working');
    expect(element.scrollTop).toBe(2_000);
    metrics.scrollHeight = 2_400;
    await view.render(<Transcript busy daemonId="d" entries={[...first, ...rows(1, 'next')]} sessionId="s" />);
    expect(element.scrollTop).toBe(2_400);
    expect(pill(view)).toBeNull();
  });

  test('layout moving scrollTop is not the reader, and does not detach', async () => {
    const { view, element } = await open(rows(4));
    await scrollTo(element, 900);
    expect(pill(view)).toBeNull();
  });

  test('a reader scrolling up detaches, counts what arrives, and the pill brings them back', async () => {
    const first = rows(4);
    const { view, element } = await open(first);
    await readerScroll(element, 600);
    expect(must(pill(view), 'the pill').textContent).toBe('Jump to latest');

    metrics.scrollHeight = 2_600;
    await view.render(<Transcript daemonId="d" entries={[...first, ...rows(2, 'new')]} sessionId="s" />);
    expect(element.scrollTop).toBe(600);
    expect(must(pill(view), 'the pill').textContent).toBe('2 new — jump to latest');

    await interact(() => must(pill(view), 'the pill').click());
    expect(element.scrollTop).toBe(2_600);
    expect(pill(view)).toBeNull();
  });

  // The last message is a line shorter once the pointer has left it, in the very frame of the turn.
  const FIRST = rows(4);
  const atTheEnd = async () => {
    const { view, element } = await open(FIRST);
    await scrollTo(element, 1_600);
    return { view, element };
  };
  /** Two messages come; whether the reader stood still. */
  const twoCome = async (view: Mounted): Promise<void> => {
    metrics.scrollHeight = 2_600;
    await view.render(<Transcript daemonId="d" entries={[...FIRST, ...rows(2, 'new')]} sessionId="s" />);
  };

  test('a turn of the wheel leaves the end although the last message got shorter under it', async () => {
    const { view, element } = await atTheEnd();
    metrics.scrollHeight = 1_982;
    await wheelTo(element, -400, 1_200);
    await twoCome(view);
    expect(element.scrollTop).toBe(1_200);
    expect(must(pill(view), 'the pill').textContent).toBe('2 new — jump to latest');
  });

  test('so does a gentle turn, shorter than the line that went', async () => {
    const { view, element } = await atTheEnd();
    metrics.scrollHeight = 1_982;
    await wheelTo(element, -5, 1_582);
    await twoCome(view);
    expect(element.scrollTop).toBe(1_582);
  });

  test('so does a key that leads up', async () => {
    const { view, element } = await atTheEnd();
    metrics.scrollHeight = 1_982;
    await interact(() => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })));
    await scrollTo(element, 1_300);
    await twoCome(view);
    expect(element.scrollTop).toBe(1_300);
  });

  test('a key that leads up somewhere else on the page is not a way up in the chat', async () => {
    const { view, element } = await atTheEnd();
    const menu = document.body.appendChild(document.createElement('div'));
    try {
      await interact(() => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
      metrics.scrollHeight = 1_982;
      await scrollTo(element, 1_582);
      await twoCome(view);
      expect(element.scrollTop).toBe(2_600);
    } finally {
      menu.remove();
    }
  });

  test('a slow finger: the first small move may go with the line, the next one leaves the end', async () => {
    const { view, element } = await atTheEnd();
    await interact(() => element.dispatchEvent(new Event('pointerdown')));
    metrics.scrollHeight = 1_982;
    await scrollTo(element, 1_580);
    await scrollTo(element, 1_576);
    await interact(() => window.dispatchEvent(new Event('pointerup')));
    // The lifted finger has settled: what stands still while it is down is drawn, and a reader at the end is put back there.
    await interact(() => wait(260));
    await twoCome(view);
    expect(element.scrollTop).toBe(1_576);
  });

  test('a footer that goes just after a turn down leaves the reader at the end', async () => {
    const { view, element } = await atTheEnd();
    await wheelTo(element, 40, element.scrollTop);
    metrics.scrollHeight = 1_900;
    await scrollTo(element, 1_500);
    await twoCome(view);
    expect(element.scrollTop).toBe(2_600);
  });

  test('scrolling back into the band re-engages follow and lands on the tail', async () => {
    const { view, element } = await open(rows(4));
    await readerScroll(element, 600);
    expect(pill(view)).not.toBeNull();
    await scrollTo(element, 2_000 - 400 - TRANSCRIPT_REENGAGE_PX);
    expect(pill(view)).toBeNull();
    expect(element.scrollTop).toBe(2_000);
  });

  test('a nudge within reach of the tail detaches without showing the pill, and the pill row exists only with the pill', async () => {
    const { view, element } = await open(rows(4));
    expect(view.container.querySelectorAll('.fy-jump-latest-shell')).toHaveLength(0);
    await readerScroll(element, 2_000 - 400 - 10);
    expect(pill(view)).toBeNull();
    await readerScroll(element, 600);
    expect(pill(view)).not.toBeNull();
    expect(view.container.querySelectorAll('.fy-jump-latest-shell')).toHaveLength(1);
  });

  test('a send (a bumped pinSignal) and a session switch both return a detached reader to the tail', async () => {
    const first = rows(4);
    const { view, element } = await open(first, { pinSignal: 0 });
    await readerScroll(element, 600);
    await view.render(<Transcript daemonId="d" entries={first} pinSignal={1} sessionId="s" />);
    expect(element.scrollTop).toBe(2_000);
    expect(pill(view)).toBeNull();

    await readerScroll(element, 600);
    await view.render(<Transcript daemonId="other" entries={rows(5, 'other')} pinSignal={1} sessionId="s" />);
    expect(element.scrollTop).toBe(2_000);
    expect(pill(view)).toBeNull();
  });

  test('rows prepended above a detached reader keep their distance from the bottom', async () => {
    const first = rows(4);
    const { view, element } = await open(first);
    await readerScroll(element, 600);
    // gap from the bottom was 2000 - 600 - 400 = 1000.
    metrics.scrollHeight = 3_000;
    await view.render(<Transcript daemonId="d" entries={[...rows(3, 'older'), ...first]} sessionId="s" />);
    expect(element.scrollTop).toBe(1_600);
  });

  test('a held pointer stops the pin until it is released, then the tail is resumed', async () => {
    const first = rows(4);
    const { view, element } = await open(first);
    await interact(() => element.dispatchEvent(new Event('pointerdown')));
    metrics.scrollHeight = 2_300;
    await view.render(<Transcript daemonId="d" entries={[...first, ...rows(1, 'later')]} sessionId="s" />);
    expect(element.scrollTop).toBe(2_000);
    await interact(() => window.dispatchEvent(new Event('pointerup')));
    // A second release restarts the settle timer rather than stacking another.
    await interact(() => window.dispatchEvent(new Event('blur')));
    await interact(() => wait(260));
    expect(element.scrollTop).toBe(2_300);
  });

  test('a held selection in the transcript stops the pin; clearing it resumes the tail', async () => {
    const first = rows(4);
    const { view, element } = await open(first);
    const range = document.createRange();
    range.selectNodeContents(must(element.querySelector('p'), 'a row'));
    await interact(() => window.getSelection()?.addRange(range));
    metrics.scrollHeight = 2_200;
    await view.render(<Transcript daemonId="d" entries={[...first, ...rows(1, 'later')]} sessionId="s" />);
    expect(element.scrollTop).toBe(2_000);
    await interact(() => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(element.scrollTop).toBe(2_200);
  });

  test('a scrolling key is reader intent; the same key typed in a field is not', async () => {
    const { view, element } = await open(rows(4));
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    try {
      await interact(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })));
      await scrollTo(element, 900);
      expect(pill(view)).toBeNull();
      await interact(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      await scrollTo(element, 800);
      expect(pill(view)).toBeNull();
      await interact(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })));
      await scrollTo(element, 500);
      expect(pill(view)).not.toBeNull();
    } finally {
      field.remove();
    }
  });

  test('Enter on something in the chat that leads up lets it go, as a finger does: what comes after does not pull it back', async () => {
    const first = rows(4);
    const { view, element } = await open(first);
    const row = must(element.querySelector('p'), 'a row');
    await interact(() => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await scrollTo(element, 900);
    expect(pill(view)).not.toBeNull();
    metrics.scrollHeight = 2_300;
    await view.render(<Transcript daemonId="d" entries={[...first, ...rows(1, 'later')]} sessionId="s" />);
    expect(element.scrollTop).toBe(900);
  });

  test('a click alone on something in the chat (a screen reader, a voice) lets it go when it leads up; one beside the chat never does', async () => {
    const first = rows(4);
    const { view, element } = await open(first);
    const later = async (entries: TranscriptEntry[], height: number): Promise<void> => {
      metrics.scrollHeight = height;
      await view.render(<Transcript daemonId="d" entries={entries} sessionId="s" />);
    };
    // Beside the chat: whatever moves it then was not the reader.
    await interact(() => document.body.click());
    await scrollTo(element, 900);
    expect(pill(view)).toBeNull();
    await later([...first, ...rows(1, 'later')], 2_300);
    expect(element.scrollTop).toBe(2_300);
    // In it, and it leads nowhere: the chat goes on following.
    const row = must(element.querySelector('p'), 'a row');
    await interact(() => row.click());
    await later([...first, ...rows(2, 'later')], 2_600);
    expect(element.scrollTop).toBe(2_600);
    // In it, and it leads up.
    await interact(() => row.click());
    await scrollTo(element, 900);
    expect(pill(view)).not.toBeNull();
    await later([...first, ...rows(3, 'later')], 2_900);
    expect(element.scrollTop).toBe(900);
  });

  test('a resize re-pins a following reader and only re-measures a detached one', async () => {
    const original = globalThis.ResizeObserver;
    const callbacks: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    try {
      const { view, element } = await open(rows(4));
      metrics.scrollHeight = 2_500;
      await interact(() => {
        for (const callback of callbacks) callback();
      });
      expect(element.scrollTop).toBe(2_500);

      await readerScroll(element, 700);
      metrics.scrollHeight = 2_800;
      await interact(() => {
        for (const callback of callbacks) callback();
      });
      expect(element.scrollTop).toBe(700);
      expect(pill(view)).not.toBeNull();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});

describe('Transcript reading position', () => {
  const slot = (saved: { top: number; atLatest: boolean } | null) => {
    const written: { top: number; atLatest: boolean }[] = [];
    return {
      written,
      memory: { read: () => saved, write: (position: { top: number; atLatest: boolean }) => written.push(position) },
    };
  };

  test('a session left scrolled up opens at that spot, detached, with Jump to latest on offer', async () => {
    // Arrange
    const { memory } = slot({ top: 600, atLatest: false });

    // Act
    const { view, element } = await open(rows(4), { readingPosition: memory });

    // Assert
    expect(element.scrollTop).toBe(600);
    expect(must(pill(view), 'the pill').textContent).toBe('Jump to latest');
  });

  test.each([
    { subject: 'left at the latest', input: { top: 600, atLatest: true } },
    { subject: 'never opened', input: null },
  ])('a session $subject opens at the latest with no pill', async ({ input }) => {
    // Arrange
    const { memory } = slot(input);

    // Act
    const { view, element } = await open(rows(4), { readingPosition: memory });

    // Assert
    expect(element.scrollTop).toBe(2_000);
    expect(pill(view)).toBeNull();
  });

  test('records where the reader settles', async () => {
    // Arrange
    const { memory, written } = slot(null);
    const { element } = await open(rows(4), { readingPosition: memory });

    // Act
    await readerScroll(element, 600);
    await interact(() => wait(200));

    // Assert
    expect(written.at(-1)).toEqual({ top: 600, atLatest: false });
  });
});

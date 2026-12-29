import { describe, expect, it } from 'bun:test';
import type { CDPSession, Page } from 'playwright-core';
import type { BrowserCapture } from '../../../daemon/worker/capture/index.ts';
import { PageDocuments } from '../../../daemon/worker/page-documents.ts';
import { Screencasts } from '../../../daemon/worker/screencasts.ts';

/** A tab whose first-frame scan can be held open, and whose Chrome session counts its listeners. */
function rig(options: { refuseStart?: boolean; refuseLastFrameOption?: boolean; scale?: number } = {}) {
  const tab = {
    closed: false,
    broken: false,
    instant: false,
    shown: false,
    guarded: false,
    resizes: 0,
    /** What a screenshot shows, and what it and a look at a picture wait for. */
    crisp: 'crisp',
    checking: undefined as Promise<void> | undefined,
  };
  const clock = { now: 0 };
  const sent: string[] = [];
  const starts: Record<string, unknown>[] = [];
  const events: Array<{ readonly type: string; readonly pageId?: unknown }> = [];
  const listeners = new Set<unknown>();
  const session = {
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push(method);
      if (method === 'Page.startScreencast') starts.push(params ?? {});
      if (
        method === 'Page.startScreencast' &&
        options.refuseLastFrameOption === true &&
        params?.['sendLastFrame'] !== undefined
      )
        throw new Error('Invalid parameters');
      if (method === 'Page.startScreencast' && options.refuseStart === true) throw new Error('Target closed');
    },
    on: (_: string, listener: unknown) => void listeners.add(listener),
    off: (_: string, listener: unknown) => void listeners.delete(listener),
  } as unknown as CDPSession;
  const scans: Array<() => void> = [];
  const ended: Page[] = [];
  const replaced: Page[] = [];
  const documents = new PageDocuments(() => clock.now + 1);
  const timers: Array<{ readonly work: () => void; readonly milliseconds: number; cleared: boolean }> = [];
  let tail: Promise<unknown> = Promise.resolve();
  const capture = {
    write: async (_: Page, work: () => Promise<void>) => await work(),
    prepareFrames: async () => await new Promise<void>(resolve => (tab.instant ? resolve() : scans.push(resolve))),
    frame: async (_page: Page, data: string) => {
      await tab.checking;
      if (!tab.shown) throw new Error('withheld');
      return data;
    },
    sharpFrame: async () => {
      const crisp = tab.crisp;
      await tab.checking;
      return crisp;
    },
    paintsOwnPixels: () => tab.guarded,
    framesEnded: (page: Page) => void ended.push(page),
    documentReplaced: (page: Page) => void replaced.push(page),
  } as unknown as BrowserCapture;
  const casts = new Screencasts({
    now: () => clock.now,
    timers: {
      set: (work, milliseconds) => {
        const timer = { work, milliseconds, cleared: false };
        timers.push(timer);
        return timer;
      },
      clear: timer => {
        (timer as (typeof timers)[number]).cleared = true;
      },
    },
    capture,
    documents,
    id: () => 'page-1',
    session: async () => session,
    viewport: () => ({ width: 390, height: 700, ...(options.scale === undefined ? {} : { scale: options.scale }) }),
    applyViewport: async () => {
      tab.resizes += 1;
      if (tab.broken) throw new Error('the page cannot be resized');
    },
    queue: async (_, work) => {
      const run = work();
      tail = run.catch(() => undefined);
      await run;
    },
    send: event => void events.push(event as (typeof events)[number]),
  });
  const stops = () => events.filter(event => event.type === 'screencast-stopped');
  const page = { isClosed: () => tab.closed } as unknown as Page;
  const scanning = async (count: number) => {
    for (let n = 0; n < 50 && scans.length < count; n += 1) await Promise.resolve();
    expect(scans).toHaveLength(count);
  };
  /** The waits of the asks still pending; `fire` lets them pass and the work they queue finish. */
  const pending = () => timers.filter(timer => !timer.cleared).map(timer => timer.milliseconds);
  const fire = async (upTo = Number.POSITIVE_INFINITY) => {
    const due = timers.filter(timer => timer.milliseconds <= upTo);
    timers.splice(0, timers.length, ...timers.filter(timer => !due.includes(timer)));
    for (const timer of due) if (!timer.cleared) timer.work();
    await tail;
  };
  /** A page somebody watches, whose scans answer at once from here on. */
  const watch = async () => {
    tab.instant = true;
    await casts.start(page, VIEWPORT);
  };
  /** Chrome sends the cast a frame, and the guard withholds it. */
  const withheldFrame = async () => {
    for (const listener of listeners) (listener as (event: unknown) => void)({ data: 'pixels', metadata: {} });
    for (let n = 0; n < 20; n += 1) await Promise.resolve();
  };
  /** Chrome hands the cast one picture: its data, the id to acknowledge, and the stamp it put on it. */
  const picture = async (data: string, sessionId: number, timestamp?: number, size: object = {}) => {
    for (const listener of listeners)
      (listener as (event: unknown) => void)({
        data,
        sessionId,
        metadata: timestamp === undefined ? size : { timestamp, ...size },
      });
    for (let n = 0; n < 20; n += 1) await Promise.resolve();
  };
  const pictures = () =>
    events
      .filter(event => event.type === 'screencast-frame')
      .map(event => (event as unknown as { dataBase64: string }).dataBase64);
  return {
    starts,
    picture,
    pictures,
    casts,
    documents,
    replaced,
    page,
    tab,
    scans,
    scanning,
    listeners,
    sent,
    ended,
    pending,
    fire,
    watch,
    withheldFrame,
    clock,
    /** Chrome hands the cast one frame, with the id it wants acknowledged. */
    frame: async (sessionId: number) => {
      for (const listener of listeners)
        (listener as (event: unknown) => void)({ data: `pixels-${sessionId}`, sessionId, metadata: {} });
      for (let n = 0; n < 20; n += 1) await Promise.resolve();
    },
    acks: () => sent.filter(method => method === 'Page.screencastFrameAck').length,
    events,
    stops,
  };
}

const VIEWPORT = { width: 390, height: 700 };

describe('Screencasts — the start of a cast', () => {
  it('asks Chrome to keep its newest picture for the next acknowledgement', async () => {
    const r = rig();
    await r.watch();
    expect(r.starts).toHaveLength(1);
    expect(r.starts[0]?.['sendLastFrame']).toBe(true);
    expect(r.starts[0]?.['format']).toBe('jpeg');
  });

  it('starts again without the option when Chrome does not know it, and the cast works', async () => {
    const r = rig({ refuseLastFrameOption: true });
    await r.watch();
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]?.['sendLastFrame']).toBeUndefined();
    expect(r.casts.has('page-1')).toBe(true);
  });

  it('fails the start when Chrome refuses it with and without the option, as it always did', async () => {
    const r = rig({ refuseStart: true });
    r.tab.instant = true;
    await expect(r.casts.start(r.page, VIEWPORT)).rejects.toThrow('Target closed');
    expect(r.starts).toHaveLength(2);
    expect(r.casts.has('page-1')).toBe(false);
  });
});

describe('Screencasts — a picture that Chrome hands over late', () => {
  it('ends on the newer picture when an older one overtakes inside Chrome, and acknowledges both', async () => {
    // Arrange: the small red picture (stamp 2) is ready before the big scroll one (stamp 1) that was taken first
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    r.sent.length = 0;
    // Act
    await r.picture('red', 1, 2);
    await r.picture('scroll', 2, 1);
    // Assert
    expect(r.pictures()).toEqual(['red']);
    expect(r.sent.filter(method => method === 'Page.screencastFrameAck')).toHaveLength(2);
  });

  it('takes a picture with no stamp, or with the same stamp, as today', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    await r.picture('one', 1, 5);
    await r.picture('two', 2, 5);
    await r.picture('three', 3);
    expect(r.pictures()).toEqual(['one', 'two', 'three']);
  });

  it('starts a new line when the stamp steps far back (the clock was set back), so the picture never freezes', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    await r.picture('before', 1, 1_000_000);
    // ten minutes back
    await r.picture('after', 2, 1_000_000 - 600);
    await r.picture('later', 3, 1_000_000 - 599);
    expect(r.pictures()).toEqual(['before', 'after', 'later']);
  });

  it('keeps no stamp from one cast to the next: a restarted cast takes its first picture whatever it says', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    await r.picture('first', 1, 100);
    await r.casts.start(r.page, VIEWPORT);
    await r.picture('again', 2, 99);
    expect(r.pictures()).toEqual(['first', 'again']);
  });
});

describe('Screencasts — a picture of another size than the page has', () => {
  const OWN = { deviceWidth: 390, deviceHeight: 700 };
  const NARROW = { deviceWidth: 375, deviceHeight: 700 };

  it('is not sent, is acknowledged, and another is asked for unless it comes by itself', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    await r.picture('own', 1, 1, OWN);
    await r.picture('narrow', 2, 2, NARROW);
    expect(r.pictures()).toEqual(['own']);
    expect(r.acks()).toBe(2);
    expect(r.pending()).toEqual([250]);
    await r.picture('back', 3, 3, OWN);
    expect(r.pending()).toEqual([]);
    // Each time anew.
    await r.picture('narrow', 4, 4, NARROW);
    expect(r.pictures()).toEqual(['own', 'back']);
  });

  it('is not sent however often it comes: the page is given its size again each time, and then the word is that the picture stopped', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    await r.picture('own', 1, 1, OWN);
    const before = r.tab.resizes;
    for (let n = 2; n < 11; n += 1) {
      expect(r.stops()).toEqual([]);
      await r.picture('narrow', n, n, NARROW);
      await r.fire();
    }
    expect(r.tab.resizes - before).toBe(9);
    expect(r.pictures()).toEqual(['own']);
    expect(r.stops()).toHaveLength(1);
    // The page's own size still shows, whenever it comes.
    await r.picture('back', 11, 11, OWN);
    expect(r.pictures()).toEqual(['own', 'back']);
  });

  it('is the sign of a change like any other on a guarded page, which is drawn at its own size', async () => {
    const r = rig();
    r.tab.shown = true;
    r.tab.guarded = true;
    await r.watch();
    await r.picture('narrow', 1, 1, NARROW);
    expect(r.pictures()).toEqual(['crisp']);
    expect(r.events.filter(event => event.type === 'screencast-frame')).toMatchObject([{ width: 390, height: 700 }]);
    expect(r.pending()).not.toContain(250);
  });

  it("is sent as the page's own when Chrome only rounded it", async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    await r.picture('rounded', 1, 1, { deviceWidth: 389.4, deviceHeight: 701 });
    expect(r.pictures()).toEqual(['rounded']);
    expect(r.events.filter(event => event.type === 'screencast-frame')).toMatchObject([{ width: 390, height: 700 }]);
  });
});

describe('Screencasts — the pace Chrome is held to', () => {
  it('acknowledges every frame at once until the daemon says a pace', async () => {
    const r = rig();
    await r.watch();
    await r.frame(1);
    await r.frame(2);
    await r.frame(3);
    expect(r.acks()).toBe(3);
  });

  it('holds the acknowledgement of a frame until the pace is due, and lets it go then', async () => {
    const r = rig();
    await r.watch();
    r.casts.setPace('page-1', 200, false);
    await r.frame(1);
    await r.frame(2);
    expect(r.acks()).toBe(1);
    r.clock.now += 200;
    await r.fire();
    expect(r.acks()).toBe(2);
  });

  it('lets what waits go at once when the pace is taken back, and says nothing for a page it does not cast', async () => {
    const r = rig();
    await r.watch();
    r.casts.setPace('page-1', 5_000, false);
    await r.frame(1);
    await r.frame(2);
    expect(r.acks()).toBe(1);
    r.casts.setPace('page-1', 0, false);
    expect(r.acks()).toBe(2);
    expect(() => r.casts.setPace('nobody', 200, false)).not.toThrow();
  });

  it('sends a page in motion crisp once the daemon says so, and as Chrome draws it again when it takes that back or the last viewer left', async () => {
    const r = rig({ scale: 2 });
    r.tab.shown = true;
    await r.watch();
    await r.picture('soft-1', 1);
    r.casts.setPace('page-1', 66, true);
    await r.picture('soft-2', 2);
    expect(r.pictures()).toEqual(['soft-1', 'crisp']);
    await r.casts.stop('page-1');
    await r.watch();
    await r.picture('soft-3', 3);
    r.casts.setPace('page-1', 66, true);
    r.casts.setPace('page-1', 66, false);
    await r.picture('soft-4', 4);
    expect(r.pictures()).toEqual(['soft-1', 'crisp', 'soft-3', 'soft-4']);
  });

  it('keeps the pace through a restart of the cast, a resize or a viewer that joins, and releases what waited under the old cast', async () => {
    const r = rig();
    await r.watch();
    r.casts.setPace('page-1', 5_000, false);
    await r.frame(1);
    await r.frame(2);
    expect(r.acks()).toBe(1);
    // the page's cast starts again (a restart after a withheld frame, a resize, another viewer): the old cast hands back what it held
    await r.casts.start(r.page, VIEWPORT);
    expect(r.acks()).toBe(2);
    // the new cast is paced as the old one was: its first frame goes at once, the next waits
    await r.frame(3);
    await r.frame(4);
    expect(r.acks()).toBe(3);
  });

  it('forgets the pace and what waits when the last viewer leaves, so the next cast of the page starts unpaced', async () => {
    const r = rig();
    await r.watch();
    r.casts.setPace('page-1', 5_000, false);
    await r.frame(1);
    await r.frame(2);
    // Chrome is never left holding a frame: what waited is acknowledged as the cast ends
    await r.casts.stop('page-1');
    expect(r.acks()).toBe(2);
    r.clock.now += 10_000;
    await r.fire();
    expect(r.acks()).toBe(2);
    await r.watch();
    await r.frame(3);
    await r.frame(4);
    expect(r.acks()).toBe(4);
  });
});

describe('Screencasts — a page that goes to another document', () => {
  /** What the daemon hears, in order: each document it is told of, and each picture. */
  const heard = (r: ReturnType<typeof rig>) =>
    r.events
      .map(event => ({ ...event }) as Record<string, unknown>)
      .map(event => event['document'] ?? event['dataBase64'] ?? event['type']);

  it('says which document it is before the first picture, at a start and at each new one', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    const first = r.documents.number('page-1');
    await r.picture('one', 1);
    r.casts.documentReplaced(r.page);
    const second = r.documents.number('page-1');
    expect(r.documents.isUnseen('page-1')).toBe(true);
    await r.picture('two', 2);
    expect(heard(r)).toEqual([first, 'one', second, 'two']);
    expect(second).toBeGreaterThan(first);
    expect(r.documents.isUnseen('page-1')).toBe(false);
    // What was found clean was the page before.
    expect(r.replaced).toEqual([r.page]);
  });

  it('sends no picture of the document before once the new one is told, whichever way it was on', async () => {
    for (const crisp of [false, true]) {
      const r = rig({ scale: 2 });
      r.tab.shown = true;
      await r.watch();
      r.casts.setPace('page-1', 66, crisp);
      let checked: () => void = () => undefined;
      r.tab.checking = new Promise(resolve => {
        checked = resolve;
      });
      r.tab.crisp = 'before';
      // This one is being looked at, and the next one waits for its turn.
      await r.picture('before', 1);
      await r.picture('before too', 2);
      r.casts.documentReplaced(r.page);
      r.tab.crisp = 'new';
      checked();
      for (let n = 0; n < 20; n += 1) await Promise.resolve();
      expect(r.pictures()).toEqual([]);
      for (let n = 0; n < 5; n += 1) await r.fire();
      expect(r.pictures().filter(each => each !== 'new')).toEqual([]);
      await r.picture('new', 3);
      for (let n = 0; n < 5; n += 1) await r.fire();
      expect(new Set(r.pictures())).toEqual(new Set(['new']));
    }
  });

  it('sends the picture of a new document also when it looks just as the one before', async () => {
    const r = rig({ scale: 2 });
    r.tab.shown = true;
    await r.watch();
    r.casts.setPace('page-1', 66, true);
    await r.picture('same', 1);
    r.casts.documentReplaced(r.page);
    await r.fire();
    await r.picture('same', 2);
    expect(r.pictures()).toEqual(['crisp', 'crisp']);
  });

  it("asks for a new document's picture anew when the asks for the one before were used up", async () => {
    const r = rig();
    await r.watch();
    for (let n = 0; n < 9; n += 1) {
      await r.withheldFrame();
      await r.fire();
    }
    expect(r.stops()).toHaveLength(1);
    await r.withheldFrame();
    expect(r.pending()).toEqual([10_000]);
    // A page that goes on by itself is asked for no more often than that.
    r.casts.documentReplaced(r.page);
    r.casts.documentReplaced(r.page);
    await r.withheldFrame();
    expect(r.pending()).toEqual([10_000, 2_000, 2_000]);
    // Its first quick ask is there two seconds later, and the seldom one is gone.
    await r.fire(2_000);
    expect(r.pending()).toEqual([250]);
    for (let n = 0; n < 9; n += 1) {
      await r.fire();
      await r.withheldFrame();
    }
    expect(r.stops()).toHaveLength(2);
  });

  it('has one ask waiting, and the picture in the end, when a seldom one is at work as the new document is asked for', async () => {
    const r = rig();
    await r.watch();
    for (let n = 0; n < 9; n += 1) {
      await r.withheldFrame();
      await r.fire();
    }
    await r.withheldFrame();
    r.casts.documentReplaced(r.page);
    expect(r.pending()).toEqual([10_000, 2_000]);
    await r.fire();
    await r.withheldFrame();
    expect(r.pending()).toHaveLength(1);
    r.tab.shown = true;
    await r.fire();
    await r.picture('new', 1);
    expect(r.pictures()).toEqual(['new']);
    expect(r.pending()).toEqual([]);
  });

  it('asks for the picture when Chrome sends none of the new document, and not once it came or everybody left', async () => {
    const r = rig();
    r.tab.shown = true;
    await r.watch();
    r.casts.documentReplaced(r.page);
    expect(r.pending()).toEqual([2_000]);
    await r.fire();
    expect(r.pending()).toEqual([250]);
    await r.picture('two', 1);
    expect(r.pending()).toEqual([]);
    r.casts.documentReplaced(r.page);
    await r.picture('three', 2);
    await r.fire();
    expect(r.pending()).toEqual([]);
    r.casts.documentReplaced(r.page);
    await r.casts.stop('page-1');
    await r.fire();
    expect(r.pending()).toEqual([]);
  });

  it('says nothing of a page nobody watches, and still counts its documents', () => {
    const r = rig();
    const first = r.documents.number('page-1');
    r.casts.documentReplaced(r.page);
    expect(r.events).toEqual([]);
    expect(r.pending()).toEqual([]);
    expect(r.documents.number('page-1')).toBeGreaterThan(first);
  });
});

describe('Screencasts', () => {
  it('registers nothing for a tab that closed while its cast was prepared', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act: the close handler stops a cast that does not exist yet
    r.tab.closed = true;
    await r.casts.stop('page-1');
    r.scans[0]?.();
    // Assert
    await expect(starting).rejects.toThrow('The page closed before its picture started.');
    expect(r.ended).toEqual([r.page]);
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.listeners.size).toBe(0);
    expect(r.sent).not.toContain('Page.startScreencast');
  });

  it('registers nothing for a start that was stopped while it was prepared', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    await r.casts.stop('page-1');
    r.scans[0]?.();
    await starting;
    // Assert
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.listeners.size).toBe(0);
    expect(r.ended).toEqual([r.page]);
  });

  it('asks again for a refused re-arm, within the same limit, and keeps the guard awake for the viewer who waits', async () => {
    // Arrange: a frame was withheld, and the page cannot be resized when its restart is due
    const r = rig();
    await r.watch();
    await r.withheldFrame();
    expect(r.pending()).toEqual([250]);
    r.tab.broken = true;
    const before = r.tab.resizes;
    // Act
    const waits: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      waits.push(...r.pending());
      await r.fire();
    }
    // Assert: eight quick asks in all, the withheld frame's own included, then seldom
    expect(waits.slice(0, 8)).toEqual([250, 500, 750, 1_000, 1_250, 1_500, 1_750, 2_000]);
    expect(waits.slice(8)).toEqual([10_000, 10_000, 10_000, 10_000]);
    expect(r.tab.resizes - before).toBe(12);
    expect(r.pending()).toEqual([10_000]);
    expect(r.ended).toEqual([]);
    // The viewer still watches: a resize brings the picture back, and only their leaving lets the guard sleep
    expect(r.casts.watched('page-1')).toBe(true);
    r.tab.broken = false;
    await r.casts.start(r.page, VIEWPORT);
    expect(r.casts.has('page-1')).toBe(true);
    expect(r.ended).toEqual([]);
    await r.casts.stop('page-1');
    expect(r.casts.watched('page-1')).toBe(false);
    expect(r.ended).toEqual([r.page]);
  });

  it('says once that the picture stopped, when the eighth ask is refused and not before', async () => {
    // Arrange
    const r = rig();
    await r.watch();
    r.tab.broken = true;
    await r.casts.start(r.page, VIEWPORT).catch(() => undefined);
    // Act
    const said: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      said.push(r.stops().length);
      await r.fire();
    }
    // Assert: the page and the fact, nothing else
    expect(said).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
    expect(r.stops()).toEqual([{ type: 'screencast-stopped', pageId: 'page-1' }]);
    // Asked for by a person it is tried afresh, and said once more when that is used up too
    await r.casts.start(r.page, VIEWPORT).catch(() => undefined);
    expect(r.pending()).toEqual([250]);
    for (let n = 0; n < 12; n += 1) await r.fire();
    expect(r.stops()).toHaveLength(2);
    // What kept it back is over: the picture is there again by itself.
    expect(r.pending()).toEqual([10_000]);
    r.tab.broken = false;
    await r.fire();
    expect(r.casts.has('page-1')).toBe(true);
  });

  it('says it when every frame it asked for was withheld, and a picture that comes starts the count again', async () => {
    // Arrange
    const r = rig();
    await r.watch();
    for (let n = 0; n < 9; n += 1) {
      expect(r.stops()).toEqual([]);
      await r.withheldFrame();
      await r.fire();
    }
    expect(r.stops()).toHaveLength(1);
    // Act: the guard lets a frame through, and the next one not
    r.tab.shown = true;
    await r.withheldFrame();
    r.tab.shown = false;
    expect(r.events.at(-1)?.type).toBe('screencast-frame');
    await r.withheldFrame();
    // Assert
    expect(r.pending()).toEqual([250]);
    expect(r.stops()).toHaveLength(1);
  });

  it('says nothing about a page nobody watches any more', async () => {
    const r = rig();
    await r.watch();
    r.tab.broken = true;
    await r.casts.start(r.page, VIEWPORT).catch(() => undefined);
    for (let n = 0; n < 7; n += 1) await r.fire();
    expect(r.pending()).toEqual([2_000]);
    // Act: the last viewer leaves during the last ask
    await r.casts.stop('page-1');
    for (let n = 0; n < 4; n += 1) await r.fire();
    // Assert
    expect(r.stops()).toEqual([]);
  });

  it('brings the picture back by itself once a refused re-arm works again', async () => {
    // Arrange
    const r = rig();
    await r.watch();
    await r.withheldFrame();
    r.tab.broken = true;
    await r.fire();
    expect(r.casts.has('page-1')).toBe(false);
    // Act
    r.tab.broken = false;
    await r.fire();
    // Assert
    expect(r.casts.has('page-1')).toBe(true);
    expect(r.listeners.size).toBe(1);
    expect(r.pending()).toEqual([]);
    expect(r.ended).toEqual([]);
  });

  it('asks again when a resize or a second viewer took a watched picture down and could not start it', async () => {
    // Arrange
    const r = rig();
    await r.watch();
    r.tab.broken = true;
    // Act
    await expect(r.casts.start(r.page, VIEWPORT)).rejects.toThrow('the page cannot be resized');
    // Assert
    expect(r.pending()).toEqual([250]);
    expect(r.ended).toEqual([]);
    r.tab.broken = false;
    await r.fire();
    expect(r.casts.has('page-1')).toBe(true);
  });

  it('asks nothing for a first start that is refused: its viewer was told, and nobody else waits', async () => {
    // Arrange
    const r = rig();
    r.tab.broken = true;
    // Act
    await expect(r.watch()).rejects.toThrow('the page cannot be resized');
    // Assert
    expect(r.pending()).toEqual([]);
    expect(r.casts.watched('page-1')).toBe(false);
    expect(r.ended).toEqual([r.page]);
  });

  for (const end of [
    'the last viewer leaves',
    'the tab closes',
    'a newer start works',
    'the worker shuts down',
  ] as const) {
    it(`stops asking for a refused picture when ${end}`, async () => {
      // Arrange
      const r = rig();
      await r.watch();
      r.tab.broken = true;
      await r.casts.start(r.page, VIEWPORT).catch(() => undefined);
      expect(r.pending()).toEqual([250]);
      // Act
      r.tab.broken = false;
      r.tab.closed = end === 'the tab closes';
      if (end === 'a newer start works') await r.casts.start(r.page, VIEWPORT);
      else if (end === 'the worker shuts down') await r.casts.close();
      else await r.casts.stop('page-1');
      const resizes = r.tab.resizes;
      await r.fire();
      // Assert
      const works = end === 'a newer start works';
      expect(r.tab.resizes).toBe(resizes);
      expect(r.pending()).toEqual([]);
      expect(r.casts.watched('page-1')).toBe(works);
      expect(r.ended).toEqual(works ? [] : [r.page]);
    });
  }

  it('asks nothing after the worker shut down while a restart was being prepared that is then refused', async () => {
    // Arrange
    const options = { refuseStart: false };
    const r = rig(options);
    await r.watch();
    r.tab.instant = false;
    const again = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    await r.casts.close();
    options.refuseStart = true;
    r.scans[0]?.();
    await again.catch(() => undefined);
    // Assert
    expect(r.casts.watched('page-1')).toBe(false);
    expect(r.pending()).toEqual([]);
    expect(r.ended.length).toBeGreaterThan(0);
  });

  it('asks no more when the last viewer leaves while a refused picture is being started again', async () => {
    // Arrange
    const r = rig();
    await r.watch();
    r.tab.broken = true;
    await r.casts.start(r.page, VIEWPORT).catch(() => undefined);
    r.tab.broken = false;
    r.tab.instant = false;
    const again = r.fire();
    await r.scanning(1);
    // Act
    await r.casts.stop('page-1');
    r.scans[0]?.();
    await again;
    // Assert
    expect(r.casts.watched('page-1')).toBe(false);
    expect(r.pending()).toEqual([]);
    expect(r.ended.length).toBeGreaterThan(0);
  });

  it('keeps the guard awake for a newer start when the one it replaced ends without a cast', async () => {
    // Arrange
    const r = rig();
    const first = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    const second = r.casts.start(r.page, VIEWPORT);
    await r.scanning(2);
    // Act
    r.scans[0]?.();
    await first;
    // Assert
    expect(r.ended).toEqual([]);
    r.scans[1]?.();
    await second;
    expect(r.casts.has('page-1')).toBe(true);
    expect(r.ended).toEqual([]);
  });

  it('takes the cast back when Chrome refuses to start it', async () => {
    // Arrange
    const r = rig({ refuseStart: true });
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    r.scans[0]?.();
    // Assert
    await expect(starting).rejects.toThrow('Target closed');
    expect(r.casts.has('page-1')).toBe(false);
    expect(r.listeners.size).toBe(0);
    expect(r.ended).toEqual([r.page]);
  });

  it('keeps one listener for a cast that started', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    // Act
    r.scans[0]?.();
    await starting;
    // Assert
    expect(r.casts.has('page-1')).toBe(true);
    expect(r.listeners.size).toBe(1);
    expect(r.ended).toEqual([]);
  });

  it('tells the guard that nobody watches the page once its cast is stopped', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    r.scans[0]?.();
    await starting;
    // Act
    await r.casts.stop('page-1');
    // Assert
    expect(r.ended).toEqual([r.page]);
  });

  it('keeps the guard awake through a restart: a resize or a second viewer is not the last one leaving', async () => {
    // Arrange
    const r = rig();
    const starting = r.casts.start(r.page, VIEWPORT);
    await r.scanning(1);
    r.scans[0]?.();
    await starting;
    // Act
    const again = r.casts.start(r.page, VIEWPORT);
    await r.scanning(2);
    r.scans[1]?.();
    await again;
    // Assert
    expect(r.ended).toEqual([]);
    expect(r.listeners.size).toBe(1);
  });
});

import { describe, expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { inspectedAround } from '../../../daemon/worker/capture/around.ts';
import { BrowserCapture, PAGE_SCAN_MS, PAGES_SCANNED_AT_ONCE } from '../../../daemon/worker/capture/index.ts';
import { LONE_TARGET, loneBrowser } from '../../support/lone-page.ts';

const alone = loneBrowser();

/**
 * Every page of a context is scanned for sensitive fields before anything of it leaves: a few pages side by side, each on a deadline of its
 * own. The rule these tests hold: NO picture leaves without a scan done after the page last changed.
 */
const SECRET = 'synthetic-side-by-side-482913';
type Box = readonly [x: number, y: number, w: number, h: number];
const FIELD: Box = [30, 40, 240, 40];
const MOVED: Box = [30, 300, 240, 40];
const LINE: Box = [30, 120, 200, 20];
const PLAIN: Box = [30, 200, 240, 40];
const TYPED = 'synthetic-just-typed-775310';

/** What a tab shows now: a password field (and what it holds), a line of text, an ordinary field. */
interface Shown {
  field?: Box;
  holds?: string;
  text?: string;
  plain?: string;
}

function browser(count: number) {
  const pages: Page[] = [];
  const shown = new Map<Page, Shown>();
  const documents = new Map<Page, number>();
  const heard = new Map<Page, Map<string, () => void>>();
  const sessions = new Map<Page, CDPSession>();
  const scanned: number[] = [];
  const pictures: number[] = [];
  const waits: { ms: number; end: () => void }[] = [];
  let [running, most] = [0, 0];
  /** Called before Chrome acts on a command: a page can change, or hang, at any of them. */
  let before: (tab: number, method: string) => void | Promise<void> = () => undefined;
  const context = {
    pages: () => [...pages],
    on: () => undefined,
    newCDPSession: async (page: Page) => sessions.get(page),
    browser: () => alone,
  } as unknown as BrowserContext;

  const snapshotOf = ({ field, holds = SECRET, text, plain = '' }: Shown) => ({
    strings: ['main', 'type', 'password', holds, text ?? '', plain],
    documents: [
      {
        frameId: 0,
        nodes: {
          backendNodeId: [1, 2, 3],
          attributes: [field ? [1, 2] : [], [], []],
          nodeName: [-1, -1, -1],
          nodeValue: [-1, text === undefined ? -1 : 4, -1],
          inputValue: field ? { index: [0, 2], value: [3, 5] } : { index: [2], value: [5] },
        },
        layout: { nodeIndex: [0, 1, 2], bounds: [field ?? FIELD, LINE, PLAIN] },
      },
    ],
  });
  for (let tab = 0; tab < count; tab += 1) {
    const events = new Map<string, () => void>();
    const page = {
      context: () => context,
      frames: () => [],
      isClosed: () => false,
      on: (event: string, changed: () => void) => events.set(event, changed),
    } as unknown as Page;
    const send = async (method: string, params?: { backendNodeId?: number }): Promise<unknown> => {
      const scan = method === 'DOMSnapshot.captureSnapshot';
      if (scan) running += 1;
      most = Math.max(most, running);
      try {
        await before(tab, method);
        await Promise.resolve();
      } finally {
        if (scan) running -= 1;
      }
      const now = shown.get(page) ?? {};
      if (scan) {
        scanned.push(tab);
        return snapshotOf(now);
      }
      const [x, y, w, h] = params?.backendNodeId === 3 ? PLAIN : (now.field ?? FIELD);
      if (method === 'DOM.getBoxModel') return { model: { border: [x, y, x + w, y, x + w, y + h, x, y + h] } };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', at: documents.get(page) } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } };
      if (method === 'Animation.getPlaybackRate') return { playbackRate: 1 };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'node' } };
      if (method === 'Runtime.callFunctionOn') return { result: { objectId: 'covers', value: true } };
      if (method === 'Target.getTargetInfo') return LONE_TARGET;
      if (method !== 'Page.captureScreenshot') return {};
      pictures.push(tab);
      return { data: JSON.stringify(now) };
    };
    pages.push(page);
    heard.set(page, events);
    sessions.set(page, { send, on: () => undefined } as unknown as CDPSession);
  }
  const at = (tab: number): Page => {
    const page = pages[tab];
    if (page === undefined) throw new Error(`no tab ${String(tab)}`);
    return page;
  };
  const capture = new BrowserCapture(
    async page => sessions.get(page) as CDPSession,
    // The compositor: what was in the picture, and the boxes painted black over it.
    async () =>
      ({
        evaluate: async (_paint: unknown, { base64, rects }: { base64: string; rects: unknown }) =>
          JSON.stringify({ ...(JSON.parse(base64) as Shown), masked: rects }),
      }) as unknown as Page,
    async (work, ms = 2000) => {
      const over = Promise.withResolvers<never>();
      const wait = { ms, end: () => over.reject(new Error('the page did not answer in time')) };
      waits.push(wait);
      try {
        return await Promise.race([work, over.promise]);
      } finally {
        waits.splice(waits.indexOf(wait), 1);
      }
    },
    () => 1_000_000,
    async () => undefined,
  );
  return {
    capture,
    at,
    scanned,
    pictures,
    most: () => most,
    shows: (tab: number, what: Shown) => shown.set(at(tab), what),
    fires: (tab: number, event: string) => heard.get(at(tab))?.get(event)?.(),
    navigates: (tab: number, to: Shown) => {
      shown.set(at(tab), to);
      documents.set(at(tab), (documents.get(at(tab)) ?? 0) + 1);
      heard.get(at(tab))?.get('framenavigated')?.();
    },
    before: (work: typeof before) => {
      before = work;
    },
    /** `ms` pass for every wait that is still running. */
    passes: (ms: number) => {
      for (const wait of waits.filter(each => each.ms <= ms)) wait.end();
    },
  };
}

/** Lets everything that can go on without time passing go on. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve));
};
/** Holds the first scan of each of `tabs` until they are released. */
function hang(on: ReturnType<typeof browser>, ...tabs: number[]): () => void {
  const held = Promise.withResolvers<void>();
  const first = new Set(tabs);
  on.before(async (asked, method) => {
    if (method === 'DOMSnapshot.captureSnapshot' && first.delete(asked)) await held.promise;
  });
  return held.resolve;
}

it('scans four pages at once, never more, and every page once', async () => {
  expect(PAGES_SCANNED_AT_ONCE).toBe(4);
  const on = browser(9);
  await on.capture.inspect([on.at(0)]);
  expect(on.most()).toBe(PAGES_SCANNED_AT_ONCE);
  expect(on.scanned.toSorted()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

it('a page whose scan hangs holds up no other page, and nothing leaves on its own deadline', async () => {
  const on = browser(9);
  on.shows(8, { field: FIELD });
  const release = hang(on, 1);
  const inspection = on.capture.inspectSafely(on.at(0));
  await settle();
  expect(on.scanned.toSorted()).toEqual([0, 2, 3, 4, 5, 6, 7, 8]);
  on.passes(PAGE_SCAN_MS);
  expect(await inspection).toBe(false);
  // What the others hold is known although one page could not be read.
  expect(on.capture.masks(on.at(0)).text(`echo ${SECRET}`)).toBe('echo [redacted]');

  // While it hangs no picture of any tab leaves: any of them may echo what only the unread page holds.
  for (const tab of [0, 1]) {
    const picture = on.capture.frame(on.at(tab), 'native-pixels').then(
      () => 'sent',
      () => 'withheld',
    );
    await settle();
    on.passes(PAGE_SCAN_MS);
    expect(await picture).toBe('withheld');
  }
  expect(on.pictures).toEqual([]);

  release();
  await settle();
  expect(await on.capture.inspectSafely(on.at(0))).toBe(true);
});

it('as many hanging pages as there are scans at once end on their own deadline, and the rest are still read', async () => {
  const on = browser(9);
  on.shows(8, { field: FIELD });
  hang(on, 0, 1, 2, 3);
  const inspection = on.capture.inspectSafely(on.at(4));
  await settle();
  expect(on.scanned).toEqual([]);
  on.passes(PAGE_SCAN_MS);
  expect(await inspection).toBe(false);
  expect(on.scanned.toSorted()).toEqual([4, 5, 6, 7, 8]);
  expect(on.capture.masks(on.at(4)).text(SECRET)).toBe('[redacted]');
});

describe('a scan still running when its page goes does not count', () => {
  for (const event of ['framenavigated', 'close', 'crash'])
    it(event, async () => {
      const on = browser(6);
      const release = hang(on, 5);
      const inspection = on.capture.inspect([on.at(0)]);
      await settle();
      on.fires(5, event);
      release();
      await expect(inspection).rejects.toThrow('related pages changed during sensitive field inspection');
    });

  it('and an answer that comes after its deadline is not taken for the new document', async () => {
    const on = browser(6);
    const release = hang(on, 5);
    const late = on.capture.inspectSafely(on.at(0));
    await settle();
    on.passes(PAGE_SCAN_MS);
    expect(await late).toBe(false);
    on.navigates(5, { field: FIELD });
    release();
    const seen = on.scanned.length;
    await on.capture.inspect([on.at(0)]);
    expect(on.scanned.slice(seen)).toContain(5);
    expect(on.capture.masks(on.at(0)).text(SECRET)).toBe('[redacted]');
  });
});

describe('no picture leaves without a scan done after the page last changed', () => {
  const changes: Record<string, (on: ReturnType<typeof browser>) => void> = {
    'a password field appears': on => on.shows(0, { field: FIELD }),
    'its password field moves': on => on.shows(0, { field: MOVED }),
    'it navigates to a page with a password field': on => on.navigates(0, { field: MOVED }),
    'it shows what another tab holds': on => on.shows(0, { text: SECRET }),
    'it shows, as text, what is just typed in another tab': on => {
      on.shows(5, { field: FIELD, holds: TYPED });
      on.shows(0, { text: TYPED });
    },
    'it shows, in an ordinary field, what is just typed in another tab': on => {
      on.shows(5, { field: FIELD, holds: TYPED });
      on.shows(0, { plain: TYPED });
    },
  };
  for (const [name, change] of Object.entries(changes))
    it(name, async () => {
      const outcomes: string[] = [];
      // The page changes just before EVERY command of the capture in turn, until one capture ends before its change comes.
      for (let step = 0, ended = false; !ended; step += 1) {
        const on = browser(6);
        // Another tab holds a filled password: pictures of this context are the guard's own, masked ones.
        on.shows(5, { field: FIELD });
        if (name.includes('moves')) on.shows(0, { field: FIELD });
        await on.capture.inspect([on.at(0)]);
        let [asked, shot] = [0, false];
        ended = true;
        on.before(async (tab, method) => {
          // The tab that holds the password is read last, long after the one that is pictured.
          if (tab === 5 && method === 'DOMSnapshot.captureSnapshot') await settle();
          if (asked === step) {
            change(on);
            ended = false;
            // The first one is thrown away: it only makes Chrome draw the cover.
            shot = tab === 0 && method === 'Page.captureScreenshot' && on.pictures.length === 1;
          }
          asked += 1;
        });
        const sent = await on.capture.frame(on.at(0), 'native-pixels').catch(() => undefined);
        outcomes.push(sent === undefined ? 'withheld' : 'sent');
        if (shot) expect(sent, 'changed as the picture was taken').toBeUndefined();
        if (sent === undefined) continue;
        const picture = JSON.parse(sent) as Shown & { masked?: { x: number; y: number }[] };
        const places = (picture.masked ?? []).map(box => `${String(box.x)},${String(box.y)}`);
        if (picture.field) expect(places, `step ${String(step)}`).toContain(picture.field.slice(0, 2).join());
        if (picture.text) expect(places, `step ${String(step)}`).toContain(LINE.slice(0, 2).join());
        if (picture.plain) expect(places, `step ${String(step)}`).toContain(PLAIN.slice(0, 2).join());
      }
      expect(outcomes).toContain('withheld');
      expect(outcomes).toContain('sent');
    });
});

describe('what a picture stopped and could not set going again', () => {
  const picture = async (on: ReturnType<typeof browser>, tab: number) =>
    await on.capture.frame(on.at(tab), 'native-pixels').then(
      () => 'sent',
      (error: unknown) => String(error),
    );
  /** The first picture of tab 0 can not be followed by `command` on that tab, until `lets` is called. */
  const refusing = async (command: string, reason: string) => {
    const on = browser(2);
    on.shows(0, { field: FIELD });
    await on.capture.inspect([on.at(0)]);
    let refuses = true;
    on.before((tab, method) => {
      if (refuses && tab === 0 && on.pictures.length > 0 && method === command) throw new Error(reason);
    });
    return {
      on,
      lets: () => {
        refuses = false;
      },
    };
  };
  for (const command of ['Animation.setPlaybackRate', 'Animation.disable', 'Page.setWebLifecycleState']) {
    it(`owes nothing to a page or frame that went away: ${command}`, async () => {
      const { on, lets } = await refusing(command, 'Target page, context or browser has been closed');
      expect(await picture(on, 0)).toContain('the page changed during capture');
      lets();
      expect(await picture(on, 0)).toBe('sent');
    });
  }
  for (const [command, reason] of [
    ['Animation.setPlaybackRate', 'Internal error'],
    ['Animation.setPlaybackRate', 'Protocol error: Inspected target navigated or closed'],
    ['Animation.disable', 'Target crashed'],
    ['Page.setWebLifecycleState', 'the page did not answer in time'],
  ] as const) {
    it(`withholds the pictures of the page that lives and refuses, and of no other, until it answers: ${command}, ${reason}`, async () => {
      const { on, lets } = await refusing(command, reason);
      expect(await picture(on, 0)).toContain('did not answer when it was set going again');
      const taken = on.pictures.length;
      expect(await picture(on, 0)).toContain('did not answer when it was set going again');
      expect(on.pictures.length).toBe(taken);
      if (command !== 'Page.setWebLifecycleState') expect(await picture(on, 1)).toBe('sent');
      lets();
      expect(await picture(on, 0)).toBe('sent');
      expect(await picture(on, 1)).toBe('sent');
    });
  }
});

describe('an answer with page content', () => {
  const order = async (method: string, failing?: number) => {
    const done: string[] = [];
    const capture = {
      inspect: async () => {
        done.push('inspect');
        if (done.length === failing) throw new Error('not inspected');
      },
    };
    const answer = inspectedAround(capture, {} as Page, method, async () => {
      done.push('read');
      return 'content';
    });
    return { answer: await answer.catch(() => 'withheld'), done };
  };

  it('is inspected before and after; a status only after, as it inspects before its own reads', async () => {
    expect(await order('read')).toEqual({ answer: 'content', done: ['inspect', 'read', 'inspect'] });
    expect(await order('location')).toEqual({ answer: 'content', done: ['read', 'inspect'] });
  });

  it('is withheld when the inspection after it fails', async () => {
    expect((await order('read', 3)).answer).toBe('withheld');
    expect((await order('location', 2)).answer).toBe('withheld');
  });
});

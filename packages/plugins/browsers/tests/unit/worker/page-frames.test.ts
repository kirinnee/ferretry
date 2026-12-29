import { describe, expect, it } from 'bun:test';
import type { CDPSession, Page } from 'playwright-core';
import { CaptureFields } from '../../../daemon/worker/capture/fields.ts';
import { LEFT_TO_PLAYWRIGHT_MS, PageFrames } from '../../../daemon/worker/capture/frames.ts';
import { CaptureValues } from '../../../daemon/worker/capture/values.ts';

const VALUE = 'synthetic-frame-551207';

/** One frame with a process of its own, and what is in its document. */
interface Site {
  readonly frame: string;
  readonly type?: string;
  /** Frames in the same process, however deep. */
  readonly inside?: number;
  readonly field?: { readonly value: string; readonly laid: boolean };
  /** The frames its elements show; one that is not in `below` is out of reach. */
  readonly elements?: readonly (string | undefined)[];
  below?: Site[];
}
type Answer = (asked: string) => unknown;

/** Chrome's side of a page: the browser's session names the frames there are, and carries the words of those attached to. */
function chrome(main: Site) {
  const asked: string[] = [];
  let before: Answer = () => undefined;
  const answer = async (site: Site, method: string, params: Record<string, unknown>): Promise<unknown> => {
    asked.push(`${site.frame} ${method}`);
    await before(`${site.frame} ${method}`);
    const elements = site.elements ?? [];
    const tree = (depth: number): object => ({
      frame: { id: depth === (site.inside ?? 0) ? site.frame : `${site.frame}-${String(depth)}` },
      childFrames: depth === 0 ? undefined : [tree(depth - 1)],
    });
    switch (method) {
      case 'Target.getTargetInfo':
        return { targetInfo: { targetId: site.frame } };
      case 'Page.getFrameTree':
        return { frameTree: tree(site.inside ?? 0) };
      case 'DOM.describeNode':
        return { node: { frameId: elements[Number(params.backendNodeId ?? params.nodeId) - 10] } };
      case 'DOM.getSearchResults':
        return { nodeIds: elements.map((_, at) => 10 + at) };
      case 'DOM.performSearch':
        return {
          searchId: 'one',
          resultCount:
            Number(site.field !== undefined) + (String(params.query).includes('iframe') ? elements.length : 0),
        };
      case 'DOM.getBoxModel':
        return { model: { border: [5, 5, 105, 5, 105, 55, 5, 55] } };
      case 'DOMSnapshot.captureSnapshot':
        return {
          strings: [site.frame, 'type', 'password', site.field?.value ?? '', 'INPUT', 'IFRAME'],
          documents: [
            {
              frameId: 0,
              nodes: {
                backendNodeId: [1, ...elements.map((_, at) => 10 + at)],
                attributes: [site.field ? [1, 2] : [], ...elements.map(() => [])],
                nodeName: [4, ...elements.map(() => 5)],
                nodeValue: [-1, ...elements.map(() => -1)],
                inputValue: { index: [0], value: [3] },
              },
              layout: {
                nodeIndex: [...(site.field?.laid ? [0] : []), ...elements.map((_, at) => at + 1)],
                bounds: [...(site.field?.laid ? [[0, 0, 9, 9]] : []), ...elements.map(() => [5, 5, 100, 50])],
              },
            },
          ],
        };
      default:
        return {};
    }
  };
  const ears = () => {
    const heard = new Map<string, ((params: never) => void)[]>();
    return {
      on: (event: string, listener: (params: never) => void) =>
        heard.set(event, [...(heard.get(event) ?? []), listener]),
      tell: (event: string, params?: unknown) => {
        for (const listener of heard.get(event) ?? []) listener(params as never);
      },
    };
  };
  const [ofPage, ofBrowser] = [ears(), ears()];
  const below = (site: Site): Site[] => (site.below ?? []).flatMap(each => [each, ...below(each)]);
  /** Every frame below this one, each with the page or frame it is in. */
  const targets = (site: Site): object[] =>
    (site.below ?? []).flatMap(each => [
      { targetId: each.frame, type: each.type ?? 'iframe', ...(noParent ? {} : { parentId: site.frame }) },
      ...targets(each),
    ]);
  const open = new Map<string, Site>();
  let last = 0;
  let noParent = false;
  const browser = {
    asked: [] as string[],
    send: async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      browser.asked.push(method);
      await before(`browser ${method}`);
      if (method === 'Target.getTargets')
        return {
          targetInfos: [
            { targetId: 'elsewhere', type: 'iframe', parentId: 'another page' },
            { targetId: main.frame, type: 'page' },
            ...targets(main),
          ],
        };
      if (method === 'Target.attachToTarget') {
        const site = below(main).find(each => each.frame === params.targetId);
        if (site === undefined) throw new Error('No target with given id found');
        expect(params.flatten).toBe(false);
        const sessionId = `${site.frame}-${String(++last)}`;
        open.set(sessionId, site);
        return { sessionId };
      }
      const sessionId = String(params.sessionId);
      const site = open.get(sessionId);
      if (site === undefined) throw new Error('No session with given id');
      const { id, method: inner, params: given } = JSON.parse(String(params.message));
      const says = (message: object) =>
        ofBrowser.tell('Target.receivedMessageFromTarget', { sessionId, message: JSON.stringify({ id, ...message }) });
      answer(site, inner, given).then(
        result => says({ result }),
        (error: Error) => says({ error: { message: error.message } }),
      );
      return {};
    },
    on: ofBrowser.on,
  };
  const session = {
    send: async (method: string, params: Record<string, unknown> = {}) => await answer(main, method, params),
    on: ofPage.on,
  } as unknown as CDPSession;
  let [changes, noBrowser, refusesBrowser] = [0, false, false];
  /** Frames Playwright is not attached to; and how often they were waited for. */
  const unattached = new Set<string>();
  const waits: number[] = [];
  let waiting: () => void = () => undefined;
  const wait = async (milliseconds: number) => {
    waits.push(milliseconds);
    waiting();
  };
  const listed: unknown[] = [undefined];
  const itself = {
    newBrowserCDPSession: async () => {
      if (refusesBrowser) throw new Error('not now');
      return browser;
    },
  };
  const page = {
    isClosed: () => false,
    frames: () => listed,
    context: () => ({ browser: () => (noBrowser ? null : itself) }),
    _connection: { toImpl: () => ({ delegate: { _sessions: { has: (id: string) => !unattached.has(id) } } }) },
  } as unknown as Page;
  const changed = () => {
    changes += 1;
  };
  return {
    asked,
    browser,
    open,
    listed,
    tell: ofBrowser.tell,
    changes: () => changes,
    before: (work: Answer) => {
      before = work;
    },
    without: (what: 'browser' | 'answer' | 'parents' | undefined) => {
      noParent = what === 'parents';
      noBrowser = what === 'browser';
      refusesBrowser = what === 'answer';
    },
    /** The frame goes, and Chrome says so to whoever is attached to it. */
    goes: (frame: string) => {
      for (const site of [main, ...below(main)]) site.below = site.below?.filter(each => each.frame !== frame);
      for (const [sessionId, site] of open)
        if (site.frame === frame) {
          open.delete(sessionId);
          ofBrowser.tell('Target.detachedFromTarget', { sessionId });
        }
    },
    unattached,
    waits,
    whileWaiting: (work: () => void) => {
      waiting = work;
    },
    frames: new PageFrames(page, async () => session, changed, wait),
    fields: new CaptureFields(
      page,
      async () => session,
      new CaptureValues(),
      { mark: () => undefined, held: () => false },
      changed,
      wait,
    ),
  };
}
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'given',
    (error: unknown) => String(error),
  );

/** What Playwright lists as the frames of the page. */
const list = (on: ReturnType<typeof chrome>, ...names: (string | undefined)[]) =>
  on.listed.splice(0, on.listed.length, ...names.map(name => ({ _connection: { toImpl: () => ({ _id: name }) } })));

describe('the frames of a page', () => {
  it('are all given a session, one inside another too, and a script beside the page or a frame of another page none', async () => {
    const on = chrome({
      frame: 'main',
      below: [{ frame: 'one', below: [{ frame: 'deep' }] }, { frame: 'two' }, { frame: 'w', type: 'worker' }],
    });
    const sessions = await on.frames.sessions();
    expect(sessions.length).toBe(4);
    for (const session of sessions) await session.send('DOM.enable');
    expect(on.asked.filter(each => each.endsWith('DOM.enable'))).toEqual([
      'main DOM.enable',
      'one DOM.enable',
      'two DOM.enable',
      'deep DOM.enable',
    ]);
    // The same sessions at the next look, and Chrome is given no standing order.
    expect(await on.frames.sessions()).toEqual(sessions);
    expect(on.browser.asked.filter(each => each === 'Target.attachToTarget').length).toBe(3);
    expect(on.browser.asked).not.toContain('Target.setAutoAttach');
    expect(on.changes()).toBe(0);
  });

  it('are those the page itself lists where Chrome names no parent', async () => {
    const on = chrome({
      frame: 'main',
      elements: ['one'],
      below: [{ frame: 'one', elements: ['deep'], below: [{ frame: 'deep' }] }],
    });
    on.without('parents');
    list(on, 'main', 'one', 'deep');
    expect((await on.frames.sessions()).length).toBe(3);
    expect(await refusal(on.fields.scan())).toBe('given');
    list(on, 'main', 'one');
    expect((await on.frames.sessions()).length).toBe(2);
    expect(await refusal(on.fields.scan())).toContain('withheld: a frame of this page could not be checked');
  });

  it('are left to Playwright while they come, and attached to without it when it does not take them', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    on.unattached.add('one');
    on.whileWaiting(() => {
      expect(on.browser.asked).not.toContain('Target.attachToTarget');
      if (on.waits.length === 3) on.unattached.clear();
    });
    expect((await on.frames.sessions()).length).toBe(2);
    expect(on.waits.length).toBe(3);
    const lost = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    lost.unattached.add('one');
    expect((await lost.frames.sessions()).length).toBe(2);
    const waited = lost.waits.length;
    expect(lost.waits.reduce((sum, each) => sum + each, 0)).toBe(LEFT_TO_PLAYWRIGHT_MS);
    // Only once: from then on it has its session.
    expect((await lost.frames.sessions()).length).toBe(2);
    expect(lost.waits.length).toBe(waited);
  });

  it('are given one session each when two looks ask at once', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    const [first, second] = await Promise.all([on.frames.sessions(), on.frames.sessions()]);
    expect(first[1]).toBe(second[1] as CDPSession);
    expect(on.open.size).toBe(1);
  });

  it('are found when they come, and let go when they go', async () => {
    const main: Site = { frame: 'main', below: [] };
    const on = chrome(main);
    expect((await on.frames.sessions()).length).toBe(1);
    main.below = [{ frame: 'late' }];
    const late = (await on.frames.sessions())[1] as CDPSession;
    let closed = 0;
    late.on('close', () => {
      closed += 1;
    });
    on.before(asked => (asked === 'late DOM.enable' ? new Promise(() => undefined) : undefined));
    const waiting = refusal(late.send('DOM.enable'));
    on.goes('late');
    expect(await waiting).toContain('has been closed');
    expect(await refusal(late.send('DOM.enable'))).toContain('has been closed');
    expect([on.changes(), closed]).toEqual([1, 1]);
    expect((await on.frames.sessions()).length).toBe(1);
  });

  it('get a new session when one is gone and comes again with the same number', async () => {
    const main: Site = { frame: 'main', below: [{ frame: 'one' }] };
    const on = chrome(main);
    const old = (await on.frames.sessions())[1] as CDPSession;
    on.goes('one');
    main.below = [{ frame: 'one', field: { value: VALUE, laid: true } }];
    const again = (await on.frames.sessions())[1] as CDPSession;
    expect(again).not.toBe(old);
    expect(await refusal(old.send('DOM.enable'))).toContain('has been closed');
    expect(await refusal(again.send('DOM.enable'))).toBe('given');
  });

  it('that go before they are attached to are left out, and asked for again', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    on.before(asked => {
      if (asked === 'browser Target.attachToTarget') throw new Error('No target with given id found');
    });
    expect((await on.frames.sessions()).length).toBe(1);
    on.before(() => undefined);
    expect((await on.frames.sessions()).length).toBe(2);
  });

  it('go with the browser, those inside another too', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one', below: [{ frame: 'deep' }] }] });
    const [, one, deep] = await on.frames.sessions();
    on.tell('close');
    for (const session of [one, deep])
      expect(await refusal((session as CDPSession).send('DOM.enable'))).toContain('has been closed');
  });

  it('tell of another document, and pass on what Chrome refuses', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    const one = (await on.frames.sessions())[1] as CDPSession;
    const [sessionId] = [...on.open.keys()];
    const message = JSON.stringify({ method: 'DOM.documentUpdated', params: {} });
    on.tell('Target.receivedMessageFromTarget', { sessionId, message });
    // A word for a session that is not ours.
    on.tell('Target.receivedMessageFromTarget', { sessionId: 'another', message });
    expect(on.changes()).toBe(1);
    on.before(asked => {
      if (asked === 'one DOM.enable') throw new Error('not now');
    });
    expect(await refusal(one.send('DOM.enable'))).toContain('not now');
    on.open.clear();
    expect(await refusal(one.send('DOM.enable'))).toContain('No session');
  });

  it('are asked for again after Chrome or its browser refused them once', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    for (const what of ['browser', 'answer'] as const) {
      on.without(what);
      expect(await refusal(on.frames.sessions())).not.toBe('given');
    }
    on.without(undefined);
    for (const refused of ['main Target.getTargetInfo', 'browser Target.getTargets']) {
      const once = chrome({ frame: 'main', below: [{ frame: 'one' }] });
      once.before(asked => {
        if (asked === refused) throw new Error('not now');
      });
      expect(await refusal(once.frames.sessions())).toContain('not now');
      once.before(() => undefined);
      expect((await once.frames.sessions()).length).toBe(2);
    }
    expect((await on.frames.sessions()).length).toBe(2);
  });

  it('are compared one by one with the list Playwright holds', async () => {
    const on = chrome({ frame: 'main', inside: 1, below: [{ frame: 'one', inside: 2 }] });
    const lists = async (...names: (string | undefined)[]) => {
      list(on, ...names);
      return await on.fields.isFrameListWhole();
    };
    const all = ['main', 'main-0', 'one', 'one-1'];
    expect(await lists(...all, 'one-0')).toBe(true);
    expect(await lists(...all)).toBe(false);
    // One lost and one that is gone: as many, and not the same.
    expect(await lists(...all, 'gone')).toBe(false);
    expect(await lists(...all, 'one-0', 'gone')).toBe(false);
    expect(await lists(...all, undefined)).toBe(false);
    on.listed.splice(4, 1, {});
    expect(await on.fields.isFrameListWhole()).toBe(false);
  });
});

describe('a field in a frame of another site', () => {
  const filled = { value: VALUE, laid: true };
  const covered = async (field: Site['field']) => {
    const on = chrome({ frame: 'main', elements: ['one'], below: [{ frame: 'one', field }] });
    const { hides, rects } = await on.fields.scan();
    return { hides, rects };
  };
  const FRAME = { hides: [10], rects: [{ x: 5, y: 5, w: 100, h: 50 }] };

  it('covers the frame', async () => {
    expect(await covered(filled)).toEqual(FRAME);
    expect(await covered({ value: '', laid: true })).toEqual(FRAME);
  });
  it('covers it too while it is not drawn, but only once it is filled', async () => {
    expect(await covered({ value: VALUE, laid: false })).toEqual(FRAME);
    expect(await covered({ value: '', laid: false })).toEqual({ hides: [], rects: [] });
  });
  it('refuses the page while the frame can not be read, and gives it once it can', async () => {
    const main: Site = { frame: 'main', elements: [undefined, 'one'], below: [] };
    const on = chrome(main);
    expect(await refusal(on.fields.scan())).toContain('withheld: a frame of this page could not be checked');
    main.below = [{ frame: 'one', field: filled }];
    const { hides } = await on.fields.scan();
    expect(hides).toEqual([10, 11]);
  });
  it('refuses the page for a frame inside another as well', async () => {
    const on = chrome({ frame: 'main', elements: ['one'], below: [{ frame: 'one', elements: ['deep'] }] });
    expect(await refusal(on.fields.scan())).toContain('withheld: a frame of this page could not be checked');
  });
  it('names the frame when its element goes while it is asked', async () => {
    const on = chrome({ frame: 'main', elements: ['one'], below: [{ frame: 'one' }] });
    on.before(asked => {
      if (asked === 'main DOM.describeNode') throw new Error('Could not find node with given id');
    });
    expect(await refusal(on.fields.scan())).toContain('withheld: a frame of this page could not be checked');
  });
  it('gets no answer from the look while a frame can not be asked, and one once it can', async () => {
    const pages: Site[] = [
      { frame: 'main', elements: [undefined, 'one'], below: [] },
      { frame: 'main', elements: ['two'], below: [{ frame: 'two', elements: ['one'], below: [] }] },
    ];
    for (const main of pages) {
      const on = chrome(main);
      expect(await refusal(on.fields.sensitiveNode())).toContain('withheld: a frame of this page could not be checked');
      (main.below?.[0] ?? main).below = [{ frame: 'one' }];
      expect(await on.fields.sensitiveNode()).toBe(false);
    }
  });
  it('costs the look of a page without frames nothing more than one search', async () => {
    const on = chrome({ frame: 'main' });
    expect(await on.fields.sensitiveNode()).toBe(false);
    expect(on.asked.filter(each => /describeNode|getFrameTree|getSearchResults/u.test(each))).toEqual([]);
    expect(on.asked.filter(each => each.endsWith('performSearch')).length).toBe(1);
  });
  it('is found by the look for sensitive fields', async () => {
    for (const field of [undefined, filled]) {
      const on = chrome({ frame: 'main', elements: ['one'], below: [{ frame: 'one', field }] });
      expect(await on.fields.sensitiveNode()).toBe(field !== undefined);
    }
  });
});

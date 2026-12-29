import { describe, expect, it } from 'bun:test';
import type { CDPSession, Page } from 'playwright-core';
import { CaptureFields } from '../../../daemon/worker/capture/fields.ts';
import { PageFrames } from '../../../daemon/worker/capture/frames.ts';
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
type Answer = (method: string, params: Record<string, unknown>) => unknown;
interface Spoken {
  readonly send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  readonly attach: (child: Site) => string;
  readonly detach: (sessionId: string) => void;
  readonly sessions: Map<string, Spoken>;
}

/** Chrome's side of a page: every session answers for its own frame, and carries those of the frames below it. */
function chrome(main: Site) {
  const asked: string[] = [];
  let before: Answer = () => undefined;
  const speak = (site: Site, tell: (event: string, params: unknown) => void): Spoken => {
    const sessions = new Map<string, Spoken>();
    let last = 0;
    const attach = (child: Site) => {
      const sessionId = `${child.frame}-${String(++last)}`;
      sessions.set(
        sessionId,
        speak(child, (method, params) =>
          tell('Target.receivedMessageFromTarget', { sessionId, message: JSON.stringify({ method, params }) }),
        ),
      );
      tell('Target.attachedToTarget', {
        sessionId,
        targetInfo: { targetId: child.frame, type: child.type ?? 'iframe' },
      });
      return sessionId;
    };
    const tree = (depth: number): object => ({
      frame: { id: depth === (site.inside ?? 0) ? site.frame : `${site.frame}-${String(depth)}` },
      childFrames: depth === 0 ? undefined : [tree(depth - 1)],
    });
    const send = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      asked.push(`${site.frame} ${method}`);
      await before(`${site.frame} ${method}`, params);
      switch (method) {
        case 'Target.setAutoAttach':
          for (const child of site.below ?? []) attach(child);
          return {};
        case 'Target.sendMessageToTarget': {
          const sessionId = String(params.sessionId);
          const child = sessions.get(sessionId);
          if (child === undefined) throw new Error('No session with given id');
          const { id, method, params: given } = JSON.parse(String(params.message));
          child.send(method, given).then(
            result => tell('Target.receivedMessageFromTarget', { sessionId, message: JSON.stringify({ id, result }) }),
            (error: Error) =>
              tell('Target.receivedMessageFromTarget', {
                sessionId,
                message: JSON.stringify({ id, error: { message: error.message } }),
              }),
          );
          return {};
        }
        case 'Page.getFrameTree':
          return { frameTree: tree(site.inside ?? 0) };
        case 'DOM.describeNode':
          return { node: { frameId: site.elements?.[Number(params.backendNodeId ?? params.nodeId) - 10] } };
        case 'DOM.getSearchResults':
          return { nodeIds: site.elements?.map((_, at) => 10 + at) };
        case 'DOM.performSearch':
          return {
            searchId: 'one',
            resultCount: String(params.query).includes('IFRAME')
              ? (site.elements?.length ?? 0)
              : Number(site.field !== undefined),
          };
        case 'DOM.getBoxModel':
          return { model: { border: [5, 5, 105, 5, 105, 55, 5, 55] } };
        case 'DOMSnapshot.captureSnapshot': {
          const elements = site.elements ?? [];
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
        }
        default:
          return {};
      }
    };
    return { send, attach, detach: (sessionId: string) => tell('Target.detachedFromTarget', { sessionId }), sessions };
  };
  const heard = new Map<string, ((params: never) => void)[]>();
  const tell = (event: string, params?: unknown) => {
    for (const listener of heard.get(event) ?? []) listener(params as never);
  };
  const root = speak(main, tell);
  const session = {
    send: root.send,
    on: (event: string, listener: (params: never) => void) => heard.set(event, [...(heard.get(event) ?? []), listener]),
  } as unknown as CDPSession;
  let changes = 0;
  const listed: unknown[] = [undefined];
  const page = { isClosed: () => false, frames: () => listed } as unknown as Page;
  const changed = () => {
    changes += 1;
  };
  return {
    asked,
    root,
    tell,
    listed,
    changes: () => changes,
    before: (work: Answer) => {
      before = work;
    },
    frames: new PageFrames(page, async () => session, changed),
    fields: new CaptureFields(
      page,
      async () => session,
      new CaptureValues(),
      { mark: () => undefined, held: () => false },
      changed,
    ),
  };
}
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => 'given',
    (error: unknown) => String(error),
  );

describe('the frames of a page', () => {
  it('are all given a session, one inside another too, and a script beside the page none', async () => {
    const deep: Site = { frame: 'deep' };
    const on = chrome({
      frame: 'main',
      below: [{ frame: 'one', below: [deep] }, { frame: 'two' }, { frame: 'w', type: 'worker' }],
    });
    const sessions = await on.frames.sessions();
    expect(sessions.length).toBe(4);
    for (const session of sessions) await session.send('DOM.enable');
    expect(on.asked.filter(each => each.endsWith('DOM.enable'))).toEqual([
      'main DOM.enable',
      'one DOM.enable',
      'deep DOM.enable',
      'two DOM.enable',
    ]);
    expect(on.asked).toContain('main Target.detachFromTarget');
    // The same sessions, and Chrome is not asked again.
    expect(await on.frames.sessions()).toEqual(sessions);
    expect(on.asked.filter(each => each === 'main Target.setAutoAttach').length).toBe(1);
    expect(on.changes()).toBe(0);
  });

  it('come and go while the page is there', async () => {
    const on = chrome({ frame: 'main' });
    expect((await on.frames.sessions()).length).toBe(1);
    const id = on.root.attach({ frame: 'late' });
    expect(on.changes()).toBe(1);
    const late = (await on.frames.sessions())[1] as CDPSession;
    let closed = 0;
    late.on('close', () => {
      closed += 1;
    });
    on.before(asked => (asked === 'late DOM.enable' ? new Promise(() => undefined) : undefined));
    const waiting = refusal(late.send('DOM.enable'));
    on.root.detach(id);
    on.root.detach(id);
    expect(await waiting).toContain('has been closed');
    expect(await refusal(late.send('DOM.enable'))).toContain('has been closed');
    expect([on.changes(), closed]).toEqual([2, 1]);
    expect((await on.frames.sessions()).length).toBe(1);
  });

  it('go with the page, those inside another too', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one', below: [{ frame: 'deep' }] }] });
    const [, one, deep] = await on.frames.sessions();
    on.tell('close');
    for (const session of [one, deep]) expect(await refusal(session!.send('DOM.enable'))).toContain('has been closed');
  });

  it('tell of another document, and pass on what Chrome refuses', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    const one = (await on.frames.sessions())[1] as CDPSession;
    const [id, session] = [...on.root.sessions][0]!;
    on.tell('Target.receivedMessageFromTarget', {
      sessionId: id,
      message: JSON.stringify({ method: 'DOM.documentUpdated', params: {} }),
    });
    expect(on.changes()).toBe(1);
    on.before(asked => {
      if (asked === 'one DOM.enable') throw new Error('not now');
    });
    expect(await refusal(one.send('DOM.enable'))).toContain('not now');
    on.root.sessions.delete(id);
    expect(await refusal(one.send('DOM.enable'))).toContain('No session');
    on.root.sessions.set(id, session);
  });

  it('are asked for again after Chrome refused them once', async () => {
    const on = chrome({ frame: 'main', below: [{ frame: 'one' }] });
    let refuses = true;
    on.before(asked => {
      if (refuses && asked === 'main Target.setAutoAttach') throw new Error('not now');
    });
    expect(await refusal(on.frames.sessions())).toContain('not now');
    refuses = false;
    expect((await on.frames.sessions()).length).toBe(2);
  });

  it('are compared one by one with the list Playwright holds', async () => {
    const on = chrome({ frame: 'main', inside: 1, below: [{ frame: 'one', inside: 2 }] });
    const lists = async (...names: (string | undefined)[]) => {
      on.listed.splice(0, on.listed.length, ...names.map(name => ({ _connection: { toImpl: () => ({ _id: name }) } })));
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
    on.root.attach({ frame: 'one', field: filled });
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
    for (const main of [
      { frame: 'main', elements: [undefined, 'one'], below: [] },
      { frame: 'main', elements: ['two'], below: [{ frame: 'two', elements: ['one'], below: [] }] },
    ] satisfies Site[]) {
      const on = chrome(main);
      expect(await refusal(on.fields.sensitiveNode())).toContain('withheld: a frame of this page could not be checked');
      const outer = [...on.root.sessions.values()][0] ?? on.root;
      outer.attach({ frame: 'one' });
      expect(await on.fields.sensitiveNode()).toBe(false);
    }
  });
  it('costs the look of a page without frames nothing more than one search', async () => {
    const on = chrome({ frame: 'main' });
    expect(await on.fields.sensitiveNode()).toBe(false);
    expect(on.asked.filter(each => /describeNode|getFrameTree|getSearchResults/u.test(each))).toEqual([]);
  });
  it('is found by the look for sensitive fields', async () => {
    for (const field of [undefined, filled]) {
      const on = chrome({ frame: 'main', elements: ['one'], below: [{ frame: 'one', field }] });
      expect(await on.fields.sensitiveNode()).toBe(field !== undefined);
    }
  });
});

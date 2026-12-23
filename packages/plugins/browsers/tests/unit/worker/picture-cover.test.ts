import { describe, expect, it } from 'bun:test';
import type { CDPSession } from 'playwright-core';
import { PictureCover } from '../../../daemon/worker/adapters/picture-cover.ts';
import { PictureWatch } from '../../../daemon/worker/capture/picture-watch.ts';

const VALUE = 'synthetic-known-value-551';

function chrome(answers: { readonly holds?: boolean; readonly placed?: object; readonly described?: object } = {}) {
  const sent: string[] = [];
  const heard = new Map<string, (event: unknown) => void>();
  const session = {
    on: (name: string, listener: (event: unknown) => void) => heard.set(name, listener),
    send: async (method: string, params: { functionDeclaration?: string } = {}) => {
      const act = params.functionDeclaration;
      sent.push(
        act === undefined ? method : act.includes('.animate(') ? 'place' : act.includes('.every(') ? 'holds' : 'lift',
      );
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'node' } };
      if (method === 'DOM.describeNode') return { node: answers.described ?? {} };
      if (act === undefined) return {};
      if (sent.at(-1) === 'place') return answers.placed ?? { result: { objectId: 'covers' } };
      return { result: { value: answers.holds ?? true } };
    },
  } as unknown as CDPSession;
  return { session, sent, tells: (name: string, event: unknown) => heard.get(name)?.(event) };
}

describe('the cover of a picture', () => {
  it('asks nothing of a page that has nothing to cover', async () => {
    const { session, sent } = chrome();
    const cover = await PictureCover.place(session, []);
    await cover.drawn();
    expect(await cover.holds()).toBe(true);
    await cover.lift();
    expect(sent).toEqual([]);
  });

  it('is on, checked and drawn before anything else, and lifted after', async () => {
    const { session, sent } = chrome();
    const cover = await PictureCover.place(session, [4, 5]);
    await cover.drawn();
    await cover.lift();
    expect(sent.slice(2)).toEqual([
      'DOM.resolveNode',
      'DOM.resolveNode',
      'place',
      'holds',
      'Page.captureScreenshot',
      'lift',
      'Runtime.releaseObject',
    ]);
  });

  it('refuses the picture when it cannot be placed, or does not take, and leaves nothing behind', async () => {
    const refused = chrome({ placed: { result: {}, exceptionDetails: {} } });
    await expect(PictureCover.place(refused.session, [4])).rejects.toThrow('could not be covered');
    const beaten = chrome({ holds: false });
    await expect(PictureCover.place(beaten.session, [4])).rejects.toThrow('could not be covered');
    expect(beaten.sent).toContain('lift');
  });
});

describe('what comes into a page while its picture is taken', () => {
  const watching = async (answers?: Parameters<typeof chrome>[0]) => {
    const page = chrome(answers);
    const known = [VALUE];
    const watch = new PictureWatch(text => known.some(value => text.includes(value)));
    const picture = await watch.begin([page.session]);
    return { ...page, watch, picture, known, clean: async () => await watch.clean(picture) };
  };

  it('is nothing to it when it is ordinary: rows, text and attributes', async () => {
    const { clean, tells } = await watching({
      described: { childNodeCount: 1, children: [{ nodeType: 3, nodeValue: 'hi' }] },
    });
    tells('DOM.childNodeInserted', { node: { nodeType: 1, nodeId: 9, backendNodeId: 90, childNodeCount: 1 } });
    tells('DOM.childNodeRemoved', { nodeId: 9 });
    tells('DOM.characterDataModified', { characterData: 'a new message' });
    tells('DOM.attributeModified', { name: 'type', value: 'text' });
    expect(await clean()).toBe(true);
  });

  const secret = { nodeType: 1, attributes: ['type', 'password'] };
  const cases: Record<string, readonly [string, unknown]> = {
    'a field': ['DOM.childNodeInserted', { node: secret }],
    'a field in a shadow root': ['DOM.shadowRootPushed', { root: { nodeType: 11, children: [secret] } }],
    'an element that becomes a field': ['DOM.attributeModified', { name: 'autocomplete', value: 'one-time-code' }],
    'text with a known value': ['DOM.characterDataModified', { characterData: `code ${VALUE}` }],
    'a block with a known value': [
      'DOM.childNodeInserted',
      { node: { nodeType: 1, children: [{ nodeType: 3, nodeValue: VALUE }] } },
    ],
  };
  for (const [name, [event, told]] of Object.entries(cases))
    it(`refuses the picture: ${name}`, async () => {
      const { clean, tells } = await watching();
      tells(event, told);
      expect(await clean()).toBe(false);
    });

  it('refuses it for what a block turns out to hold once it is read', async () => {
    for (const described of [secret, { nodeType: 1, children: [{ nodeType: 3, nodeValue: VALUE }] }]) {
      const { clean, tells } = await watching({ described });
      tells('DOM.childNodeInserted', { node: { nodeType: 1, nodeId: 9, backendNodeId: 90, childNodeCount: 1 } });
      expect(await clean()).toBe(false);
    }
  });

  it('starts each picture afresh, and reads the document again only when elements came', async () => {
    const { session, sent, watch, picture, tells } = await watching();
    const reads = () => sent.filter(method => method === 'DOM.getDocument').length;
    tells('DOM.attributeModified', { name: 'type', value: 'password' });
    watch.end(picture);
    const second = await watch.begin([session]);
    expect(await watch.clean(second)).toBe(true);
    expect(reads()).toBe(1);
    watch.end(second);
    tells('DOM.childNodeInserted', { node: { nodeType: 1 } });
    await watch.begin([session]);
    expect(reads()).toBe(2);
  });

  it('judges a text by what is known at the end too, and by what was known when it came', async () => {
    const later = await watching();
    later.tells('DOM.characterDataModified', { characterData: 'typed-in-another-tab' });
    later.known.push('typed-in-another-tab');
    expect(await later.clean()).toBe(false);
    const before = await watching();
    before.tells('DOM.characterDataModified', { characterData: VALUE });
    before.known.length = 0;
    expect(await before.clean()).toBe(false);
  });

  it('asks at once for what is in a new element and in its own shadow tree, and judges the answer', async () => {
    const { sent, tells, clean } = await watching();
    tells('DOM.childNodeInserted', {
      node: {
        nodeType: 1,
        nodeId: 9,
        shadowRoots: [{ nodeType: 11, nodeId: 10 }],
        contentDocument: { nodeType: 9, nodeId: 11 },
      },
    });
    tells('DOM.childNodeInserted', { node: { nodeType: 3, nodeId: 12, nodeValue: 'hi' } });
    expect(sent.filter(method => method === 'DOM.requestChildNodes').length).toBe(3);
    expect(await clean()).toBe(true);
    tells('DOM.setChildNodes', { nodes: [{ nodeType: 3, nodeValue: VALUE }] });
    expect(await clean()).toBe(false);
  });

  it('counts an element it could not follow as a field, unless the element is gone', async () => {
    for (const [reason, allowed] of [
      ['Could not find node with given id', true],
      ['Internal error', false],
    ] as const) {
      const page = await watching();
      const send = page.session.send.bind(page.session) as (method: string) => Promise<unknown>;
      page.session.send = (async (method: string) => {
        if (method === 'DOM.requestChildNodes') throw new Error(reason);
        return await send(method);
      }) as never;
      page.tells('DOM.childNodeInserted', { node: { nodeType: 1, nodeId: 9 } });
      expect(await page.clean(), reason).toBe(allowed);
    }
  });

  it('refuses more text than it can judge', async () => {
    const { tells, clean } = await watching();
    for (let at = 0; at < 5; at += 1)
      tells('DOM.characterDataModified', { characterData: String(at).repeat(1_048_576) });
    expect(await clean()).toBe(false);
  });

  it('is not blinded by an earlier picture that ran out of time and ends late', async () => {
    const { session, watch, picture, tells, clean } = await watching();
    const next = await watch.begin([session]);
    watch.end(picture);
    tells('DOM.characterDataModified', { characterData: VALUE });
    expect(await watch.clean(next)).toBe(false);
    expect(await clean()).toBe(false);
  });

  it('waits for the document an earlier picture still asks for, and asks again when that failed', async () => {
    const page = chrome();
    const waiting: PromiseWithResolvers<unknown>[] = [];
    const send = page.session.send.bind(page.session) as (method: string) => Promise<unknown>;
    page.session.send = (async (method: string) => {
      if (method !== 'DOM.enable') return await send(method);
      const answer = Promise.withResolvers<unknown>();
      waiting.push(answer);
      return await answer.promise;
    }) as never;
    let judged = 0;
    const watch = new PictureWatch(() => {
      judged += 1;
      return false;
    });
    const first = watch.begin([page.session]);
    let begun = false;
    const second = watch.begin([page.session]).then(picture => {
      begun = true;
      return picture;
    });
    await Bun.sleep(0);
    expect([waiting.length, begun]).toEqual([1, false]);
    waiting[0]?.resolve({});
    await first;
    const picture = await second;
    page.tells('DOM.childNodeInserted', { node: { nodeType: 1 } });
    const third = watch.begin([page.session]);
    waiting[1]?.reject(new Error('gone'));
    await expect(third).rejects.toThrow('gone');
    expect(judged).toBe(0);
    page.tells('DOM.characterDataModified', { characterData: 'nobody takes a picture now' });
    expect(judged).toBe(0);
    const fourth = watch.begin([page.session]);
    waiting[2]?.resolve({});
    expect(await fourth).toBeGreaterThan(picture);
    expect(waiting.length).toBe(3);
  });
});

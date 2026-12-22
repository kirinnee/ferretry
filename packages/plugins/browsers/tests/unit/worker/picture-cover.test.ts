import { describe, expect, it } from 'bun:test';
import type { CDPSession } from 'playwright-core';
import { PictureCover } from '../../../daemon/worker/capture/cover.ts';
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
        act === undefined ? method : act.includes('cancel()') ? 'lift' : act.includes('.every(') ? 'holds' : 'place',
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
    const watch = new PictureWatch(text => text.includes(VALUE));
    await watch.begin([page.session]);
    return { ...page, watch };
  };

  it('is nothing to it when it is ordinary: rows, text and attributes', async () => {
    const { watch, tells } = await watching({
      described: { childNodeCount: 1, children: [{ nodeType: 3, nodeValue: 'hi' }] },
    });
    tells('DOM.childNodeInserted', { node: { nodeType: 1, nodeId: 9, backendNodeId: 90, childNodeCount: 1 } });
    tells('DOM.childNodeRemoved', { nodeId: 9 });
    tells('DOM.characterDataModified', { characterData: 'a new message' });
    tells('DOM.attributeModified', { name: 'type', value: 'text' });
    expect(await watch.clean()).toBe(true);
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
      const { watch, tells } = await watching();
      tells(event, told);
      expect(await watch.clean()).toBe(false);
    });

  it('refuses it for what a block turns out to hold once it is read', async () => {
    for (const described of [secret, { nodeType: 1, children: [{ nodeType: 3, nodeValue: VALUE }] }]) {
      const { watch, tells } = await watching({ described });
      tells('DOM.childNodeInserted', { node: { nodeType: 1, nodeId: 9, backendNodeId: 90, childNodeCount: 1 } });
      expect(await watch.clean()).toBe(false);
    }
  });

  it('starts each picture afresh, and reads the document again only when elements came', async () => {
    const { session, sent, watch, tells } = await watching();
    const reads = () => sent.filter(method => method === 'DOM.getDocument').length;
    tells('DOM.attributeModified', { name: 'type', value: 'password' });
    watch.end();
    await watch.begin([session]);
    expect(await watch.clean()).toBe(true);
    expect(reads()).toBe(1);
    watch.end();
    tells('DOM.childNodeInserted', { node: { nodeType: 1 } });
    await watch.begin([session]);
    expect(reads()).toBe(2);
  });
});

import { describe, expect, it } from 'bun:test';
import type { CDPSession, Page } from 'playwright-core';
import type { BrowserInputFacts } from '../../../daemon/target/lib/contracts.ts';
import { CaptureFields } from '../../../daemon/worker/capture/fields.ts';
import { CaptureValues } from '../../../daemon/worker/capture/values.ts';
import { LONE_TARGET, loneBrowser } from '../../support/lone-page.ts';

const TYPED = 'synthetic-typed-930114';
const OTHER = 'synthetic-other-771205';
const NUMBER = 7;

/** One element of a document, always with the same number. */
interface Shown {
  readonly document?: string;
  readonly type: 'password' | 'text';
  readonly autocomplete?: string;
  readonly value: string;
}

/** A page that shows one document after another in the same frame. */
function tab() {
  let shown: Shown = { type: 'text', value: '' };
  /** What the frame is said to show after the snapshot, when that is something else. */
  let later: string | undefined;
  /** Whether the frame is only there after the snapshot. */
  let isNew = false;
  let trees = 0;
  let marks = 0;
  const send = async (method: string): Promise<unknown> => {
    if (method === 'Target.getTargetInfo') return LONE_TARGET;
    if (method === 'DOM.getBoxModel') return { model: { border: [1, 2, 11, 2, 11, 7, 1, 7] } };
    if (method === 'Page.getFrameTree') {
      trees += 1;
      const loaderId = trees % 2 === 0 ? (later ?? shown.document) : shown.document;
      if (isNew && trees % 2 === 1) return { frameTree: { frame: { id: 'above', loaderId: 'A' } } };
      return { frameTree: { frame: { id: 'main', ...(loaderId === undefined ? {} : { loaderId }) } } };
    }
    return {
      strings: ['main', 'type', shown.type, shown.value, 'INPUT', 'autocomplete', shown.autocomplete ?? ''],
      documents: [
        {
          frameId: 0,
          nodes: {
            backendNodeId: [NUMBER],
            attributes: [[1, 2, 5, 6]],
            nodeName: [4],
            nodeValue: [-1],
            inputValue: { index: [0], value: [3] },
          },
          layout: { nodeIndex: [0], bounds: [[1, 2, 10, 5]] },
        },
      ],
    };
  };
  const alone = loneBrowser();
  const page = { isClosed: () => false, frames: () => [], context: () => ({ browser: () => alone }) };
  const values = new CaptureValues();
  const fields = new CaptureFields(
    page as unknown as Page,
    async () => ({ send, on: () => undefined }) as unknown as CDPSession,
    values,
    {
      mark: () => {
        marks += 1;
      },
      held: () => marks > 0,
    },
    () => undefined,
    async () => undefined,
  );
  return {
    values,
    fields,
    changesDuringTheLook: (document: string) => {
      later = document;
    },
    comesDuringTheLook: () => {
      isNew = true;
    },
    scan: (next: Shown) => {
      shown = next;
      return fields.scan();
    },
    /** The elements a cover is laid over once the page shows this. */
    hides: async (next: Shown) => {
      shown = next;
      return (await fields.scan()).hides;
    },
  };
}

describe('a field of a page', () => {
  it('is covered in its own document alone, also when an element of the next one has the same number', async () => {
    const t = tab();
    expect(await t.hides({ document: 'A', type: 'password', value: TYPED })).toEqual([NUMBER]);
    expect(await t.hides({ document: 'B', type: 'text', value: 'plain words' })).toEqual([]);
  });

  it('stays covered as long as it is there and when its document comes back, whatever it says it is by then', async () => {
    const t = tab();
    await t.hides({ document: 'A', type: 'password', value: TYPED });
    expect(await t.hides({ document: 'A', type: 'text', value: '' })).toEqual([NUMBER]);
    await t.hides({ document: 'B', type: 'text', value: '' });
    expect(await t.hides({ document: 'A', type: 'text', value: 'plain words' })).toEqual([NUMBER]);
  });

  it('keeps its last value masked when its document is gone, and masks no words of the next one', async () => {
    const t = tab();
    await t.hides({ document: 'A', type: 'password', value: TYPED });
    await t.hides({ document: 'B', type: 'text', value: 'harmless words' });
    await t.hides({ document: 'C', type: 'password', value: OTHER });
    expect(t.values.text(`${TYPED} ${OTHER} harmless words`)).toBe('[redacted] [redacted] harmless words');
    // What shows it again is covered too.
    expect(await t.hides({ document: 'D', type: 'text', value: TYPED })).toEqual([NUMBER]);
  });

  it('counts one value once however many pages it was typed on', async () => {
    const t = tab();
    for (let n = 0; n < 5_000; n += 1) await t.hides({ document: `D${n}`, type: 'password', value: TYPED });
    expect(t.values.text(TYPED)).toBe('[redacted]');
  });

  it('is of its document also when Ferretry filled it', async () => {
    const t = tab();
    const field = { fieldId: 'f', frameId: 'main', ownerFrame: 'main', ownerLoader: 'A', backendNodeId: NUMBER };
    t.fields.remember({ fields: [field] } as unknown as BrowserInputFacts, [{ field: 'f', text: TYPED }]);
    expect(await t.hides({ document: 'A', type: 'text', value: '' })).toEqual([NUMBER]);
    expect(await t.hides({ document: 'B', type: 'text', value: '' })).toEqual([]);
  });

  it('is covered in every document of its frame when its own could not be named', async () => {
    const t = tab();
    const field = { fieldId: 'f', frameId: 'main', backendNodeId: NUMBER };
    t.fields.remember({ fields: [field] } as unknown as BrowserInputFacts, [{ field: 'f', text: TYPED }]);
    expect(await t.hides({ document: 'B', type: 'text', value: '' })).toEqual([NUMBER]);
    const unnamed = tab();
    await unnamed.hides({ type: 'password', value: TYPED });
    expect(await unnamed.hides({ type: 'text', value: '' })).toEqual([NUMBER]);
  });

  it('gives no answer about a frame that came during the look', async () => {
    const t = tab();
    t.comesDuringTheLook();
    await expect(t.hides({ document: 'A', type: 'password', value: TYPED })).rejects.toThrow('related pages changed');
  });

  it('gives no answer about a page that went to another document during the look', async () => {
    const t = tab();
    t.changesDuringTheLook('B');
    await expect(t.hides({ document: 'A', type: 'text', value: '' })).rejects.toThrow('related pages changed');
  });
});

describe('a card field', () => {
  const CARD = { document: 'A', type: 'text', autocomplete: 'billing CC-Number' } as const;
  const NUMBER_TYPED = '4111 1111 1111 1111';

  it('is covered and masked while it is filled, however the number is written, and shown while it is empty', async () => {
    const t = tab();
    expect(await t.hides({ ...CARD, value: '' })).toEqual([]);
    expect(await t.hides({ ...CARD, value: NUMBER_TYPED })).toEqual([NUMBER]);
    expect(t.values.text(`${NUMBER_TYPED} 4111111111111111 1111`)).toBe('[redacted] [redacted] 1111');
    // Also when it says it is something else by then.
    expect(await t.hides({ ...CARD, autocomplete: 'off', value: NUMBER_TYPED })).toEqual([NUMBER]);
  });

  it('leaves the files of the browser alone, and only says that the page holds something while it does', async () => {
    const t = tab();
    expect((await t.scan({ ...CARD, value: NUMBER_TYPED })).holds).toBe(true);
    expect((await t.scan({ ...CARD, autocomplete: 'off', value: NUMBER_TYPED })).holds).toBe(true);
    expect((await t.scan({ ...CARD, value: '' })).holds).toBe(false);
    expect((await t.scan({ document: 'B', type: 'text', value: 'a receipt' })).holds).toBe(false);
    expect(t.fields.protectedInput()).toBe(false);
    // The next page writes the number out.
    expect((await t.scan({ document: 'B', type: 'text', value: NUMBER_TYPED })).holds).toBe(true);
    expect(t.fields.protectedInput()).toBe(false);
  });

  it('is covered for ferrets alone: a person goes on seeing it, and what shows the same number', async () => {
    const t = tab();
    const filled = await t.scan({ ...CARD, value: NUMBER_TYPED });
    expect([filled.hides, filled.person.hides, filled.person.rects]).toEqual([[NUMBER], [], []]);
    expect(filled.rects).toHaveLength(1);
    const shownAgain = await t.scan({ document: 'B', type: 'text', value: NUMBER_TYPED });
    expect([shownAgain.hides, shownAgain.person.hides]).toEqual([[NUMBER], []]);
    const secret = await t.scan({ document: 'C', type: 'password', value: TYPED });
    expect([secret.hides, secret.person.hides]).toEqual([[NUMBER], [NUMBER]]);
  });

  it('is hidden from everybody when Ferretry filled it, also when it was seen empty before', async () => {
    for (const ownerLoader of ['A', undefined]) {
      const t = tab();
      await t.scan({ ...CARD, value: '' });
      const field = { fieldId: 'f', frameId: 'main', ownerFrame: 'main', ownerLoader, backendNodeId: NUMBER };
      t.fields.remember({ fields: [field] } as unknown as BrowserInputFacts, [{ field: 'f', text: NUMBER_TYPED }]);
      expect((await t.scan({ ...CARD, value: NUMBER_TYPED })).person.hides).toEqual([NUMBER]);
    }
  });

  it('paints its date, which stays in every other text', async () => {
    const t = tab();
    const scan = await t.scan({ ...CARD, autocomplete: 'cc-exp', value: '12 / 2028' });
    expect([scan.hides, scan.person.hides, scan.holds]).toEqual([[NUMBER], [], true]);
    expect(t.values.text('due 12 / 2028')).toBe('due 12 / 2028');
    expect(await t.hides({ document: 'B', type: 'text', value: '12 / 2028' })).toEqual([]);
  });

  it('is a password as soon as it says so, and stays one', async () => {
    const t = tab();
    await t.scan({ ...CARD, value: '' });
    await t.scan({ ...CARD, type: 'password', value: '' });
    expect(await t.hides({ ...CARD, value: '' })).toEqual([NUMBER]);
    await t.scan({ ...CARD, value: NUMBER_TYPED });
    expect(t.fields.protectedInput()).toBe(true);
  });
});

import { expect, it } from 'bun:test';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { BrowserCapture } from '../../../daemon/worker/capture/index.ts';
import { PageDocuments } from '../../../daemon/worker/page-documents.ts';
import { Screencasts } from '../../../daemon/worker/screencasts.ts';
import { LONE_TARGET, loneBrowser } from '../../support/lone-page.ts';

const alone = loneBrowser();

/**
 * Chrome 156 stamps a screencast frame with the time it PLANS to show it, about 10 ms after it hands the frame over; Chrome 154
 * stamped the past. A frame may only be sent once a clean field scan has ended after its stamp, so on 156 most frames were withheld
 * and a watcher's picture stood still for seconds.
 */
function screen() {
  let now = 1_000_000;
  const scans: number[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const page = {} as Page;
  const context = {
    pages: () => [page],
    on: () => undefined,
    newCDPSession: async () => session,
    browser: () => alone,
  } as unknown as BrowserContext;
  Object.assign(page, { context: () => context, frames: () => [], isClosed: () => false, on: () => undefined });
  let waited: number[] = [];
  let duringWait: () => void = () => undefined;
  let describe: (asked: { nodeId?: number; backendNodeId?: number }) => Promise<unknown> = async () => ({ node: {} });
  const session = {
    on: (name: string, heard: (event: unknown) => void) => listeners.set(name, heard),
    send: async (method: string, params: object) => {
      if (method === 'Target.getTargetInfo') return LONE_TARGET;
      if (method === 'DOM.describeNode') return await describe(params);
      if (method !== 'DOM.performSearch') return {};
      scans.push(now);
      return { searchId: 'one', resultCount: 0 };
    },
  } as unknown as CDPSession;
  const capture = new BrowserCapture(
    async () => {
      throw new Error("the guard listens and scans over a session of its own, never the page's shared one");
    },
    async () => {
      throw new Error('a clean page is never composed');
    },
    work => work,
    () => now,
    async milliseconds => {
      waited.push(milliseconds);
      now += milliseconds;
      duringWait();
    },
  );
  return {
    capture,
    page,
    waited: () => waited,
    scans,
    /** The clean scan before the first frame, as a cast starts with. */
    start: async () => {
      await capture.prepareFrames(page);
      waited = [];
    },
    /** A frame handed over now, stamped `ahead` ms from now. */
    frame: async (ahead: number) => {
      now += 16;
      return await capture.frame(page, 'pixels', (now + ahead) / 1000);
    },
    now: () => now,
    /** A frame handed over now whose turn comes only after `meanwhile`: another frame was being checked. */
    held: async (ahead: number, meanwhile: () => Promise<unknown>) => {
      const [receivedAt, stamp] = [now, (now + ahead) / 1000];
      await meanwhile();
      return await capture.frame(page, 'pixels', stamp, receivedAt);
    },
    /** What Chrome answers when it is asked for a block. */
    describes: (answer: typeof describe) => {
      describe = answer;
    },
    while: (work: () => void) => {
      duringWait = work;
    },
    aFieldTurnsPlain: () => listeners.get('DOM.attributeRemoved')?.({ name: 'type' }),
    emit: (name: string, event: unknown) => listeners.get(name)?.(event),
  };
}

it('sends a frame stamped a little ahead of the clock, after a scan that really ended past its stamp', async () => {
  const on = screen();
  await on.start();
  for (const ahead of [10, 12, 9, 25]) {
    const stamp = on.now() + 16 + ahead;
    expect(await on.frame(ahead)).toBe('pixels');
    expect(on.scans.at(-1)).toBeGreaterThanOrEqual(stamp);
  }
  expect(on.waited()).toEqual([10, 12, 9, 25]);
});

it('waits for no frame stamped in the past', async () => {
  const on = screen();
  await on.start();
  expect(await on.frame(-3)).toBe('pixels');
  expect(on.waited()).toEqual([]);
});

it('withholds a frame stamped far ahead, at once', async () => {
  const on = screen();
  await on.start();
  await expect(on.frame(5_000)).rejects.toThrow('no clean inspection');
  expect(on.waited()).toEqual([]);
});

it('withholds a frame when a field changed its type during the wait', async () => {
  const on = screen();
  await on.start();
  on.while(on.aFieldTurnsPlain);
  await expect(on.frame(10)).rejects.toThrow('no clean inspection');
});

it('withholds a frame stamped after a clean scan that its drawing may have preceded', async () => {
  const on = screen();
  await on.start();
  // The field was a password for a moment: the scan of the frame after that one is clean, and ends before the first is stamped.
  on.aFieldTurnsPlain();
  await expect(on.frame(-1)).rejects.toThrow('no clean inspection');
  await expect(on.frame(3)).rejects.toThrow('no clean inspection');
  expect(await on.frame(3)).toBe('pixels');
});

it('withholds a frame that was already handed over when the clean scan before it ended, however far ahead its stamp', async () => {
  for (const ahead of [12, 25, 40, 60, 90]) {
    const on = screen();
    await on.start();
    const sent = on.held(ahead, async () => {
      on.aFieldTurnsPlain();
      await on.capture.prepareFrames(on.page).catch(() => undefined);
    });
    await expect(sent, `${String(ahead)} ms ahead`).rejects.toThrow('no clean inspection');
  }
});

it('never sends a native picture again once an element was a password or code field, for however short a time', async () => {
  // The shapes Chrome sends: a changed attribute, the inserted element itself, a shadow host’s own light children.
  const becomes: readonly [string, unknown][] = [
    ['DOM.attributeModified', { name: 'type', value: 'PASSWORD' }],
    ['DOM.attributeModified', { name: 'autocomplete', value: 'section-a one-time-code' }],
    ['DOM.childNodeInserted', { node: { nodeType: 1, attributes: ['id', 'x', 'type', 'password'] } }],
    [
      'DOM.childNodeInserted',
      { node: { nodeType: 1, shadowRoots: [{}], children: [{ attributes: ['autocomplete', 'new-password'] }] } },
    ],
  ];
  for (const [name, event] of becomes) {
    const on = screen();
    await on.start();
    on.emit(name, event);
    on.aFieldTurnsPlain();
    // No scan ever saw the field, yet every later picture is the guard's own.
    expect(on.capture.paintsOwnPixels(on.page), JSON.stringify(event)).toBe(true);
  }
  const plain = screen();
  await plain.start();
  plain.emit('DOM.attributeModified', { name: 'type', value: 'text' });
  plain.emit('DOM.childNodeInserted', { node: { nodeType: 1, attributes: ['type', 'button', 'title', 'password'] } });
  expect(plain.capture.paintsOwnPixels(plain.page)).toBe(false);
});

/** What Chrome 154 and 156 send for a block inserted with innerHTML: a count, never the children. */
const BLOCK = { node: { nodeId: 7, backendNodeId: 70, nodeType: 1, localName: 'div', childNodeCount: 1 } };
const FORM = {
  node: { childNodeCount: 1, children: [{ childNodeCount: 1, children: [{ attributes: ['type', 'password'] }] }] },
};
const HARMLESS = { node: { childNodeCount: 1, children: [{ attributes: ['class', 'x'] }] } };

it('looks into an inserted block at once, so a field nested in it is known although it is gone before any scan', async () => {
  const asked: unknown[] = [];
  const cases: readonly [string, readonly [string, unknown][], unknown][] = [
    ['a form in a block', [['DOM.childNodeInserted', BLOCK]], FORM],
    [
      'a closed shadow root in a block',
      [['DOM.childNodeInserted', BLOCK]],
      {
        node: {
          childNodeCount: 1,
          children: [{ shadowRoots: [{ children: [{ attributes: ['type', 'password'] }] }] }],
        },
      },
    ],
    [
      'a shadow root the event only counts the children of',
      [
        [
          'DOM.childNodeInserted',
          { node: { ...BLOCK.node, childNodeCount: 0, children: [], shadowRoots: [{ nodeId: 8, childNodeCount: 1 }] } },
        ],
      ],
      { node: { childNodeCount: 0, shadowRoots: FORM.node.children } },
    ],
    [
      'a frame in a block',
      [['DOM.childNodeInserted', BLOCK]],
      { node: { childNodeCount: 1, children: [{ contentDocument: FORM.node }] } },
    ],
    [
      'an empty block filled later',
      [
        ['DOM.childNodeInserted', { node: { ...BLOCK.node, childNodeCount: 0 } }],
        ['DOM.childNodeCountUpdated', { nodeId: 7, childNodeCount: 1 }],
      ],
      FORM,
    ],
    [
      'a shadow root attached and filled later',
      [
        ['DOM.shadowRootPushed', { hostId: 7, root: { nodeId: 7, backendNodeId: 70, childNodeCount: 0 } }],
        ['DOM.childNodeCountUpdated', { nodeId: 7, childNodeCount: 1 }],
      ],
      FORM,
    ],
  ];
  for (const [what, events, answer] of cases) {
    const on = screen();
    await on.start();
    on.describes(async params => {
      asked.push(params.backendNodeId);
      return answer;
    });
    for (const [name, event] of events) on.emit(name, event);
    await on.capture.prepareFrames(on.page).catch(() => undefined);
    expect(on.capture.paintsOwnPixels(on.page), what).toBe(true);
  }
  // Always by the id that still names a block the page has removed
  expect(asked).toEqual([70, 70, 70, 70, 70, 70]);
});

it('sends no picture while a look into an inserted block is still out', async () => {
  const on = screen();
  await on.start();
  let answer: (value: unknown) => void = () => undefined;
  on.describes(
    async () =>
      await new Promise(resolve => {
        answer = resolve;
      }),
  );
  on.emit('DOM.childNodeInserted', BLOCK);
  let ended = '';
  // The scans of these two frames are clean, and the second is dated well after the first: only the look can know
  const first = on.capture.prepareFrames(on.page).catch(() => undefined);
  const second = on.frame(-1).then(
    () => (ended = 'sent'),
    () => (ended = 'withheld'),
  );
  for (let n = 0; n < 50; n += 1) await Promise.resolve();
  expect(ended).toBe('');
  answer(FORM);
  await Promise.all([first, second]);
  expect(ended).toBe('withheld');
  expect(on.capture.paintsOwnPixels(on.page)).toBe(true);
});

it('keeps streaming a page that inserts and removes harmless blocks, and never takes it for one with a field', async () => {
  const on = screen();
  await on.start();
  on.describes(async () => HARMLESS);
  let sent = 0;
  for (let n = 0; n < 40; n += 1) {
    if (n % 4 === 0) for (let k = 0; k < 5; k += 1) on.emit('DOM.childNodeInserted', BLOCK);
    if ((await on.frame(-1).catch(() => '')) === 'pixels') sent += 1;
  }
  expect(on.capture.paintsOwnPixels(on.page)).toBe(false);
  // Not one more is withheld than for the insertion itself: the frame after it, and those its clean scan is too young for
  expect(sent).toBeGreaterThanOrEqual(10);
});

it('takes a block it cannot read for one with a field, unless the block or the page is gone: that only refuses the picture', async () => {
  for (const [error, marked] of [
    ['Protocol error (DOM.describeNode): No node found for given backend id', false],
    ['Protocol error (DOM.describeNode): Could not find node with given id', false],
    ['Protocol error (DOM.describeNode): Internal error', true],
    ['Protocol error (DOM.describeNode): Target page, context or browser has been closed', false],
    ['Protocol error (DOM.describeNode): Inspected target navigated or closed', false],
  ] as const) {
    const on = screen();
    await on.start();
    on.describes(async () => {
      throw new Error(error);
    });
    on.emit('DOM.childNodeInserted', BLOCK);
    await expect(on.frame(-1), error).rejects.toThrow();
    expect(on.capture.paintsOwnPixels(on.page), error).toBe(marked);
  }
});

it('counts nothing as inspected that was drawn before it found an inserted block already emptied', async () => {
  const on = screen();
  await on.start();
  let empty = () => {};
  on.describes(
    async () =>
      await new Promise(resolve => {
        empty = () => resolve({ node: { childNodeCount: 0 } });
      }),
  );
  on.emit('DOM.childNodeInserted', BLOCK);
  const primed = on.capture.prepareFrames(on.page).then(
    () => 'sent',
    () => 'refused',
  );
  for (let n = 0; n < 50; n += 1) await Promise.resolve();
  empty();
  // That scan was clean, but it ended before the block was found empty: neither its own picture nor a later one may lean on it
  expect(await primed).toBe('refused');
  for (let n = 0; n < 3; n += 1) await expect(on.frame(-1)).rejects.toThrow('no clean inspection');
  expect(await on.frame(-1)).toBe('pixels');
  expect(on.capture.paintsOwnPixels(on.page)).toBe(false);
});

it('reads a list that a script fills row by row once or twice, not once per row', async () => {
  const on = screen();
  await on.start();
  let [reads, rows] = [0, 0];
  on.describes(async () => {
    reads += 1;
    return { node: { childNodeCount: rows } };
  });
  on.emit('DOM.childNodeInserted', { node: { ...BLOCK.node, childNodeCount: 0 } });
  for (rows = 1; rows <= 2_000; rows += 1) on.emit('DOM.childNodeCountUpdated', { nodeId: 7, childNodeCount: rows });
  await on.capture.prepareFrames(on.page).catch(() => undefined);
  expect(reads).toBeGreaterThanOrEqual(1);
  expect(reads).toBeLessThanOrEqual(2);
  expect(on.capture.paintsOwnPixels(on.page)).toBe(false);
});

it('reads a block once more when it was filled while it was being read', async () => {
  const on = screen();
  await on.start();
  const answers = [HARMLESS, FORM];
  let first = () => {};
  on.describes(async () => {
    const answer = answers.shift();
    if (answer === HARMLESS) await new Promise<void>(resolve => (first = resolve));
    return answer;
  });
  on.emit('DOM.childNodeInserted', BLOCK);
  await Promise.resolve();
  await Promise.resolve();
  on.emit('DOM.childNodeCountUpdated', { nodeId: 7, childNodeCount: 1 });
  const primed = on.capture.prepareFrames(on.page).catch(() => undefined);
  for (let n = 0; n < 50; n += 1) await Promise.resolve();
  first();
  await primed;
  expect(answers).toEqual([]);
  expect(on.capture.paintsOwnPixels(on.page)).toBe(true);
});

it('names a block by the id that outlives its removal, also when Chrome only told of it by itself', async () => {
  const on = screen();
  await on.start();
  const asked: unknown[] = [];
  on.describes(async params => {
    asked.push({ ...params, depth: undefined, pierce: undefined });
    return HARMLESS;
  });
  on.emit('DOM.setChildNodes', { parentId: 7, nodes: [{ nodeId: 8, backendNodeId: 80, childNodeCount: 0 }] });
  on.emit('DOM.childNodeCountUpdated', { nodeId: 8, childNodeCount: 1 });
  await on.capture.prepareFrames(on.page).catch(() => undefined);
  // Once it is removed its number means nothing any more
  on.emit('DOM.childNodeInserted', BLOCK);
  await on.capture.prepareFrames(on.page).catch(() => undefined);
  on.emit('DOM.childNodeInserted', { node: { ...BLOCK.node, childNodeCount: 0 } });
  on.emit('DOM.childNodeRemoved', { nodeId: 7 });
  on.emit('DOM.childNodeCountUpdated', { nodeId: 7, childNodeCount: 1 });
  await on.capture.prepareFrames(on.page).catch(() => undefined);
  expect(asked).toEqual([{ backendNodeId: 80 }, { backendNodeId: 70 }, { nodeId: 7 }]);
});

it('reads nothing once the page is guarded for good, or once its last viewer left', async () => {
  for (const end of ['guarded', 'left'] as const) {
    const on = screen();
    await on.start();
    let reads = 0;
    on.describes(async () => {
      reads += 1;
      return HARMLESS;
    });
    if (end === 'guarded') on.emit('DOM.attributeModified', { name: 'type', value: 'password' });
    else on.capture.framesEnded(on.page);
    for (let n = 0; n < 100; n += 1) on.emit('DOM.childNodeInserted', BLOCK);
    for (let n = 0; n < 50; n += 1) await Promise.resolve();
    expect(reads, end).toBe(0);
  }
  // A viewer who comes back is guarded as before
  const on = screen();
  await on.start();
  on.capture.framesEnded(on.page);
  await on.start();
  on.describes(async () => FORM);
  on.emit('DOM.childNodeInserted', BLOCK);
  await on.capture.prepareFrames(on.page).catch(() => undefined);
  expect(on.capture.paintsOwnPixels(on.page)).toBe(true);
});

const FIELD = {
  node: { nodeId: 9, backendNodeId: 90, nodeType: 1, childNodeCount: 0, attributes: ['type', 'password'] },
};

for (const [what, block] of [
  ['a password field', FIELD],
  ['a password field nested in a block', BLOCK],
] as const) {
  it(`marks the page for ${what} that comes and goes while its cast is started again for a viewer who is still there`, async () => {
    const on = screen();
    on.describes(async () => FORM);
    const session = { send: async () => ({}), on: () => undefined, off: () => undefined } as unknown as CDPSession;
    let resizing: () => void = () => undefined;
    const casts = new Screencasts({
      documents: new PageDocuments(() => 1),
      now: on.now,
      timers: { set: () => 0, clear: () => undefined },
      capture: on.capture,
      id: () => 'page-1',
      session: async () => session,
      viewport: () => ({ width: 390, height: 700 }),
      applyViewport: async () => resizing(),
      queue: async (_, work) => await work(),
      send: () => undefined,
    });
    await casts.start(on.page, { width: 390, height: 700 });
    expect(on.capture.paintsOwnPixels(on.page)).toBe(false);
    resizing = () => {
      on.emit('DOM.childNodeInserted', block);
      on.emit('DOM.childNodeRemoved', { nodeId: block.node.nodeId });
    };
    await casts.start(on.page, { width: 300, height: 500 });
    expect(on.capture.paintsOwnPixels(on.page)).toBe(true);
    await expect(on.frame(0)).rejects.toThrow();
  });
}

it('stays asleep when a frame is still being checked as the last viewer leaves, and marks a field it is told of all the same', async () => {
  const on = screen();
  await on.start();
  let reads = 0;
  on.describes(async () => {
    reads += 1;
    return HARMLESS;
  });
  on.while(() => on.capture.framesEnded(on.page));
  await on.frame(10).catch(() => undefined);
  expect(on.waited().length).toBeGreaterThan(0);
  for (let n = 0; n < 100; n += 1) on.emit('DOM.childNodeInserted', BLOCK);
  for (let n = 0; n < 50; n += 1) await Promise.resolve();
  expect(reads).toBe(0);
  expect(on.capture.paintsOwnPixels(on.page)).toBe(false);
  on.emit('DOM.childNodeInserted', FIELD);
  expect(on.capture.paintsOwnPixels(on.page)).toBe(true);
});

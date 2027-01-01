/**
 * The box and the shared draft when a frame lands BETWEEN a drawing and the effect that follows it. A layout effect stands
 * in that gap: it runs after the box is drawn and before the hook compares the box with the draft. On 2026-12-22 sent
 * words came back into the box there, on every open page, and went out again with the next message.
 */
import { afterEach, expect, test } from 'bun:test';
import { ensureDom, render, run, runAsync } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useLayoutEffect, useMemo, useState } from 'react';
import { DaemonDraftStore } from '../../../../app/composer/drafts.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { type SharedDraft, useSharedDraft } from '../../../../app/composer/use-shared-draft.ts';
import { applyTextOp, type DraftClientFrame, DraftClientFrameSchema, type TextOp } from '../../../../contract/index.ts';

ensureDom();

const daemon = daemonConnection('live');
const GENERATION = 'gen-1';
const applied = (text: TextOp, rev: number) => ({ generation: GENERATION, epoch: 0, rev, text, add: [], remove: [] });
/** Another page's edit. */
const theirs = (text: TextOp, rev: number) => ({
  kind: 'edit',
  id: `them-${rev}`,
  epoch: 0,
  rev,
  applied: applied(text, rev),
});
/** This page's own edit, told again by the catch-up of a new stream. */
const theirsAs = (id: string, text: TextOp, rev: number) => ({ ...theirs(text, rev), id });
const ack = (id: string, text: TextOp, rev: number) => ({
  kind: 'ack',
  id,
  epoch: 0,
  rev,
  applied: applied(text, rev),
});
const emptyDraft = (ferret: string) => ({
  kind: 'snapshot',
  snapshot: {
    v: 1,
    ferret,
    generation: GENERATION,
    epoch: 0,
    rev: 1,
    text: '',
    items: [],
    updatedAt: '2026-11-01T00:00:00.000Z',
  },
});
const shot = { kind: 'attachment' as const, id: 'att_1', name: 'shot.png', mime: 'image/png', bytes: 4 };
const settle = async (): Promise<void> =>
  await runAsync(async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });

/** What can happen in the gap between a drawing and the hook's look at it. */
interface Gap {
  readonly down: (frame: object) => void;
  /** The send stops waiting for the last key's answer. */
  readonly endWait: () => void;
  /** Only the oldest wait ends: another send may still be waiting. */
  readonly endFirstWait: () => void;
  readonly attach: () => void;
}

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

/** One page's box on an empty draft. `onDrawn` is called with each text the box has just drawn, before the hook looks at it. */
const openPage = async (
  onDrawn: (text: string, gap: Gap) => void = () => undefined,
  onSwitched: (gap: Gap) => void = () => undefined,
) => {
  const streams: ((frame: string) => void)[] = [];
  /** To the first ferret's stream, or the one of the ferret switched to. */
  const down = (frame: object, stream = 0): void => streams[stream]?.(JSON.stringify(frame));
  const up: DraftClientFrame[] = [];
  /** The streams this page closed, in order. */
  const closed: number[] = [];
  const client: Pick<PluginClient, 'socket'> = {
    socket: (_key, _params, listeners) => {
      const stream = streams.push(frame => listeners.onFrame(frame)) - 1;
      return {
        send: frame => up.push(DraftClientFrameSchema.parse(JSON.parse(String(frame)))),
        close: () => closed.push(stream),
      };
    },
  };
  const waits: (() => void)[] = [];
  const timers = {
    now: () => 0,
    after: (milliseconds: number, action: () => void) => {
      if (milliseconds === 1_000) waits.push(action);
      return () => undefined;
    },
  };
  const gap: Gap = {
    down,
    endWait: () => {
      for (const end of waits.splice(0)) end();
    },
    endFirstWait: () => waits.shift()?.(),
    attach: () => shared?.changeItems({ add: [shot] }),
  };
  const restoreStore = new DaemonDraftStore({ getItem: () => null, setItem: () => undefined }, 'restore');
  let id = 0;
  const ids = () => `me-${++id}`;
  const drawn: string[] = [];
  let setBox: (text: string) => void = () => undefined;
  let show: (ferret: string) => void = () => undefined;
  let shared: SharedDraft | undefined;
  const Box = () => {
    const [text, setText] = useState('');
    const [ferret, setFerret] = useState('sess-one');
    const scope = useMemo(() => daemonFerretScope(daemon, ferret), [ferret]);
    setBox = setText;
    show = setFerret;
    useLayoutEffect(() => {
      drawn.push(text);
      onDrawn(text, gap);
    }, [text]);
    useLayoutEffect(() => {
      if (ferret !== 'sess-one') onSwitched(gap);
    }, [ferret]);
    shared = useSharedDraft({ client, scope, text, setText, timers, ids, restoreStore });
    return null;
  };
  const root = render(<Box />);
  opened.push(() => run(() => root.unmount()));
  const frames = async (...list: readonly object[]): Promise<void> => {
    run(() => {
      for (const frame of list) down(frame);
    });
    await settle();
  };
  await settle();
  await frames(emptyDraft('sess-one'), { kind: 'ready' });
  return {
    frames,
    drawn,
    box: () => drawn.at(-1),
    closed: () => closed,
    down,
    endFirstWait: () => run(gap.endFirstWait),
    enter: (text: string) => run(() => setBox(text)),
    /** Its page closes, and its words go on in another box. */
    leaveEmpty: () => shared?.leaveEmpty(),
    /** The other ferret and its own words, in one render, as the composer switches. */
    show: async (ferret: string, text: string) => {
      run(() => {
        show(ferret);
        setBox(text);
      });
      await settle();
    },
    switchTo: async (ferret: string) => {
      run(() => show(ferret));
      await settle();
      run(() => {
        down(emptyDraft(ferret), 1);
        down({ kind: 'ready' }, 1);
      });
      await settle();
    },
    edits: () => up.flatMap(frame => (frame.kind === 'edit' ? [{ id: frame.id, text: frame.edit.text }] : [])),
    /** Enter in a composer that keeps the words in the box until the send has landed. */
    sendAndHold: () =>
      run(() => {
        if (shared !== undefined) void shared.sendClear(shared.markSend());
      }),
    /** Enter pressed: what the composer does with the words, the clear waiting for the last key's answer. */
    send: (requestId: string) =>
      run(() => {
        if (shared === undefined) return;
        const mark = shared.markSend();
        void shared.sendClear(mark);
        setBox(shared.sent(mark, requestId) ?? '');
      }),
  };
};

test('another page: the emptying that lands right after its words were drawn is not undone', async () => {
  // Arrange — this page draws the other page's words, and their send's clear lands before it has looked at them.
  let cleared = false;
  const page = await openPage((text, { down }) => {
    if (text !== 'status please' || cleared) return;
    cleared = true;
    down(theirs([-13], 3));
  });

  // Act
  await page.frames(theirs(['status please'], 2));

  // Assert — empty, and nothing was put back into the draft.
  expect({ cleared, box: page.box(), edits: page.edits() }).toEqual({ cleared: true, box: '', edits: [] });
});

test('one page alone: the answers to the last keys never draw the sent words again', async () => {
  // Arrange — two keys, the second still unsent behind the first, and Enter at once.
  const page = await openPage();
  page.enter('a');
  page.enter('ab');
  page.send('send-1');
  const before = page.drawn.length;

  // Act — both answers, then the clear's own.
  await page.frames(ack('me-1', ['a'], 2));
  await page.frames(ack('me-2', [1, 'b'], 3));
  await page.frames(ack('send-1', [-2], 4));

  // Assert — the box stayed as the tap left it, and the clear is the only edit after the keys.
  expect({ redrawn: page.drawn.slice(before), box: page.box(), edits: page.edits() }).toEqual({
    redrawn: [],
    box: '',
    edits: [
      { id: 'me-1', text: ['a'] },
      { id: 'me-2', text: [1, 'b'] },
      { id: 'send-1', text: [-2] },
    ],
  });
});

test('a key typed as another page’s send empties the draft stays, and the sent words go', async () => {
  let cleared = false;
  const page = await openPage((text, { down }) => {
    if (text !== 'status pleasex' || cleared) return;
    cleared = true;
    down(theirs([-13], 3));
  });
  await page.frames(theirs(['status please'], 2));

  page.enter('status pleasex');
  await settle();

  expect({ cleared, box: page.box(), edits: page.edits() }).toEqual({
    cleared: true,
    box: 'x',
    edits: [{ id: 'me-1', text: [13, 'x'] }],
  });
});

test('switching ferrets in that moment: words of the ferret left never reach the box or the draft of the next', async () => {
  let landed = false;
  const page = await openPage(undefined, ({ down }) => {
    landed = true;
    down(theirs(['for the ferret left'], 2));
  });

  await page.switchTo('sess-two');

  expect({ landed, box: page.box(), edits: page.edits() }).toEqual({ landed: true, box: '', edits: [] });
});

test('switching ferrets as a send’s wait ends or a file lands: each ferret keeps its own words', async () => {
  for (const act of ['endWait', 'attach'] as const) {
    let acted = false;
    const page = await openPage(undefined, gap => {
      acted = true;
      gap[act]();
    });
    page.enter('a');
    page.enter('ab');
    if (act === 'endWait') page.send('send-1');
    // Nothing unanswered: a stray edit would go up at once.
    else await page.frames(ack('me-1', ['a'], 2), ack('me-2', [1, 'b'], 3));

    await page.show('sess-two', 'for two');

    const strayed = page.edits().filter(edit => JSON.stringify(edit.text).includes('two'));
    expect({ act, acted, box: page.box(), strayed }).toEqual({ act, acted: true, box: 'for two', strayed: [] });
  }
});

test('a key, a paste and a dictated sentence each go out as one edit', async () => {
  const page = await openPage();

  page.enter('a');
  await page.frames(ack('me-1', ['a'], 2));
  page.enter('a pasted line');
  await page.frames(ack('me-2', [1, ' pasted line'], 3));
  page.enter('a pasted line and a spoken one');
  await page.frames(ack('me-3', [13, ' and a spoken one'], 4));

  expect(page.edits()).toEqual([
    { id: 'me-1', text: ['a'] },
    { id: 'me-2', text: [1, ' pasted line'] },
    { id: 'me-3', text: [13, ' and a spoken one'] },
  ]);
});

test('words entered here in that same moment are merged with the other page’s, neither lost', async () => {
  let landed = false;
  const page = await openPage((text, { down }) => {
    if (text !== 'mine' || landed) return;
    landed = true;
    down(theirs(['theirs '], 2));
  });

  page.enter('mine');
  await settle();

  expect({ landed, box: page.box(), edits: page.edits() }).toEqual({
    landed: true,
    box: 'theirs mine',
    edits: [{ id: 'me-1', text: ['mine'] }],
  });
});

test('words typed after Enter, before the last key is answered, stay', async () => {
  const page = await openPage();
  page.enter('a');
  page.enter('ab');
  page.send('send-1');

  page.enter('next');
  await page.frames(ack('me-1', ['a'], 2));

  expect(page.box()).toBe('next');
  // Only the sent words leave the draft; the new ones are in it.
  expect(page.edits().at(-1)).toEqual({ id: 'me-2', text: ['next', -1] });
});

test('words another page adds during the wait show here at once, without the sent ones, and a key typed then keeps them', async () => {
  const page = await openPage();
  page.enter('a');
  page.enter('ab');
  page.send('send-1');

  await page.frames(theirs([' more'], 2));
  expect(page.box()).toBe(' more');

  page.enter('x more');
  await page.frames(ack('me-1', ['a', 5], 3), ack('me-2', [1, 'b', 5], 4));
  await page.frames(ack('me-3', ['x', -2, 5], 5));
  expect(page.box()).toBe('x more');
});

test('dictated words drawn just as the wait ends stay', async () => {
  let ended = false;
  const page = await openPage((text, { endWait }) => {
    if (text !== 'spoken' || ended) return;
    ended = true;
    endWait();
  });
  page.enter('a');
  page.enter('ab');
  page.send('send-1');

  page.enter('spoken');
  await settle();

  expect({ ended, box: page.box() }).toEqual({ ended: true, box: 'spoken' });
});

test('dictated words drawn just as a file is attached stay', async () => {
  let attached = false;
  const page = await openPage((text, { attach }) => {
    if (text !== 'spoken' || attached) return;
    attached = true;
    attach();
  });

  page.enter('spoken');
  await settle();

  expect({ attached, box: page.box(), edit: page.edits()[0]?.text }).toEqual({
    attached: true,
    box: 'spoken',
    edit: ['spoken'],
  });
});

test('words typed after Enter that begin like the sent ones, or are the same, stay whole', async () => {
  for (const next of ['a', 'abc', 'ab', 'b']) {
    const page = await openPage();
    page.enter('a');
    page.enter('ab');
    page.send('send-1');

    page.enter(next);
    await page.frames(ack('me-1', ['a'], 2));
    const second = page.edits().at(-1);
    await page.frames(ack('me-2', second?.text ?? [], 3));
    await page.frames(ack('send-1', [], 4));

    expect({ next, box: page.box() }).toEqual({ next, box: next });
  }
});

test('two messages sent while the line is slow: the end of the first wait does not bring the second one back', async () => {
  const page = await openPage();
  page.enter('yes');
  page.enter('yes!');
  page.send('send-1');
  page.enter('go on');
  page.send('send-2');
  const before = page.drawn.length;

  page.endFirstWait();
  await settle();

  expect({ redrawn: page.drawn.slice(before), box: page.box() }).toEqual({ redrawn: [], box: '' });
});

test('Enter, then another ferret before the last key is answered: the sent words leave the draft, and stay out', async () => {
  // Arrange — two keys, the first on its way, then Enter: the clear waits for the answers.
  const page = await openPage();
  page.enter('o');
  page.enter('ok');
  page.send('send-1');
  // Act — the person opens another ferret and types there; then the machine answers the first one.
  await page.show('sess-two', '');
  const before = page.edits().length;
  await page.frames(ack('me-1', ['o'], 2));
  // Assert — the box of the ferret shown is untouched, and the draft left behind ends empty.
  expect(page.box()).toBe('');
  const [, last] = page.edits();
  expect(before).toBe(1);
  expect(applyTextOp('o', last?.text as TextOp)).toBe('');
  expect(page.closed()).toEqual([]);
  await page.frames(ack(last?.id as string, last?.text as TextOp, 3));
  expect(page.closed()).toEqual([0]);
  // Back again: the box is empty, whatever the machine says of the time before.
  await page.show('sess-one', '');
  expect(page.box()).toBe('');
  expect(page.edits()).toHaveLength(2);
});

test('back before the machine has answered: the old stream ends, and the sent words do not come back', async () => {
  const page = await openPage();
  page.enter('o');
  page.enter('ok');
  page.send('send-1');
  await page.show('sess-two', '');
  await page.show('sess-one', '');
  expect(page.closed()).toContain(0);
  // The new stream catches up: the first key had landed, and its answer is followed by the emptying.
  run(() => {
    page.down({ kind: 'ready' }, 2);
    page.down(theirsAs('me-1', ['o'], 2), 2);
  });
  await settle();
  expect(page.box()).toBe('');
  const last = page.edits().at(-1);
  expect(applyTextOp('o', last?.text as TextOp)).toBe('');
});

test('a ferret left with nothing being sent closes its stream at once, with the words kept', async () => {
  const page = await openPage();
  page.enter('later');
  await page.show('sess-two', '');
  expect(page.closed()).toEqual([0]);
  expect(page.edits()).toHaveLength(1);
});

test('words that go on in another box leave this draft on every device, also while the last key is still on its way', async () => {
  const page = await openPage();
  page.enter('h');
  page.enter('half');
  page.leaveEmpty();
  await page.show('sess-two', '');
  await page.frames(ack('me-1', ['h'], 2));
  const last = page.edits().at(-1);
  expect(applyTextOp('h', last?.text as TextOp)).toBe('');
  expect(page.closed(), 'the stream stays until the machine has it').toEqual([]);
  await page.frames(ack(last?.id as string, last?.text as TextOp, 3));
  expect(page.closed()).toEqual([0]);
  await page.show('sess-one', '');
  expect(page.box()).toBe('');
});

test('left while the box still holds the words being sent: they stay in the draft until the send has landed', async () => {
  const page = await openPage();
  page.enter('o');
  page.enter('ok');
  page.sendAndHold();
  await page.show('sess-two', '');
  expect(page.closed()).toEqual([0]);
  expect(page.edits()).toHaveLength(1);
});

test('a letter taken out and typed again after Enter, before the last key is answered, stays', async () => {
  const page = await openPage();
  page.enter('a');
  page.enter('ab');
  page.send('send-1');
  await page.frames(theirs([' more'], 2));
  expect(page.box()).toBe(' more');
  // Act — the last letter goes, and comes back: the box reads as it did, and the draft must too.
  page.enter(' mor');
  page.enter(' more');
  await page.frames(ack('me-1', [5, 'a'], 3));
  const second = page.edits()[1];
  // Assert — what the machine holds after this edit is the box's text, without the sent words.
  expect(applyTextOp(' morea', second?.text as TextOp)).toBe(' more');
  await page.frames(ack(second?.id as string, second?.text as TextOp, 4));
  expect(page.box()).toBe(' more');
});

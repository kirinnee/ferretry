import { afterEach, expect, jest, test } from 'bun:test';
import { ensureDom, interact, mount, must, type Mounted } from '@ferretry/app/testing';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  try {
    await view?.unmount();
  } finally {
    view = undefined;
    jest.useRealTimers();
  }
});
const rows = (): TranscriptEntry[] =>
  Array.from({ length: 640 }, (_, index) => ({
    id: `r${index}`,
    kind: 'user',
    text: `Invented ${index}`,
    records: [`r${index}`],
  }));
const reveal = async (index: number) => {
  const log = must(view?.container.querySelector('.fy-transcript'), 'the scroller');
  await interact(() => {
    log.dispatchEvent(new CustomEvent('conversation-reveal', { detail: { recordId: `r${index}` } }));
  });
};
test('far pieces use placeholders, exact search mounts its piece, and an open card stays mounted', async () => {
  const entries = rows();
  entries[620] = {
    id: 'open-tool',
    kind: 'tool',
    text: 'ran a tool',
    tools: [
      { key: 'call', use: { name: 'Read', input: { path: 'invented.txt' } }, result: { text: 'invented contents' } },
    ],
  };
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={entries} />);
  expect(view.container.querySelectorAll('[data-transcript-kind]').length).toBeLessThan(150);
  const toggle = must(
    view.container.querySelector<HTMLButtonElement>('[data-transcript-kind="tool"] button'),
    'the tool toggle',
  );
  await interact(() => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await reveal(5);
  expect(view.container.textContent).toContain('Invented 5');
  await reveal(300);
  expect(view.container.textContent).toContain('Invented 300');
  expect(toggle.isConnected).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(view.container.querySelectorAll('[data-transcript-kind]').length).toBeLessThan(240);
});

test('a card stays open while new rows come, and still folds and takes a late result', async () => {
  const card = (result?: string): TranscriptEntry => ({
    id: 'card',
    kind: 'tool',
    text: 'ran a tool',
    tools: [
      {
        key: 'call',
        use: { name: 'Read', input: { path: 'invented.txt' } },
        ...(result === undefined ? {} : { result: { text: result } }),
      },
    ],
  });
  const [first, second, ...more] = rows();
  const before = [first!, card(), second!];
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={before} />);
  const toggle = (): HTMLButtonElement =>
    must(view?.container.querySelector<HTMLButtonElement>('[data-transcript-kind="tool"] button'), 'the tool toggle');
  await interact(() => toggle().click());
  await view.render(<Transcript daemonId="d" sessionId="s" entries={[...before, more[0]!]} />);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  await view.render(
    <Transcript daemonId="d" sessionId="s" entries={[first!, card('invented late contents'), second!, more[0]!]} />,
  );
  expect(view.container.textContent).toContain('invented late contents');
  await interact(() => toggle().click());
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
});

test('X12 a completed phone gesture releases its distant piece', async () => {
  // Lifting the finger arms a 220 ms settle: on a slow machine it came due inside this test, as a real wait.
  jest.useFakeTimers();
  view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows()} />);
  await reveal(300);
  const row = must(
    view.container.querySelector('[data-log-offset="300"]') ??
      [...view.container.querySelectorAll('[data-transcript-piece]')].find(e =>
        e.textContent?.includes('Invented 300'),
      ),
    'touched piece',
  );
  await interact(() => row.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  await reveal(5);
  expect(row.isConnected).toBe(true);
  await interact(() => document.dispatchEvent(new Event('pointerup', { bubbles: true })));
  await reveal(600);
  expect(row.isConnected).toBe(false);
  expect(view.container.querySelectorAll('[data-transcript-kind]').length).toBeLessThan(240);
});

test('a worker-rendered row pins before the next frame without waiting for resize delivery', async () => {
  const originalObserver = globalThis.MutationObserver;
  const originalFrame = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  let changed: (() => void) | undefined;
  // The browser has not reached its next frame or ResizeObserver delivery yet.
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.MutationObserver = class {
    constructor(readonly receive: MutationCallback) {}
    observe(target: Node) {
      if (target instanceof Element && target.classList.contains('fy-transcript'))
        changed = () => this.receive([], this as unknown as MutationObserver);
    }
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof MutationObserver;
  try {
    view = await mount(<Transcript daemonId="d" sessionId="s" entries={rows()} />);
    const viewport = must(view.container.querySelector<HTMLElement>('.fy-transcript'), 'the scroller');
    let height = 1000;
    let top = 600;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, get: () => 400 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (next: number) => {
          top = Math.min(next, height - 400);
        },
      },
    });
    const notify = must(changed, 'the window mutation observer');
    height += 4;
    await interact(notify);
    expect(viewport.scrollTop + viewport.clientHeight).toBe(viewport.scrollHeight);

    const selection = must(window.getSelection(), 'the reader selection');
    const range = document.createRange();
    range.selectNodeContents(viewport);
    await interact(() => selection.addRange(range));
    height += 4;
    await interact(notify);
    expect(viewport.scrollTop).toBe(604);
    await interact(() => {
      selection.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(viewport.scrollTop).toBe(608);

    await interact(() => viewport.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    height += 4;
    await interact(notify);
    expect(viewport.scrollTop).toBe(608);
    await interact(() => {
      viewport.dispatchEvent(new Event('wheel', { bubbles: true }));
      viewport.scrollTop = 300;
      viewport.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('pointerup'));
    });
    height += 100;
    await interact(notify);
    expect(viewport.scrollTop).toBe(300);
  } finally {
    window.getSelection()?.removeAllRanges();
    await view?.unmount();
    view = undefined;
    globalThis.MutationObserver = originalObserver;
    globalThis.requestAnimationFrame = originalFrame;
    globalThis.cancelAnimationFrame = originalCancel;
  }
});

test('the message that replaces a live draft keeps its place on screen: the same row, never taken down and made again', async () => {
  const before: TranscriptEntry[] = [{ id: 'u1', kind: 'user', text: 'Look' }];
  const draw = (tail: TranscriptEntry) => <Transcript daemonId="d" sessionId="s" entries={[...before, tail]} />;
  view = await mount(draw({ id: 'draft:t:0', kind: 'assistant', text: 'The folder' }));
  const reply = () =>
    must(view?.container.querySelector('[data-transcript-kind="assistant"]') ?? undefined, 'the reply row');
  const live = reply();
  await view.render(draw({ id: 'a2', kind: 'assistant', text: 'The folder holds nine repos.', speechId: 'draft:t:0' }));
  expect(reply().textContent).toContain('nine repos.');
  expect(reply()).toBe(live);
});

test('a draft that is the first row of its piece keeps the piece when its message lands', async () => {
  const draw = (only: TranscriptEntry) => <Transcript daemonId="d" sessionId="s" entries={[only]} />;
  view = await mount(draw({ id: 'draft:t:0', kind: 'assistant', text: 'The folder' }));
  const piece = must(view.container.querySelector('[data-transcript-piece]') ?? undefined, 'the piece');
  await view.render(draw({ id: 'a2', kind: 'assistant', text: 'The folder holds', speechId: 'draft:t:0' }));
  expect(piece.isConnected).toBe(true);
});

/** Rows that land above a row whose piece they fill: the piece is opened once, so an older page never leaves copies behind. */
for (const { name, waiting, landed } of [
  {
    name: 'a live draft and the message that takes its row',
    waiting: { id: 'draft:t:1', kind: 'assistant', text: 'The folder' },
    landed: { id: 'a200', kind: 'assistant', text: 'The folder holds nine repos.', speechId: 'draft:t:1' },
  },
  {
    name: 'a send that waits while the turn goes on above it',
    waiting: { id: 'send:s1', kind: 'user', text: 'And the logs?' },
    landed: { id: 'send:s1', kind: 'user', text: 'And the logs?' },
  },
] satisfies readonly { name: string; waiting: TranscriptEntry; landed: TranscriptEntry }[])
  test(`rows that land above it, then older pages, are each drawn once: ${name}`, async () => {
    const some = (from: number, count: number): TranscriptEntry[] =>
      Array.from({ length: count }, (_, index) => ({
        id: `r${from + index}`,
        kind: 'user',
        text: `Row ${from + index}`,
      }));
    const drawn = async (entries: readonly TranscriptEntry[]) => {
      const element = <Transcript daemonId="d" sessionId="s" entries={entries} />;
      if (view === undefined) view = await mount(element);
      else await view.render(element);
      expect(view.container.querySelectorAll('[data-transcript-kind]').length).toBe(entries.length);
    };
    await drawn([...some(100, 31), waiting]);
    await drawn([...some(100, 34), waiting]);
    await drawn([...some(100, 34), landed]);
    await drawn([...some(60, 74), landed]);
    await drawn([...some(20, 114), landed]);
  });

test('while the ferret works no text’s time line comes and goes: the last one shows its time once the turn is over', async () => {
  const at = Date.UTC(2026, 11, 23, 9, 0, 0);
  const said = (count: number): TranscriptEntry[] => [
    { id: 'ask', kind: 'user', text: 'Go on', at },
    ...Array.from({ length: count }, (_, index) => ({
      id: `a${index}`,
      kind: 'assistant' as const,
      text: `Step ${index}`,
      at: at + 1_000 * (index + 1),
    })),
  ];
  const timed = (): string[] =>
    [...must(view, 'the chat').container.querySelectorAll('[data-transcript-kind="assistant"]')]
      .filter(row => row.querySelector('.fy-receipt-line') !== null && row.querySelector('.fy-run-time') === null)
      .map(row => row.textContent?.match(/Step \d/u)?.[0] ?? '');
  const chat = (count: number, busy: boolean) => (
    <Transcript busy={busy} daemonId="d" entries={said(count)} sessionId="s" />
  );
  view = await mount(chat(1, true));
  expect(timed()).toEqual([]);
  await view.render(chat(2, true));
  expect(timed()).toEqual([]);
  await view.render(chat(2, false));
  expect(timed()).toEqual(['Step 1']);

  // The next message is sent: the answer before it is over and keeps its time, until and after the new text comes. The rows
  // keep their identity, as the page's do, so whatever the row caches compare is under test too.
  const before = said(2);
  const again: TranscriptEntry[] = [...before, { id: 'more', kind: 'user', text: 'And then?', at: at + 60_000 }];
  const next: TranscriptEntry[] = [...again, { id: 'b', kind: 'assistant', text: 'Step 7', at: at + 63_000 }];
  for (const [entries, busy, times] of [
    [before, false, ['Step 1']],
    [again, false, ['Step 1']],
    [again, true, ['Step 1']],
    [next, true, ['Step 1']],
    [next, false, ['Step 1', 'Step 7']],
  ] as const) {
    await view.render(<Transcript busy={busy} daemonId="d" entries={entries} sessionId="s" />);
    expect(timed()).toEqual([...times]);
  }
});

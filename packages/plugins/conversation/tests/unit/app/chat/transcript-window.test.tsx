import { afterEach, expect, test } from 'bun:test';
import { ensureDom, interact, mount, must, type Mounted } from '@ferretry/app/testing';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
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

test('X12 a completed phone gesture releases its distant piece', async () => {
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
  const draw = (tail: TranscriptEntry) => <Transcript daemonId="d" sessionId="s" entries={[...before, tail]} live />;
  view = await mount(draw({ id: 'draft:t:0', kind: 'assistant', text: 'The folder' }));
  const reply = () =>
    must(view?.container.querySelector('[data-transcript-kind="assistant"]') ?? undefined, 'the reply row');
  const live = reply();
  await view.render(draw({ id: 'a2', kind: 'assistant', text: 'The folder holds nine repos.', speechId: 'draft:t:0' }));
  expect(reply().textContent).toContain('nine repos.');
  expect(reply()).toBe(live);
});

test('a draft that is the first row of its piece keeps the piece when its message lands', async () => {
  const draw = (only: TranscriptEntry) => <Transcript daemonId="d" sessionId="s" entries={[only]} live />;
  view = await mount(draw({ id: 'draft:t:0', kind: 'assistant', text: 'The folder' }));
  const piece = must(view.container.querySelector('[data-transcript-piece]') ?? undefined, 'the piece');
  await view.render(draw({ id: 'a2', kind: 'assistant', text: 'The folder holds', speechId: 'draft:t:0' }));
  expect(piece.isConnected).toBe(true);
});

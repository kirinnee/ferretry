import { expect, test } from 'bun:test';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import { ConversationBodyContext, ConversationGap, RecordRest } from '../../../../app/chat/conversation-rest.tsx';

ensureDom();
test('offscreen bodies wait, visible bodies load, leaving cancels the queued read', async () => {
  const original = globalThis.IntersectionObserver;
  type Notify = (entries: readonly { isIntersecting: boolean }[]) => void;
  const all: Notify[] = [];
  const notify: Notify = entries => {
    for (const each of all) each(entries);
  };
  class Observer {
    constructor(next: Notify) {
      all.push(next);
    }
    observe() {}
    disconnect() {}
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  const loaded: string[] = [],
    cancelled: string[] = [];
  const view = await mount(
    <ConversationBodyContext.Provider
      value={{
        states: new Map(),
        load: async id => {
          loaded.push(id);
        },
        cancel: id => {
          cancelled.push(id);
        },
      }}
    >
      <RecordRest id="invented-row" />
    </ConversationBodyContext.Provider>,
  );
  try {
    expect(loaded).toEqual([]);
    await interact(() => notify([{ isIntersecting: true }]));
    expect(loaded).toEqual(['invented-row']);
    await interact(() => notify([{ isIntersecting: false }]));
    expect(cancelled).toEqual(['invented-row']);
  } finally {
    await view.unmount();
    globalThis.IntersectionObserver = original;
  }
});
test('a cut record and a hole are asked for 320 px ahead, around the chat’s own box; outside a chat around the window', async () => {
  const original = globalThis.IntersectionObserver;
  const around: unknown[] = [];
  class Observer {
    constructor(_: unknown, { root, rootMargin }: IntersectionObserverInit) {
      if (rootMargin !== undefined) around.push([(root as Element | null)?.className ?? 'the window', rootMargin]);
    }
    observe() {}
    disconnect() {}
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  const both = (
    <>
      <RecordRest id="invented-row" />
      <ConversationGap id="gap:a" />
    </>
  );
  const view = await mount(
    <ConversationBodyContext.Provider
      value={{
        states: new Map(),
        load: async () => {},
        holes: new Map([['gap:a', { loading: false }]]),
        fillGap: async () => {},
      }}
    >
      <div className="fy-transcript">{both}</div>
      {both}
    </ConversationBodyContext.Provider>,
  );
  try {
    expect(around).toEqual([
      ['fy-transcript', '320px'],
      ['fy-transcript', '320px'],
      ['the window', '320px'],
      ['the window', '320px'],
    ]);
  } finally {
    await view.unmount();
    globalThis.IntersectionObserver = original;
  }
});
test('a failed hole keeps its words and retries at its own position', async () => {
  const retried: unknown[] = [];
  const view = await mount(
    <ConversationBodyContext.Provider
      value={{
        states: new Map(),
        load: async () => {},
        holes: new Map([['gap:a', { loading: false, error: 'Invented disconnected host' }]]),
        fillGap: async (id, press) => {
          retried.push([id, press]);
        },
      }}
    >
      <p>Invented earlier rows</p>
      <ConversationGap id="gap:a" />
      <p>Invented later rows</p>
    </ConversationBodyContext.Provider>,
  );
  try {
    expect(view.container.textContent).toContain('Invented disconnected host');
    await interact(() => view.container.querySelector('button')!.click());
    // A press says so: it fills a gap that waits for the live rows.
    expect(retried).toEqual([['gap:a', { quiet: false }]]);
    expect(view.container.firstElementChild?.textContent).toBe('Invented earlier rows');
    expect(view.container.lastElementChild?.textContent).toBe('Invented later rows');
  } finally {
    await view.unmount();
  }
});

test('X7 a search hole fills on approach without a button press', async () => {
  const original = globalThis.IntersectionObserver;
  let notify!: (entries: readonly { isIntersecting: boolean }[]) => void;
  class Observer {
    constructor(next: typeof notify) {
      notify = next;
    }
    observe() {}
    disconnect() {}
  }
  globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
  const filled: unknown[] = [];
  const view = await mount(
    <ConversationBodyContext.Provider
      value={{
        states: new Map(),
        load: async () => {},
        holes: new Map([['search-hole', { loading: false }]]),
        fillGap: async (id, press) => {
          filled.push([id, press]);
        },
      }}
    >
      <ConversationGap id="search-hole" />
    </ConversationBodyContext.Provider>,
  );
  try {
    expect(filled).toEqual([]);
    expect(typeof notify).toBe('function');
    await interact(() => notify([{ isIntersecting: true }]));
    expect(filled).toEqual([['search-hole', undefined]]);
  } finally {
    await view.unmount();
    globalThis.IntersectionObserver = original;
  }
});

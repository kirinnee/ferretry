import { afterEach, describe, expect, test } from 'bun:test';
import { useRef } from 'react';
import { ChatSearch, type ChatSearchPort, conversationSearchOf } from '../../../../app/search/chat-search.tsx';
import { pageClock } from '../../../support/app/page-clock.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { CHAT_SEARCH_SETTLE_MS, type ConversationSearch } from '../../../../app/search/chat-search-model.ts';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';

/**
 * The chat's search bar over a stand-in transcript: it asks once typing settles, starts at the newest
 * match, loads the history around its record id, marks its row (found by the record ids the row stands for, never
 * by a file offset), paints every occurrence, steps with ↑ ↓, Enter and Shift+Enter, and asks for the next, older
 * page only when the reader steps past the last loaded hit.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const clock = pageClock();
const settle = async (ms = CHAT_SEARCH_SETTLE_MS + 60): Promise<void> => await clock.wait(ms);

interface Asked {
  readonly query: string;
  readonly who: string;
  readonly tools: boolean;
  readonly before: string | undefined;
}

const port = (
  answer: (query: string, before: string | undefined) => ConversationSearch | Error,
  asked: Asked[] = [],
  reached: string[] = [],
  reach = true,
): ChatSearchPort => ({
  search: async (query, options) => {
    asked.push({ query, who: options.who, tools: options.tools, before: options.before });
    const result = answer(query, options.before);
    if (result instanceof Error) throw result;
    return result;
  },
  reach: async recordId => {
    reached.push(recordId);
    return reach;
  },
});

/** A page of hits, NEWEST first, the way the daemon answers: the number is the row's place in the log. */
const found = (places: readonly number[], more: string | null = null): ConversationSearch => ({
  v: 1,
  ferret: 'f1',
  hits: places.map(place => ({
    recordId: `r${String(place)}`,
    version: { epoch: 1, seq: place },
    kind: 'assistant-text',
    snippet: `parser at ${String(place)}`,
  })),
  more,
  scanned: places.length,
});

function Scene({
  search,
  onClose = () => undefined,
  otherRow = false,
  bubbles = false,
  folded = false,
}: {
  readonly search: ChatSearchPort;
  readonly onClose?: () => void;
  readonly otherRow?: boolean;
  readonly bubbles?: boolean;
  readonly folded?: boolean;
}) {
  const transcript = useRef<HTMLDivElement | null>(null);
  return (
    <>
      <ChatSearch agentName="Lizzette" focusSignal={1} onClose={onClose} port={search} transcript={transcript} />
      <div ref={transcript}>
        <div className="fy-transcript">
          <div className="fy-transcript-content">
            <p data-transcript-records="r100">The parser at 100</p>
            <p data-transcript-records="r200">nothing here</p>
            {/* A tool run stands for several records: a hit on any of them is this row. No file place is named. */}
            <p data-transcript-records="r290 r300 r310">a PARSER at 300</p>
            {otherRow ? <p data-transcript-records="r3000">parser from another row</p> : null}
            {/* Combined peer deliveries: several bubbles drawn for ONE record id. */}
            {bubbles ? (
              <>
                <p data-transcript-records="r400">first peer says hello</p>
                <p data-transcript-records="r400">second peer says needle here</p>
              </>
            ) : null}
            {/* The daemon matches /οσ/i (no u flag): Σ folds to σ, so the SECOND bubble holds the words, not the first. */}
            {folded ? (
              <>
                <p data-transcript-records="r500">first peer says hello</p>
                <p data-transcript-records="r500">second peer says ΟΣ</p>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

const box = (view: Mounted): HTMLInputElement => must(view.container.querySelector('input[type="search"]'), 'the box');
const count = (view: Mounted): string => view.container.querySelector('.fy-chat-search__count')?.textContent ?? '';
const currentRow = (view: Mounted): string | null =>
  view.container.querySelector('[data-search-current]')?.getAttribute('data-transcript-records') ?? null;

const type = async (input: HTMLInputElement, value: string): Promise<void> =>
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

const press = async (target: HTMLElement, key: string, shiftKey = false): Promise<void> =>
  await interact(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true })));

describe('the chat search bar', () => {
  test('a hit finds its row by record id: a row standing for several records, a row with no file place, never a look-alike', async () => {
    mounted = await mount(<Scene otherRow search={port(() => found([300]))} />);
    await type(box(mounted), 'parser');
    await settle();
    await settle(40);
    expect(mounted.container.querySelector('[data-search-current]')?.textContent).toBe('a PARSER at 300');
  });
  test('a record drawn as several bubbles marks the bubble that holds the words, not the first', async () => {
    mounted = await mount(<Scene bubbles search={port(() => found([400]))} />);
    await type(box(mounted), 'needle');
    await settle();
    await settle(40);
    expect(mounted.container.querySelector('[data-search-current]')?.textContent).toBe('second peer says needle here');
  });
  test('the bubble marked is the one the matcher of the daemon accepts: ΟΣ for οσ, the second bubble', async () => {
    mounted = await mount(<Scene folded search={port(() => found([500]))} />);
    await type(box(mounted), 'οσ');
    await settle();
    await settle(40);
    expect(mounted.container.querySelector('[data-search-current]')?.textContent).toBe('second peer says ΟΣ');
  });
  test('asks once typing settles, starts at the newest match, reaches it and marks its row', async () => {
    const asked: Asked[] = [];
    const reached: string[] = [];
    mounted = await mount(<Scene search={port(() => found([300, 100]), asked, reached)} />);
    expect(document.activeElement).toBe(box(mounted));

    await type(box(mounted), 'par');
    await type(box(mounted), 'parser');
    expect(count(mounted)).toBe('Searching…');
    await settle();
    await settle(40);

    expect(asked).toEqual([{ query: 'parser', who: 'all', tools: false, before: undefined }]);
    expect(count(mounted)).toBe('1 of 2');
    expect(reached).toEqual(['r300']);
    expect(currentRow(mounted)).toBe('r290 r300 r310');
  });

  test('steps back in time with ↑ and Enter, forward with ↓ and Shift+Enter, wrapping', async () => {
    mounted = await mount(<Scene search={port(() => found([300, 100]))} />);
    await type(box(mounted), 'parser');
    await settle();

    await interact(() =>
      must(mounted?.container.querySelector<HTMLButtonElement>('[aria-label^="Previous"]'), 'up').click(),
    );
    expect(count(mounted)).toBe('2 of 2');
    await settle(40);
    expect(currentRow(mounted)).toBe('r100');
    await press(box(mounted), 'Enter');
    expect(count(mounted)).toBe('1 of 2');
    await press(box(mounted), 'Enter', true);
    expect(count(mounted)).toBe('2 of 2');
    await interact(() =>
      must(mounted?.container.querySelector<HTMLButtonElement>('[aria-label^="Next"]'), 'down').click(),
    );
    expect(count(mounted)).toBe('1 of 2');
  });

  test('a record no drawn row stands for never highlights a neighbouring message', async () => {
    mounted = await mount(<Scene search={port(() => found([250]))} />);
    await type(box(mounted), 'parser');
    await settle();
    await settle(40);
    expect(currentRow(mounted)).toBeNull();
  });

  test('searches again for whose words and for tools', async () => {
    const asked: Asked[] = [];
    mounted = await mount(<Scene search={port(() => found([100]), asked)} />);
    await type(box(mounted), 'parser');
    await settle();

    const chip = (name: string) =>
      must(
        [...(mounted?.container.querySelectorAll<HTMLButtonElement>('.fy-chat-search__chip') ?? [])].find(
          button => button.textContent === name,
        ),
        name,
      );
    await interact(() => chip('Only mine').click());
    await settle();
    await interact(() => chip('Only Lizzette').click());
    await settle();
    await interact(() =>
      must(mounted?.container.querySelector<HTMLButtonElement>('[data-search-tools]'), 'tools').click(),
    );
    await settle();

    expect(asked.map(ask => `${ask.who}/${String(ask.tools)}`)).toEqual([
      'all/false',
      'me/false',
      'agent/false',
      'agent/true',
    ]);
    expect(chip('Only Lizzette').getAttribute('aria-pressed')).toBe('true');
  });

  test('says there is nothing, and clears when the box is emptied', async () => {
    mounted = await mount(<Scene search={port(() => found([]))} />);
    await type(box(mounted), 'quokka');
    await settle();
    expect(count(mounted)).toBe('No matches');
    expect(must(mounted.container.querySelector<HTMLButtonElement>('[aria-label^="Previous"]'), 'up').disabled).toBe(
      true,
    );

    await type(box(mounted), '');
    await settle(20);
    expect(count(mounted)).toBe('');
  });

  test('waits for the rows a jump loaded to be drawn before it looks for the match', async () => {
    // happy-dom draws a "frame" on the next tick, so a frame's wait would run out at once: this case paces frames as a
    // browser does (about 16ms), and puts the DOM's own back after.
    mounted = await mount(<></>);
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16), // not-a-budget: a stub of requestAnimationFrame handing the callback a timestamp
    });
    try {
      await mounted.render(<Scene search={port(() => found([40]))} />);
      await type(box(mounted), 'parser');
      await settle();
      // The page holding the match is drawn a few frames after the history reached it.
      await settle(50);
      const content = must(mounted.container.querySelector('.fy-transcript-content'), 'content');
      await interact(() => {
        const row = document.createElement('p');
        row.dataset.transcriptRecords = 'r40';
        row.textContent = 'parser at 40';
        content.prepend(row);
      });
      await settle(120);
      expect(currentRow(mounted)).toBe('r40');
    } finally {
      if (saved === undefined) Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
      else Object.defineProperty(globalThis, 'requestAnimationFrame', saved);
    }
  });

  test('takes the mark off the match’s row when the box is emptied', async () => {
    mounted = await mount(<Scene search={port(() => found([300]))} />);
    await type(box(mounted), 'parser');
    await settle();
    await settle(40);
    expect(currentRow(mounted)).toBe('r290 r300 r310');

    await type(box(mounted), '');
    await settle(40);
    expect(currentRow(mounted)).toBeNull();
  });

  test('says a failed search in its own words', async () => {
    mounted = await mount(<Scene search={port(() => new Error('the daemon is away'))} />);
    await type(box(mounted), 'parser');
    await settle();
    expect(count(mounted)).toBe('Search failed');
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toBe('the daemon is away');
  });

  test('says when a match is further back than the chat can load, with its words', async () => {
    mounted = await mount(<Scene search={port(() => found([100]), [], [], false)} />);
    await type(box(mounted), 'parser');
    await settle();
    await settle(40);
    expect(mounted.container.querySelector('.fy-chat-search__note')?.textContent).toContain('parser at 100');
  });

  test('closes on Escape and on its button', async () => {
    const closed: string[] = [];
    mounted = await mount(<Scene onClose={() => closed.push('closed')} search={port(() => found([]))} />);
    await press(box(mounted), 'Escape');
    await interact(() =>
      must(mounted?.container.querySelector<HTMLButtonElement>('[aria-label="Close search"]'), 'x').click(),
    );
    expect(closed).toEqual(['closed', 'closed']);
  });

  test('paints every occurrence as highlights where the browser can, and wipes them when it closes', async () => {
    const painted = new Map<string, number>();
    const deleted: string[] = [];
    // happy-dom has neither, and its `CSS` is read-only: both are defined for this case and put back after.
    const saved = {
      Highlight: Object.getOwnPropertyDescriptor(globalThis, 'Highlight'),
      CSS: Object.getOwnPropertyDescriptor(globalThis, 'CSS'),
    };
    Object.defineProperty(globalThis, 'Highlight', {
      configurable: true,
      writable: true,
      value: class {
        readonly ranges: unknown[];
        constructor(...ranges: unknown[]) {
          this.ranges = ranges;
        }
      },
    });
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      writable: true,
      value: {
        highlights: {
          set: (name: string, value: { ranges: unknown[] }) => painted.set(name, value.ranges.length),
          delete: (name: string) => deleted.push(name),
        },
      },
    });
    try {
      mounted = await mount(<Scene search={port(() => found([300, 100]))} />);
      await type(box(mounted), 'parser');
      await settle();
      await settle(40);
      expect(painted.get('fy-search')).toBe(1);
      expect(painted.get('fy-search-current')).toBe(1);

      // A row arriving is painted too.
      const content = must(mounted.container.querySelector('.fy-transcript-content'), 'content');
      await interact(() => {
        const row = document.createElement('p');
        row.textContent = 'another parser, and a parser';
        content.append(row);
      });
      await settle(40);
      expect(painted.get('fy-search')).toBe(3);

      await mounted.unmount();
      mounted = null;
      expect(deleted).toContain('fy-search');
      expect(deleted).toContain('fy-search-current');
    } finally {
      for (const [name, descriptor] of Object.entries(saved))
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, descriptor);
    }
  });
});

describe('the chat search pages', () => {
  test('stepping older past the last loaded hit asks for the next page once, appends it and lands on its first hit', async () => {
    const asked: Asked[] = [];
    const reached: string[] = [];
    const answer = (_query: string, before: string | undefined) =>
      before === undefined ? found([300], '1.299') : found([100], null);
    mounted = await mount(<Scene search={port(answer, asked, reached)} />);
    await type(box(mounted), 'parser');
    await settle();
    await settle(40);
    expect(count(mounted)).toBe('1 of 1+');
    expect(asked.map(ask => ask.before)).toEqual([undefined]);
    // Nothing is asked for until the reader steps past the last hit.
    await settle(100);
    expect(asked).toHaveLength(1);
    await press(box(mounted), 'Enter');
    await settle(40);
    expect(asked.map(ask => ask.before)).toEqual([undefined, '1.299']);
    expect(count(mounted)).toBe('2 of 2');
    expect(reached).toEqual(['r300', 'r100']);
    await settle(40);
    expect(currentRow(mounted)).toBe('r100');
    // The log is done: stepping older now wraps, and asks for nothing more.
    await press(box(mounted), 'Enter');
    expect(count(mounted)).toBe('1 of 2');
    expect(asked).toHaveLength(2);
  });

  test('a page with no hit but older rows left says so, and the next step looks further back; a failed page says why', async () => {
    const asked: Asked[] = [];
    const answer = (_query: string, before: string | undefined): ConversationSearch | Error =>
      before === undefined ? found([], '1.500') : before === '1.500' ? new Error('the log is away') : found([300]);
    mounted = await mount(<Scene search={port(answer, asked)} />);
    await type(box(mounted), 'parser');
    await settle();
    expect(count(mounted)).toBe('No matches yet');
    expect(must(mounted.container.querySelector<HTMLButtonElement>('[aria-label^="Previous"]'), 'up').disabled).toBe(
      false,
    );
    await press(box(mounted), 'Enter');
    await settle(40);
    expect(asked.map(ask => ask.before)).toEqual([undefined, '1.500']);
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toBe('the log is away');
  });

  test('a changed query abandons the pages of the old one', async () => {
    const asked: Asked[] = [];
    mounted = await mount(<Scene search={port(() => found([300], '1.299'), asked)} />);
    await type(box(mounted), 'parser');
    await settle();
    await type(box(mounted), 'parser x');
    await settle();
    expect(asked.map(ask => [ask.query, ask.before])).toEqual([
      ['parser', undefined],
      ['parser x', undefined],
    ]);
  });
});

describe("the chat search's daemon half", () => {
  test('asks the conversation search with only the filters set, and parses the answer', async () => {
    const client = fakeClient({ 'GET /v1/ferrets/:ferretId/conversation-search': () => found([100], '1.99') });
    const search = conversationSearchOf(client, 'f1');
    const signal = new AbortController().signal;
    const first = await search('parser', { who: 'all', tools: false, before: undefined, signal });
    expect(first.hits.map(hit => hit.recordId)).toEqual(['r100']);
    expect(first.more).toBe('1.99');
    await search('parser', { who: 'me', tools: true, before: '1.99', signal });
    expect(client.calls.map(call => [call.params, call.query])).toEqual([
      [{ ferretId: 'f1' }, { q: 'parser' }],
      [{ ferretId: 'f1' }, { q: 'parser', who: 'me', tools: 'true', before: '1.99' }],
    ]);
  });

  test('abandons an answer that lands after its search was aborted, and rejects one that breaks the contract', async () => {
    const abort = new AbortController();
    const client = fakeClient({
      'GET /v1/ferrets/:ferretId/conversation-search': () => {
        abort.abort();
        return found([100]);
      },
    });
    expect(
      conversationSearchOf(client, 'f1')('parser', {
        who: 'all',
        tools: false,
        before: undefined,
        signal: abort.signal,
      }),
    ).rejects.toThrow('abandoned');
    client.on('GET /v1/ferrets/:ferretId/conversation-search', () => ({ hits: 'many' }));
    expect(
      conversationSearchOf(client, 'f1')('parser', {
        who: 'all',
        tools: false,
        before: undefined,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow();
  });
});

import { afterEach, describe, expect, it } from 'bun:test';
import type { PluginCommandContext } from '@ferretry/app';
import { CommandBar } from '@ferretry/app/ui';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { WorkHit, WorkSearchResponse } from '../../../../contract/index.ts';
import {
  WORK_INCOMPLETE_LINE,
  WORK_INDEXING_LINE,
  WORK_SEARCH_RETRIES,
  workSearchCommandSource,
} from '../../../../app/search/work-search-commands.ts';
import type { WorkSearchPort } from '../../../../app/search/work-search.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { testHref } from '../../../support/app/client.tsx';

/**
 * The work search as the owner SEES it, on the real command bar: an answer that is not whole says so beside its rows, an empty one is
 * never "Nothing matches", and the line tells a search that is being asked again (indexing) from one nobody is asking any more
 * (incomplete). The three states are driven through the real source, so the bar and the source cannot disagree about them.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = '2026-10-30T10:00:00.000Z' as WorkHit['updatedAt'];
const card: WorkHit = {
  kind: 'card',
  id: 'F10',
  project: '6f1c2f0e-3a4b-4c55-9d1e-0a7b8c9d1e2f',
  ferret: 'f1',
  title: 'Card F10',
  state: 'open',
  standing: 'Doing',
  updatedAt: AT,
  match: { field: 'brief', line: 'the relay handshake drops' },
  score: 3,
};
const response = (extra: Partial<WorkSearchResponse> = {}, hits: readonly WorkHit[] = []): WorkSearchResponse => ({
  hits: [...hits],
  total: hits.length,
  indexed: { cards: hits.length, asks: 0 },
  ...extra,
});

/** The bar over the real source, its port answered by hand and its pauses (typing, then the retry) turned by hand. */
const harness = () => {
  const pending: { resolve: (r: WorkSearchResponse) => void; reject: (e: Error) => void }[] = [];
  const port: WorkSearchPort = {
    search: () =>
      new Promise<WorkSearchResponse>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  };
  const timers: { run: () => void; cancelled: boolean }[] = [];
  let tick = 0;
  let render: () => Promise<void> = async () => undefined;
  const context: PluginCommandContext = {
    client: fakeClient(),
    daemon: 'alpha',
    navigate: () => undefined,
    screenHref: testHref,
    // The bar is asked to list again whenever the source says its answer changed.
    changed: () => {
      void render();
    },
  };
  const built = workSearchCommandSource(context, {
    port,
    debounceMs: 1,
    schedule: run => {
      const timer = { run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const pause = (): void => {
    for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run();
  };
  const land = async (): Promise<void> => {
    await interact(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const open = async (): Promise<void> => {
    const bar = () => <CommandBar open focusSignal={tick} onClose={() => {}} sources={[built]} />;
    mounted = await mount(bar());
    render = async () => {
      tick += 1;
      await mounted?.render(bar());
    };
    const input = must(document.body.querySelector<HTMLInputElement>('input[role="combobox"]'), 'query box');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'relay');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  /** The bar's own text: the notice line, the pending line, the empty line, the rows. */
  const seen = () => ({
    notice: document.body.querySelector('[data-command-bar-notice]')?.textContent ?? null,
    pending: document.body.querySelector('[data-command-bar-pending]')?.textContent ?? null,
    nothing: document.body.textContent?.includes('Nothing matches') === true,
    rows: document.body.querySelectorAll('[role="option"]').length,
  });
  return { pending, pause, land, open, seen };
};

describe('the work search on the mounted command bar', () => {
  it('says it is still indexing while it asks again, beside the rows that are ready, never "Nothing matches"', async () => {
    const { pending, pause, land, open, seen } = harness();
    await open();
    pause();
    pending[0]?.resolve(response({ partial: true, building: true }));
    await land();
    // Nothing ready yet: the line stands in place of a finished empty search.
    expect(seen()).toEqual({ notice: WORK_INDEXING_LINE, pending: null, nothing: false, rows: 0 });
    pause();
    pending[1]?.resolve(response({ partial: true }, [card]));
    await land();
    // Something ready: the line stays BESIDE the row, not instead of it.
    expect(seen()).toEqual({ notice: WORK_INDEXING_LINE, pending: null, nothing: false, rows: 1 });
    pause();
    pending[2]?.resolve(response({}, [card]));
    await land();
    expect(seen()).toEqual({ notice: null, pending: null, nothing: false, rows: 1 });
  });

  it('says the search is incomplete once it asks no more, empty or not, and still never "Nothing matches"', async () => {
    const { pending, pause, land, open, seen } = harness();
    await open();
    for (let attempt = 0; attempt <= WORK_SEARCH_RETRIES; attempt += 1) {
      pause();
      pending[attempt]?.resolve(response({ partial: true, building: true }));
      await land();
    }
    expect(seen()).toEqual({ notice: WORK_INCOMPLETE_LINE, pending: null, nothing: false, rows: 0 });
    // Nothing is asked any more: the line does not change back.
    pause();
    expect(pending).toHaveLength(WORK_SEARCH_RETRIES + 1);
    expect(seen().notice).toBe(WORK_INCOMPLETE_LINE);
  });

  it('says the search is incomplete, not indexing, when the new ask of an incomplete answer is refused', async () => {
    const { pending, pause, land, open, seen } = harness();
    await open();
    pause();
    pending[0]?.resolve(response({ partial: true, building: true }, [card]));
    await land();
    expect(seen()).toEqual({ notice: WORK_INDEXING_LINE, pending: null, nothing: false, rows: 1 });
    pause();
    pending[1]?.reject(new Error('offline'));
    await land();
    // The retry was refused: no line says "indexing" for a search nobody is asking any more, and the ready row stays.
    expect(seen()).toEqual({ notice: WORK_INCOMPLETE_LINE, pending: null, nothing: false, rows: 1 });
  });

  it('says "Nothing matches" only for a whole answer with nothing in it', async () => {
    const { pending, pause, land, open, seen } = harness();
    await open();
    expect(seen().pending).not.toBeNull();
    pause();
    pending[0]?.resolve(response());
    await land();
    expect(seen()).toEqual({ notice: null, pending: null, nothing: true, rows: 0 });
  });
});

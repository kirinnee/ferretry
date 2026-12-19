/** THE PLACES' SEARCH: one request per pause, a new keystroke abandons the one in flight, `more` is pressed and never fetched alone. */

import { describe, expect, it } from 'bun:test';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { PlacesSearch, type SearchTimers, type SearchView } from '../../../app/lib/places-search.ts';

/** A clock the test turns by hand. */
const manualTimers = () => {
  const pending = new Map<number, () => void>();
  let next = 0;
  const timers: SearchTimers = {
    set: run => {
      pending.set(++next, run);
      return next;
    },
    clear: handle => void pending.delete(handle as number),
  };
  return {
    timers,
    pending: () => pending.size,
    fire: () => {
      const runs = [...pending.values()];
      pending.clear();
      for (const run of runs) run();
    },
  };
};

interface Call {
  readonly query: Record<string, string>;
  readonly signal: AbortSignal | undefined;
  resolve: (answer: unknown) => void;
  reject: (failure: unknown) => void;
}

const fakeClient = () => {
  const calls: Call[] = [];
  const client = {
    call: (route: string, init?: { query?: Record<string, string>; signal?: AbortSignal }) => {
      expect(route).toBe('GET /v1/search');
      return new Promise((resolve, reject) =>
        calls.push({ query: init?.query ?? {}, signal: init?.signal, resolve, reject }),
      );
    },
  } as unknown as AgendaCall;
  return { client, calls };
};

const hit = (id: string, over: Record<string, unknown> = {}) => ({
  kind: 'ask',
  id,
  ferret: 'ferret-1',
  title: `Agenda ${id}`,
  state: 'open',
  standing: 'open',
  match: { line: 'a line' },
  ...over,
});

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

const phase = (search: PlacesSearch): SearchView['phase'] => search.getSnapshot().phase;

describe('the places’ search', () => {
  it('asks once per pause in typing, with the filters named, and shows the hits', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers, 200);
    search.set('sp', { kind: 'ask', state: 'open', topic: 'A12' });
    search.set('spec', { kind: 'ask', state: 'open', topic: 'A12' });
    expect(phase(search)).toBe('searching');
    expect(calls).toHaveLength(0);
    expect(clock.pending()).toBe(1);
    clock.fire();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toEqual({ q: 'spec', v: '2', limit: '20', kind: 'ask', state: 'open', topic: 'A12' });
    calls[0]?.resolve({ hits: [hit('A1')], total: 1, indexed: { cards: 0, asks: 1 } });
    await settle();
    expect(search.getSnapshot()).toEqual({
      phase: 'done',
      hits: [hit('A1')],
      more: false,
      loadingMore: false,
      incomplete: false,
    } as never);
  });

  it('leaves every filter out of the request that is at its resting value', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    search.set('spec', { kind: 'any', state: 'all' });
    clock.fire();
    expect(calls[0]?.query).toEqual({ q: 'spec', v: '2', limit: '20' });
  });

  it('abandons the request in flight on a new keystroke, and never shows its answer', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    search.set('spec', { kind: 'any', state: 'all' });
    clock.fire();
    search.set('specs', { kind: 'any', state: 'all' });
    expect(calls[0]?.signal?.aborted).toBe(true);
    // The abandoned answer arrives late: it changes nothing.
    calls[0]?.resolve({ hits: [hit('A1')], total: 1, indexed: { cards: 0, asks: 1 } });
    await settle();
    expect(phase(search)).toBe('searching');
    clock.fire();
    calls[1]?.resolve({ hits: [hit('A2')], total: 1, indexed: { cards: 0, asks: 1 } });
    await settle();
    expect((search.getSnapshot() as unknown as { hits: unknown[] }).hits).toEqual([hit('A2')]);
  });

  it('also drops an abandoned request’s failure', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    search.set('spec', { kind: 'any', state: 'all' });
    clock.fire();
    search.set('', { kind: 'any', state: 'all' });
    calls[0]?.reject(Object.assign(new Error('x'), { status: 500 }));
    await settle();
    expect(phase(search)).toBe('idle');
    expect(clock.pending()).toBe(0);
  });

  it('is idle for words too short to search, and asks nothing', () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    expect(search.active).toBe(false);
    search.set('s', { kind: 'any', state: 'all' });
    search.set(' ', { kind: 'any', state: 'all' });
    expect(phase(search)).toBe('idle');
    expect(clock.pending()).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('shows the daemon’s `more` as a button, and a press reads exactly one more page and appends it', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    search.set('spec', { kind: 'any', state: 'all' });
    clock.fire();
    calls[0]?.resolve({ hits: [hit('A1')], total: 2, indexed: { cards: 0, asks: 2 }, more: true, next: '1.2.abc' });
    await settle();
    expect((search.getSnapshot() as { more: boolean }).more).toBe(true);
    // Nothing fetched the next page by itself.
    expect(calls).toHaveLength(1);
    search.more();
    search.more();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.query.cursor).toBe('1.2.abc');
    expect((search.getSnapshot() as { loadingMore: boolean }).loadingMore).toBe(true);
    calls[1]?.resolve({ hits: [hit('A2')], total: 2, indexed: { cards: 0, asks: 2 }, partial: true });
    await settle();
    const done = search.getSnapshot() as unknown as { hits: unknown[]; more: boolean; incomplete: boolean };
    expect(done.hits).toEqual([hit('A1'), hit('A2')]);
    expect(done.more).toBe(false);
    expect(done.incomplete).toBe(true);
    // There is no more to press.
    search.more();
    expect(calls).toHaveLength(2);
  });

  it('says a machine that cannot search cannot, and any other failure is a failure that keeps what was shown', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    search.set('spec', { kind: 'any', state: 'all' });
    clock.fire();
    calls[0]?.reject(Object.assign(new Error('the search is not usable: v is not a known field'), { status: 404 }));
    await settle();
    expect(phase(search)).toBe('unavailable');
    search.set('specs', { kind: 'any', state: 'all' });
    clock.fire();
    calls[1]?.reject(Object.assign(new Error('boom'), { status: 500 }));
    await settle();
    expect(search.getSnapshot()).toEqual({ phase: 'failed', hits: [] });
    search.set('specss', { kind: 'any', state: 'all' });
    clock.fire();
    calls[2]?.resolve({ hits: [{ nonsense: true }] });
    await settle();
    expect(phase(search)).toBe('failed');
  });

  it('shows a 400 about the words as the daemon said it, and says the machine cannot search only for a missing route or a refused `v`', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    const refuse = async (index: number, failure: unknown) => {
      search.set(`spec${'s'.repeat(index)}`, { kind: 'any', state: 'all' });
      clock.fire();
      calls[index]?.reject(failure);
      await settle();
    };
    await refuse(
      0,
      Object.assign(new Error('the search is not usable: q must be 1 to 200 characters'), { status: 400 }),
    );
    expect(search.getSnapshot()).toEqual({
      phase: 'failed',
      hits: [],
      says: 'the search is not usable: q must be 1 to 200 characters',
    });
    await refuse(1, Object.assign(new Error('the search is not usable: v is not a known field'), { status: 400 }));
    expect(phase(search)).toBe('unavailable');
    await refuse(2, Object.assign(new Error('   '), { status: 400 }));
    expect(search.getSnapshot()).toEqual({ phase: 'failed', hits: [] });
    await refuse(3, 'not an error at all');
    expect(search.getSnapshot()).toEqual({ phase: 'failed', hits: [] });
    await refuse(4, null);
    expect(phase(search)).toBe('failed');
  });

  it('tells its listeners, and stops everything when the box is gone', async () => {
    const clock = manualTimers();
    const { client, calls } = fakeClient();
    const search = new PlacesSearch(client, clock.timers);
    let heard = 0;
    search.subscribe(() => (heard += 1));
    search.set('spec', { kind: 'any', state: 'all' });
    clock.fire();
    expect(heard).toBe(1);
    search.stop();
    expect(calls[0]?.signal?.aborted).toBe(true);
    search.set('specs', { kind: 'any', state: 'all' });
    expect(heard).toBe(1);
  });
});

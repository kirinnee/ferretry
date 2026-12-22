import { describe, expect, test } from 'bun:test';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { buildLiveCost, liveCostScope, SessionSpendReader, SPEND_LIMITS } from '../../../daemon/lib/context/cost.ts';
import { emptyFold, foldEvents, KEPT } from '../../../daemon/lib/context/fold.ts';
import { callPricer } from '../../../daemon/lib/context/price.ts';
import { FoldReads, MemoryFoldCache } from '../../../daemon/lib/context/reads.ts';
import { at, CATALOG, T0, usage } from '../../support/context-fixtures.ts';
import type { SessionSpend } from '../../../contract/index.ts';

const NOW = T0 + 30 * 60_000;
const ferret = (id: string, extra: object = {}) =>
  ({ id, name: id, state: 'working', login: 'work', ...extra }) as unknown as FerretSummary;
const foldOf = (events: Parameters<typeof foldEvents>[1], timeline?: Parameters<typeof foldEvents>[3]) => {
  const fold = emptyFold();
  foldEvents(fold, events, callPricer(CATALOG), timeline);
  return fold;
};
const read: SessionSpend = {
  status: 'read',
  turns: 1,
  calls: 1,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  cost: { usdMicros: 6_000, unpricedCalls: 0 },
};
const live = (
  ferrets: FerretSummary[],
  folds: Record<string, ReturnType<typeof foldOf>>,
  spend: Record<string, SessionSpend> = {},
  over: object = {},
) =>
  buildLiveCost({
    ferrets,
    spend: new Map(ferrets.map(row => [row.id as string, spend[row.id as string] ?? read])),
    windowsOf: session =>
      folds[session] === undefined
        ? undefined
        : { windows: folds[session].windows, evictedThrough: folds[session].windowsEvictedThrough },
    nowMs: NOW,
    mayRead: () => true,
    ...over,
  });

describe('the rolling cost of live sessions', () => {
  test('puts each call in the last hour, day and week by when it ran, by model, lead and the login it RAN on', () => {
    const fold = foldOf(
      [
        usage(1, { messageId: 'a' }),
        usage(2, { messageId: 'b', model: 'opus-x' }),
        usage(5, { messageId: 'old', at: at(-3 * 3600) }),
      ],
      { first: 'a', moves: [{ at: T0 + 1_500, to: 'b' }] },
    );
    const cost = live([ferret('lead'), ferret('helper', { parent: 'lead' })], { lead: fold, helper: fold });
    expect(cost.windows['1h']).toMatchObject({ calls: 4, unpricedCalls: 0 });
    expect(cost.windows['24h'].calls).toBe(6);
    expect(cost.leads).toMatchObject([{ id: 'lead', sessions: 2 }]);
    expect(cost.models.map(row => row.id).sort()).toEqual(['opus-x', 'sonnet-x']);
    expect(Object.fromEntries(cost.logins.map(row => [row.id, row.windows['24h'].calls]))).toEqual({ a: 4, b: 2 });
  });

  test('names the calls whose login is unknown in words, and never moves them to the login the session is on now', () => {
    const cost = live([ferret('lead')], { lead: foldOf([usage(1)]) });
    expect(cost.logins).toMatchObject([{ id: '(none)', label: 'no sign-in recorded for these calls' }]);
  });

  test('a session that lost calls to the cell cap makes its week a floor on the session, lead, model, login and whole', () => {
    const lots = foldOf(
      Array.from({ length: KEPT.windowKeys + 3 }, (_, n) =>
        usage(n, { messageId: `m${String(n)}`, model: `model-${String(n)}` }),
      ),
      { first: 'a', moves: [] },
    );
    const cost = live([ferret('lead')], { lead: lots });
    expect(cost.floor?.length).toBeGreaterThan(0);
    expect(cost.sessions[0]?.floor).toEqual(cost.floor);
    expect(cost.leads[0]?.floor).toEqual(cost.floor);
    expect(cost.logins[0]?.floor).toEqual(cost.floor);
    expect(cost.coverage.why).toContain('is a floor, marked *');
  });

  test('says a session not read yet is not in the totals, instead of a zero, and counts what was not asked for', () => {
    const pending: SessionSpend = { status: 'pending', note: 'queued' };
    const cost = live(
      [ferret('a'), ferret('b'), ferret('c')],
      { a: foldOf([usage(1)]) },
      { b: pending, c: { status: 'unreadable', note: 'gone' } },
      { askLimit: 2 },
    );
    expect(cost.coverage).toMatchObject({ sessions: 2, read: 1, pending: 1, notAsked: 1 });
    expect(cost.coverage.why).toContain('not in these totals');
    const none = live([ferret('a')], {}, { a: pending });
    expect(none.coverage.why).toContain('Nothing could be stated yet');
    expect(none.sessions[0]?.total).toBeNull();
  });

  test('asks for the requested root first, then the running, then the newest; a caller sees only what it may read', () => {
    const rows = [
      ferret('old', { state: 'stopped', stateAt: '2026-12-19' }),
      ferret('new', { state: 'stopped', stateAt: '2026-12-20' }),
      ferret('run'),
      ferret('root', { state: 'stopped' }),
      ferret('child', { parent: 'root' }),
      ferret('hidden'),
    ];
    const order = (over: object) =>
      liveCostScope({ ferrets: rows, mayRead: id => id !== 'hidden', ...over }).map(row => String(row.id));
    expect(order({})).toEqual(['child', 'run', 'new', 'old', 'root']);
    expect(order({ under: 'root' })).toEqual(['root', 'child']);
  });
});

describe('the background reader of session spend', () => {
  const clock = { now: T0 };
  const source = (answer: () => Promise<unknown>) => {
    const reads = new FoldReads({
      events: (async () => await answer()) as never,
      store: new MemoryFoldCache(),
      nowMs: () => clock.now,
      yieldToLoop: async () => undefined,
      pageBytes: 1 << 20,
    });
    return new SessionSpendReader({
      reads,
      list: async () => [ferret('a')],
      rates: async () => CATALOG,
      nowMs: () => clock.now,
      yieldToLoop: async () => undefined,
    });
  };
  const page = async () => ({
    ok: true,
    value: { v: 1, spendFromOffset: 0, file: 'f', from: 0, end: 1, size: 1, events: [usage(1, { messageId: 'm' })] },
  });
  const settle = async (spender: SessionSpendReader, generations?: Map<string, string>) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const answer = spender.spend(['a'], generations).get('a');
      if (answer?.status !== 'pending') return answer;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    return undefined;
  };

  test('answers at once with pending, reads behind the answer, and gives the Context view’s own figures', async () => {
    const spender = source(page);
    expect(spender.spend(['a']).get('a')).toMatchObject({ status: 'pending', note: expect.stringContaining('queued') });
    expect(await settle(spender)).toMatchObject({
      status: 'read',
      calls: 1,
      outputTokens: 200,
      cost: { usdMicros: 6_000 },
    });
    expect(spender.windowsOf('a')?.windows).toBeDefined();
  });

  test('a ferret launched again is pending until it is read again, never its old figures as complete', async () => {
    const spender = source(page);
    await settle(spender, new Map([['a', 'g1']]));
    const again = spender.spend(['a'], new Map([['a', 'g2']])).get('a');
    expect(again).toMatchObject({ status: 'pending', note: expect.stringContaining('launched again') });
  });

  test('an unreadable transcript is left alone for a minute, and a reader that cannot read leaves it as it was', async () => {
    let refuse = true;
    const spender = source(async () =>
      refuse ? { ok: false, error: { code: 'not_found', message: 'x' } } : await page(),
    );
    expect(await settle(spender)).toMatchObject({ status: 'unreadable' });
    refuse = false;
    expect(spender.spend(['a']).get('a')?.status).toBe('unreadable');
    clock.now += SPEND_LIMITS.retryMs;
    let later = spender.spend(['a']).get('a');
    for (let tries = 0; tries < 100 && later?.status !== 'read'; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 2));
      later = spender.spend(['a']).get('a');
    }
    expect(later).toMatchObject({ status: 'read' });
  });
});

describe('the edges of the live cost and its reader', () => {
  test('a session no ferret leads is its own lead even when the parents loop, and one nobody asked for is pending, not zero', () => {
    const cost = buildLiveCost({
      ferrets: [ferret('a', { parent: 'b' }), ferret('b', { parent: 'a' })],
      spend: new Map(),
      windowsOf: () => undefined,
      nowMs: NOW,
      mayRead: () => true,
    });
    expect(cost.sessions.map(row => [String(row.id), String(row.lead), row.status, row.note])).toEqual([
      ['a', 'a', 'pending', 'Not read yet: it was not asked for.'],
      ['b', 'b', 'pending', 'Not read yet: it was not asked for.'],
    ]);
  });

  const reader = (
    over: {
      events?: (ferret: string, options?: { validateOnly?: boolean; from?: number }) => Promise<unknown>;
      rates?: () => Promise<typeof CATALOG>;
      yieldToLoop?: () => Promise<void>;
      store?: MemoryFoldCache;
      ferrets?: string[];
      clock?: { now: number };
    } = {},
  ) => {
    const clock = over.clock ?? { now: T0 };
    const nowMs = () => clock.now;
    const reads = new FoldReads({
      events: (over.events ??
        (async () => ({
          ok: true,
          value: { v: 1, spendFromOffset: 0, file: 'f', from: 0, end: 1, size: 1, events: [] },
        }))) as never,
      store: over.store ?? new MemoryFoldCache(),
      nowMs,
      yieldToLoop: async () => undefined,
      pageBytes: 1 << 20,
    });
    return new SessionSpendReader({
      reads,
      list: async () => (over.ferrets ?? ['a']).map(id => ferret(id)),
      rates: over.rates ?? (async () => CATALOG),
      nowMs,
      yieldToLoop: over.yieldToLoop ?? (async () => undefined),
    });
  };
  const wait = async (
    spender: SessionSpendReader,
    until: (answer: SessionSpend | undefined) => boolean,
    session = 'a',
  ) => {
    let answer = spender.spend([session]).get(session);
    for (let tries = 0; tries < 100 && !until(answer); tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 2));
      answer = spender.spend([session]).get(session);
    }
    return answer;
  };

  test('is busy while it has sessions to read, and says the reader is full when more than it keeps are queued', async () => {
    const spender = reader({ events: () => new Promise(() => undefined) });
    const sessions = Array.from({ length: SPEND_LIMITS.queued + 2 }, (_, n) => `s${String(n)}`);
    expect(spender.busy).toBe(false);
    const answers = spender.spend(sessions);
    expect(spender.busy).toBe(true);
    expect(answers.get('s0')?.status === 'pending' && answers.get('s0')).toMatchObject({
      note: expect.stringContaining('queued'),
    });
    expect(answers.get(sessions.at(-1) as string)).toEqual({
      status: 'pending',
      note: 'Not read yet: the background reader is full; it is asked again on the next call.',
    });
  });

  test('a reader that cannot give way leaves the session as it was and the next call tries again', async () => {
    let fail = true;
    const spender = reader({ yieldToLoop: async () => (fail ? Promise.reject(new Error('stuck')) : undefined) });
    spender.spend(['a']);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(spender.busy).toBe(true);
    fail = false;
    expect(await wait(spender, answer => answer?.status === 'read')).toMatchObject({ status: 'read' });
  });

  test('with no price list it says so and asks again; a transcript read that throws is forgotten, not remembered as zero', async () => {
    let rates = false;
    const noList = reader({ rates: async () => (rates ? CATALOG : Promise.reject(new Error('no list'))) });
    expect(
      await wait(noList, answer => answer?.status === 'pending' && answer.note?.includes('price list') === true),
    ).toMatchObject({ note: 'Not read yet: the price list could not be read; it is asked again.' });
    rates = true;
    const throws = reader({ events: async () => Promise.reject(new Error('disk')) });
    throws.spend(['a']);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(throws.spend(['a']).get('a')).toMatchObject({ status: 'pending', note: expect.stringContaining('queued') });
  });

  /** One MiB of a 100 MiB transcript; serving it uses up the time the reader has for this ferret. */
  const bigAt = (clock: { now: number }) => async () => {
    clock.now += 4_000;
    return {
      ok: true,
      value: {
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        from: 0,
        end: 1 << 20,
        size: 100 * (1 << 20),
        events: [usage(1, { messageId: 'm' })],
      },
    };
  };

  test('a read cut short by its time says how far it got, and one that cannot hold its progress says that instead', async () => {
    let served = 0;
    const clock = { now: T0 };
    const page = bigAt(clock);
    const once = async (_ferret: string, options?: { validateOnly?: boolean; from?: number }) => {
      if (options?.validateOnly)
        return {
          ok: true,
          value: {
            v: 1,
            spendFromOffset: 0,
            file: 'f',
            from: options.from,
            end: options.from,
            size: 100 * (1 << 20),
            events: [],
          },
        };
      return ++served > 1 ? await new Promise(() => undefined) : await page();
    };
    expect(await wait(reader({ clock, events: once }), answer => answer?.status === 'partial')).toMatchObject({
      status: 'partial',
      note: 'Read 1% of its transcript so far; the rest is being read.',
    });
    const lost = { now: T0 };
    const forgetful = Object.assign(new MemoryFoldCache(), { read: async () => undefined });
    expect(
      await wait(
        reader({ clock: lost, events: bigAt(lost), store: forgetful }),
        answer => answer?.status === 'partial' && answer.note?.startsWith('Reading paused') === true,
      ),
    ).toMatchObject({
      note: 'Reading paused: the bounded cache could not retain forward progress. Figures are a floor; later demand may retry.',
    });
  });
});

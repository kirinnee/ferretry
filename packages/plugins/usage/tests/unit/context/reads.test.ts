import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { emptyFold, type LoginTimeline } from '../../../daemon/lib/context/fold.ts';
import {
  FoldReads,
  type FoldReadsDeps,
  generationKey,
  MemoryFoldCache,
  STALLED_RETRY_MS,
} from '../../../daemon/lib/context/reads.ts';
import { CATALOG, message, turn, usage } from '../../support/context-fixtures.ts';

const id = 'lead' as FerretId;
const OPEN = { bytes: 1 << 30, deadline: Number.MAX_SAFE_INTEGER };

/** A transcript of `events` (one per 1000 bytes) served page by page, with the options each read asked with. */
function transcript(events: ContextEvent[], extra: Partial<ContextEventPage> = {}) {
  const asked: ContextEventsOptions[] = [];
  const state = {
    events,
    file: 'f1',
    checkpoint: 'cp1',
    stuckAt: Number.POSITIVE_INFINITY,
    refuse: undefined as string | undefined,
    stale: 0,
    laterSpendFrom: undefined as number | undefined,
  };
  const read: FoldReadsDeps['events'] = async (_ferret, options) => {
    asked.push(options);
    if (state.refuse !== undefined) return err({ code: state.refuse, message: 'no' });
    if (state.stale > 0 && options.file !== undefined) {
      state.stale -= 1;
      return err({ code: 'log_cursor_stale', message: 'stale' });
    }
    const size = state.events.length * 1_000;
    const from = options.from ?? 0;
    const base = {
      v: 1 as const,
      spendFromOffset: from > 0 ? (state.laterSpendFrom ?? 0) : 0,
      file: state.file,
      checkpoint: state.checkpoint,
      size,
      ...extra,
    };
    if (options.validateOnly === true || from >= state.stuckAt) return ok({ ...base, from, end: from, events: [] });
    const take = Math.max(1, Math.floor((options.maxBytes ?? 1 << 20) / 1_000));
    const slice = state.events.filter(event => event.offset >= from && event.offset < from + take * 1_000);
    return ok({ ...base, from, end: Math.min(size, from + take * 1_000), events: slice });
  };
  return { state, asked, read };
}
const reader = (source: { read: FoldReadsDeps['events'] }, over: Partial<FoldReadsDeps> = {}, clock = { now: 0 }) => {
  const yields: number[] = [];
  const reads = new FoldReads({
    events: source.read,
    store: new MemoryFoldCache(),
    nowMs: () => clock.now,
    yieldToLoop: async () => void yields.push(clock.now),
    pageBytes: 2_000,
    ...over,
  });
  return {
    reads,
    yields,
    clock,
    read: async (fresh = false, budget = { ...OPEN }) => await reads.read(id, CATALOG, fresh, budget),
  };
};
const four = [
  turn(1, 'started'),
  message(1, 'user', 100),
  usage(2, { messageId: 'a' }),
  usage(3, { messageId: 'b' }),
  usage(4, { messageId: 'c' }),
];

describe('reading a ferret’s transcript into its fold', () => {
  test('reads page after page to the end, yields between them, and reads on from there next time', async () => {
    const source = transcript(four);
    const { read, yields } = reader(source);
    expect(await read()).toMatchObject({ status: 'read', fold: { totals: { calls: 3 }, offset: 5_000 } });
    expect(source.asked.map(options => options.from)).toEqual([0, 2_000, 4_000]);
    expect(yields).toHaveLength(2);
    source.state.events = [...four, usage(5, { messageId: 'd' })];
    expect((await read()).fold.totals.calls).toBe(4);
    expect(source.asked.at(-1)).toMatchObject({ from: 5_000, file: 'f1', checkpoint: 'cp1' });
    const before = source.asked.length;
    await read(true);
    expect(source.asked[before]).toMatchObject({ from: 0 });
  });

  test('a stale cursor reads the file again from its start once; twice in a row is a failure, not a loop', async () => {
    const source = transcript(four);
    const { read } = reader(source);
    await read();
    source.state.stale = 1;
    expect((await read()).fold.totals.calls).toBe(3);
    source.state.stale = 5;
    await read();
    expect(source.asked.filter(options => options.from === 0)).toHaveLength(3);
    expect(await read()).toMatchObject({ status: 'unreadable' });
  });

  test.each([
    ['not_found', 'no transcript yet'],
    ['unsupported', 'keeps no transcript bytes'],
    ['broken', 'could not be read'],
  ])('a refusal (%s) says in a sentence why there are no numbers, and keeps nothing', async (code, words) => {
    const source = transcript(four);
    const { read } = reader(source);
    await read();
    source.state.refuse = code;
    const refused = await read();
    expect(refused).toMatchObject({ status: 'unreadable', fold: { totals: { calls: 0 } } });
    expect(refused.note).toContain(words);
    source.state.refuse = undefined;
    const before = source.asked.length;
    expect((await read()).fold.offset).toBe(5_000);
    expect(source.asked[before]).toMatchObject({ from: 0 });
  });

  test('an exhausted budget still validates a warm fold, keeps the size it saw, and says it is partial', async () => {
    const source = transcript(four);
    const { read } = reader(source);
    await read();
    source.state.events = [...four, usage(5, { messageId: 'd' })];
    const probe = await read(false, { bytes: 0, deadline: 0 });
    expect(probe).toMatchObject({ status: 'partial', limited: true, fold: { size: 6_000, offset: 5_000 } });
    expect(source.asked.at(-1)).toMatchObject({ validateOnly: true, maxBytes: 1 });
  });

  test('a record too big for one read pauses that ferret for a minute, and the pause keeps its first deadline', async () => {
    const source = transcript(four);
    source.state.stuckAt = 2_000;
    const { read, clock } = reader(source);
    expect(await read()).toMatchObject({ status: 'partial', stalled: true, fold: { offset: 2_000 } });
    clock.now = 30_000;
    const again = await read();
    expect(again.note).toContain('incomplete or too large');
    expect(source.asked.at(-1)).toMatchObject({ validateOnly: true });
    source.state.stuckAt = Number.POSITIVE_INFINITY;
    clock.now = 45_000;
    expect((await read()).stalled).toBe(true);
    clock.now = STALLED_RETRY_MS + 1;
    expect(await read()).toMatchObject({ status: 'read', fold: { totals: { calls: 3 } } });
  });

  test('a fold at its memory share stays partial and invents no totals', async () => {
    const source = transcript(four);
    const { read } = reader(source, { store: Object.assign(new MemoryFoldCache(), { write: async () => false }) });
    expect(await read()).toMatchObject({
      status: 'partial',
      stalled: true,
      note: expect.stringContaining('bounded memory share'),
    });
  });

  test('another file under the same cursor, or another owner, is read from the start and never counted twice', async () => {
    const source = transcript(four);
    const { read } = reader(source, {}, { now: 0 });
    await read();
    const owner = transcript(four, { ownerCreatedAt: '2026-12-20T09:00:00.000Z' });
    const { read: other } = reader(owner);
    await other();
    owner.state.events = four;
    const next = await other();
    expect(next.fold.totals.calls).toBe(3);
  });

  test('a conversation whose carried-over part moves while it is read is read again from the start, once', async () => {
    const source = transcript(four);
    source.state.laterSpendFrom = 500;
    const { read } = reader(source);
    const answer = await read();
    expect(source.asked.map(options => options.from)).toEqual([0, 2_000, 0, 2_000, 4_000]);
    expect(answer).toMatchObject({ status: 'read', fold: { offset: 5_000 } });
  });

  test.each([
    [
      'a record that cannot be owned',
      [usage(1, { requestIdentityUnavailable: true })],
      {},
      'unreadable',
      /^.*request identity.* Its financial figures are omitted.$/u,
    ],
    [
      'a record with no usage figures',
      [usage(1, { output: undefined }), usage(2, { messageId: 'a' })],
      {},
      'partial',
      /^Some requests have incomplete usage records. Figures are a floor for complete requests.$/u,
    ],
    [
      'calls that came with the conversation',
      [usage(1, { messageId: 'old' }), usage(2, { messageId: 'mine' })],
      { spendFromOffset: 1_500 },
      'read',
      /^1 earlier call came with this conversation and is not counted as tokens or cost spent by this ferret.$/u,
    ],
    [
      'two such calls',
      [usage(1, { messageId: 'o1' }), usage(2, { messageId: 'o2' }), usage(3, { messageId: 'mine' })],
      { spendFromOffset: 2_500 },
      'read',
      /^2 earlier calls came with this conversation and are not counted as tokens or cost spent by this ferret.$/u,
    ],
  ] as const)('says in a sentence what it did with %s', async (_name, events, extra, status, note) => {
    const { read } = reader(transcript([...events], { ...extra }));
    const answer = await read();
    expect([answer.status, answer.note]).toEqual([status, expect.stringMatching(note)]);
  });
});

describe('the launch history a read is booked with', () => {
  const timeline = (patch: Partial<LoginTimeline> = {}): LoginTimeline => ({ first: 'a', moves: [], ...patch });

  test('a ferret that opened another conversation is partial with the reason, even on a cold read', async () => {
    const { read } = reader(transcript(four), { logins: async () => timeline({ transcripts: 2 }) });
    expect(await read()).toMatchObject({
      status: 'partial',
      note: expect.stringContaining('earlier conversation of this ferret is not counted'),
    });
  });

  test('a history that cannot be read is partial with that reason, never "one conversation"', async () => {
    const { read } = reader(transcript(four), { logins: async () => undefined });
    expect(await read()).toMatchObject({
      status: 'partial',
      note: expect.stringContaining('launch history could not be read'),
      fold: { launchesWhy: expect.any(String) },
    });
  });

  test('a launch that lands during a read makes it read again against the history as it stands, and one that keeps changing is partial', async () => {
    let sampled = 0;
    const settled = reader(transcript(four), { logins: async () => timeline({ first: sampled++ < 1 ? 'a' : 'b' }) });
    const whole = await settled.read();
    expect(whole.status).toBe('read');
    expect(Object.keys(whole.fold.windows)[0]).toContain('|b|');
    let n = 0;
    const churning = reader(transcript(four), { logins: async () => timeline({ first: `login-${String(n++)}` }) });
    expect(await churning.read()).toMatchObject({
      status: 'partial',
      note: expect.stringContaining('launches changed while it was being read'),
    });
  });

  test('a fold booked under one history is never carried into a read that sees another', async () => {
    let first = 'a';
    const source = transcript(four);
    const { read } = reader(source, { logins: async () => timeline({ first }) });
    await read();
    first = 'b';
    source.state.events = [...four, usage(5, { messageId: 'd' })];
    const before = source.asked.length;
    const after = await read();
    expect(after.fold.totals.calls).toBe(4);
    expect(Object.keys(after.fold.windows).every(key => key.includes('|b|'))).toBe(true);
    expect(source.asked[before]).toMatchObject({ from: 0 });
  });

  test('the generation a cost was read under changes with every launch, not only with a move', () => {
    expect(generationKey(timeline({ launches: 1 }))).not.toBe(generationKey(timeline({ launches: 2 })));
    expect(generationKey(undefined)).toBe('unreadable#0');
  });
});

describe('the fold cache', () => {
  test('keeps the most recently read, refuses a fold past its share, and never evicts a ferret being read', async () => {
    const cache = new MemoryFoldCache();
    const big = { ...emptyFold(), file: 'x'.repeat(2 * 1024 * 1024) };
    expect(await cache.write('big', big)).toBe(false);
    for (let n = 0; n < 2_001; n += 1) await cache.write(`f${String(n)}`, emptyFold());
    expect(await cache.read('f0')).toBeUndefined();
    expect(await cache.read('f2000')).toBeDefined();
    const release = cache.pin('f1');
    for (let n = 2_001; n < 4_100; n += 1) await cache.write(`f${String(n)}`, emptyFold());
    expect(await cache.read('f1')).toBeDefined();
    release();
  });
});

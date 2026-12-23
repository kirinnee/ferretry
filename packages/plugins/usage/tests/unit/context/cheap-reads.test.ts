/**
 * THE CHEAP READS of Context and Pack: a fold is weighed and copied only when it moved, the snapshot of a fold is shared and
 * nobody changes it, the time fold a page finishes is a copy-on-write copy, and a request that names the tag of an answer that
 * has not changed is answered `304` before anything is folded.
 */
import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { err, ok, type Result } from '@ferretry/std';
import { ContextAnalyzer } from '../../../daemon/lib/context/analyzer.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { assembleContext } from '../../../daemon/lib/context/assemble.ts';
import { fixedLoadOf } from '../../../daemon/lib/context/fixed-load.ts';
import { estimatedFoldBytes, SNAPSHOT_LIMIT, weighFold } from '../../../daemon/lib/context/fold-cache.ts';
import { emptyFold, snapshotFold, type TurnDraft } from '../../../daemon/lib/context/fold-state.ts';
import type { FerretFold, FoldSnapshot } from '../../../daemon/lib/context/fold-state.ts';
import { rollByLogin, rollWindows } from '../../../daemon/lib/context/rolling.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { recordRun } from '../../../daemon/lib/time/calls.ts';
import { TimeCallsAnalyzer } from '../../../daemon/lib/time/calls-analyzer.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { emptyTime, finishedTime, foldTime } from '../../../daemon/lib/time/fold.ts';
import { LaneCache, TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { contextHandler } from '../../../daemon/routes/context.ts';
import { timePackHandler } from '../../../daemon/routes/time.ts';
import { call, CATALOG, message, result, T0, turn, usage } from '../../support/context-fixtures.ts';

const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
};

/** A cache that freezes every snapshot it is given: a reader that changed one would throw. */
class FrozenCache extends MemoryFoldCache {
  override keepSnapshot(ferret: string, fold: FerretFold, key: string, snapshot: FoldSnapshot): void {
    deepFreeze(snapshot);
    super.keepSnapshot(ferret, fold, key, snapshot);
  }
}

const NAMES = ['lead', 'a', 'b'] as const;

/** Three ferrets whose transcripts are pages of events, a hundred bytes each; `append` is a ferret writing one more. */
function rig(stoppedHelper = false) {
  const files = new Map<string, { file: string; pages: ContextEvent[][] }>();
  let seconds = 0;
  const pageOf = (name: string): ContextEvent[] => {
    seconds += 40;
    return [
      turn(seconds, 'started'),
      message(seconds, 'user', 300),
      call(seconds + 1, `c-${name}-${String(seconds)}`, 'Bash', '/f/1'),
      result(seconds + 5, `c-${name}-${String(seconds)}`, 2_000),
      usage(seconds + 9, { messageId: `m-${name}-${String(seconds)}` }),
      turn(seconds + 10, 'completed'),
    ];
  };
  for (const name of NAMES) files.set(name, { file: `f-${name}`, pages: [pageOf(name), pageOf(name)] });
  const inputs = {
    rates: CATALOG,
    handed: new Map<string, number>(),
    launch: undefined as unknown,
    packs: [] as readonly never[],
    probeFails: false,
  };
  const ferrets: FerretSummary[] = NAMES.map(
    name =>
      ({
        id: name,
        name: `${name} name`,
        harness: 'claude-code',
        state: name === 'a' && stoppedHelper ? 'stopped' : 'working',
        ...(name === 'a' && stoppedHelper ? { finishedAt: new Date(T0 + 500_000).toISOString() } : {}),
        createdAt: new Date(T0).toISOString(),
        stateAt: new Date(T0).toISOString(),
        ...(name === 'lead' ? {} : { parent: 'lead' }),
      }) as unknown as FerretSummary,
  );
  const events = async (
    ferret: FerretId,
    options: ContextEventsOptions,
  ): Promise<Result<ContextEventPage, { code: string; message: string }>> => {
    if (inputs.probeFails && options.validateOnly === true) throw new Error('the disk would not answer');
    const held = files.get(ferret);
    if (held === undefined) return err({ code: 'not_found', message: 'none' });
    if (options.file !== undefined && options.file !== held.file)
      return err({ code: 'log_cursor_stale', message: 'moved' });
    const from = options.from ?? 0;
    const page = held.pages[Math.floor(from / 100)];
    const end = options.validateOnly === true || page === undefined ? from : from + 100;
    return ok({
      v: 1,
      spendFromOffset: 0,
      file: held.file,
      checkpoint: 'cp',
      from,
      end,
      size: held.pages.length * 100,
      events: end === from ? [] : (page ?? []),
    } as ContextEventPage);
  };
  const now = T0 + 10_000_000;
  const deps = {
    events,
    get: async (ferret: FerretId) => ferrets.find(item => item.id === ferret),
    list: async () => ferrets,
    rates: async () => inputs.rates,
    resultBytes: async (ferret: FerretId) => inputs.handed.get(ferret),
    launchRecord: async () => inputs.launch as never,
    packs: () => inputs.packs,
    nowMs: () => now,
    yieldToLoop: async () => undefined,
  };
  const store = new FrozenCache();
  const reads = new FoldReads({ ...deps, store, pageBytes: 100 });
  const context = new ContextAnalyzer({ ...deps, store }, reads);
  const timeCache = new TimeFoldCache();
  const time = new TimeAnalyzer({ ...deps, costs: reads, cache: timeCache });
  const pack = new TimePackAnalyzer({ ...deps, analyzer: time });
  return {
    reads,
    context,
    time,
    timeCache,
    pack,
    ferrets,
    inputs,
    append: (name: string) => files.get(name)?.pages.push(pageOf(name)),
    ask: async (reach: (ferret: string) => boolean = () => true) =>
      await context.analyze('lead' as FerretId, 'pack', { fresh: false, mayRead: reach }),
  };
}

/** What the weighing and copying of folds cost while `work` runs: the folds stringified whole, and the structured copies. */
async function counted(work: () => Promise<unknown>): Promise<{ weighed: number; copied: number }> {
  const real = { stringify: JSON.stringify, clone: globalThis.structuredClone };
  const seen = { weighed: 0, copied: 0 };
  JSON.stringify = ((value: unknown, ...rest: never[]) => {
    if (typeof value === 'object' && value !== null && 'requests' in value && 'canonicalBytes' in value)
      seen.weighed += 1;
    return (real.stringify as (...args: unknown[]) => string)(value, ...rest);
  }) as typeof JSON.stringify;
  globalThis.structuredClone = ((value: unknown, ...rest: never[]) => {
    seen.copied += 1;
    return (real.clone as (...args: unknown[]) => unknown)(value, ...rest);
  }) as typeof structuredClone;
  try {
    await work();
  } finally {
    JSON.stringify = real.stringify;
    globalThis.structuredClone = real.clone;
  }
  return seen;
}

test('a read of Context or Pack where nothing changed weighs no fold and copies none; one ferret moved costs one of each', async () => {
  const r = rig();
  await r.ask();
  await r.pack.analyze('lead' as FerretId, () => true);
  expect(await counted(async () => await r.ask())).toEqual({ weighed: 0, copied: 0 });
  expect(await counted(async () => await r.pack.analyze('lead' as FerretId, () => true))).toEqual({
    weighed: 0,
    copied: 0,
  });
  r.append('a');
  expect(await counted(async () => await r.ask())).toEqual({ weighed: 1, copied: 1 });
  r.append('b');
  expect(await counted(async () => await r.pack.analyze('lead' as FerretId, () => true))).toEqual({
    weighed: 1,
    copied: 1,
  });
});

test('the snapshot of a fold is shared until the fold moves, and no reader changes it', async () => {
  const r = rig();
  const budget = { bytes: 1e9, deadline: Number.POSITIVE_INFINITY };
  const first = await r.reads.read('lead' as FerretId, CATALOG, false, budget);
  expect((await r.reads.read('lead' as FerretId, CATALOG, false, budget)).fold).toBe(first.fold);
  // Every reader works on frozen snapshots: a write to one would throw.
  await r.ask();
  await r.ask((ferret: string) => ferret !== 'b');
  await r.time.analyze('lead' as FerretId, {}, { breakdown: true });
  await r.pack.analyze('lead' as FerretId, () => true, { breakdown: true });
  const spend = new SessionSpendReader({
    reads: r.reads,
    list: async () => r.ferrets,
    rates: async () => CATALOG,
    nowMs: () => T0 + 10_000_000,
    yieldToLoop: async () => undefined,
  });
  spend.spend(['lead', 'a']);
  for (let tries = 0; tries < 50 && spend.busy; tries += 1) await new Promise(resolve => setImmediate(resolve));
  const windows = spend.windowsOf('lead');
  expect(windows).toBeDefined();
  rollWindows(windows?.windows ?? {}, T0 + 10_000_000);
  rollByLogin(windows?.windows ?? {}, T0 + 10_000_000);
  r.append('lead');
  const moved = await r.reads.read('lead' as FerretId, CATALOG, false, budget);
  expect(moved.fold).not.toBe(first.fold);
  expect(moved.fold.totals.calls).toBe(first.fold.totals.calls + 1);
  expect(first.fold.totals.calls).toBe(2);
});

test('carrying a time fold to its end leaves the fold it was given as it was', () => {
  const fold = emptyTime();
  foldTime(fold, [
    turn(0, 'started'),
    message(1, 'user', 50),
    usage(3),
    call(4, 'c1', 'Bash', '/x'),
    call(5, 'c2', 'Bash', '/y'),
    result(9, 'c1', 100),
  ]);
  const before = structuredClone(fold);
  for (const now of [undefined, T0 + 99_000_000]) {
    const done = finishedTime(fold, now, true);
    expect(done).not.toBe(fold);
    expect(fold).toEqual(before);
  }
  expect(finishedTime(fold, T0 + 1_000_000, false).clock).toBeGreaterThan(fold.clock ?? 0);
});

test('a tag names the answer for one reach, rides only a whole answer, and a 304 never outruns a refusal', async () => {
  const r = rig();
  const tag = async (reach: (ferret: string) => boolean = () => true) =>
    await r.context.tag('lead' as FerretId, 'pack', { fresh: false, mayRead: reach });
  // Nothing is read yet: no tag. Once every fold is at rest there is one, whatever the clock says.
  expect(await tag()).toBeUndefined();
  await r.ask();
  const whole = await tag();
  expect(whole).toBeDefined();
  expect(await tag()).toBe(whole as string);
  expect(await tag((ferret: string) => ferret !== 'b')).not.toBe(whole as string);
  expect(await r.context.tag('lead' as FerretId, 'pack', { fresh: true, mayRead: () => true })).toBeUndefined();
  r.append('a');
  expect(await tag()).toBeUndefined();
  await r.ask();
  expect(await tag()).not.toBe(whole as string);

  const calls: string[] = [];
  const handler = contextHandler(
    {
      analyze: (async () => {
        calls.push('analyze');
        return { partial: null };
      }) as never,
      tag: (async () => '"t1"') as never,
    },
    { mayTouch: (_from: FerretId, ferret: FerretId) => ferret !== 'secret' },
  );
  const callOf = (ferret: string, asked?: string) =>
    ({
      request: {
        query: new Map(),
        headers: new Map(asked === undefined ? [] : [['if-none-match', asked]]),
      },
      params: new Map([['ferretId', ferret]]),
      credential: { tokenClass: 'ferret', ferret: 'lead' },
    }) as never;
  const fresh = await handler(callOf('lead'));
  expect(fresh.status).toBe(200);
  const etag = fresh.headers.get('etag') as string;
  expect(etag).toBeDefined();
  expect((await handler(callOf('lead', etag))).status).toBe(304);
  expect(calls).toEqual(['analyze']);
  await expect(handler(callOf('secret', etag))).rejects.toMatchObject({ status: 403 });
  const partial = contextHandler(
    { analyze: (async () => ({ partial: { why: 'cut' } })) as never, tag: (async () => '"t2"') as never },
    { mayTouch: () => true },
  );
  expect((await partial(callOf('lead'))).headers.get('etag')).toBeUndefined();
  const pack = timePackHandler(
    { analyze: (async () => ({ lanes: [] })) as never, tag: (async () => '"t3"') as never, whole: () => false },
    { mayTouch: () => true },
  );
  expect((await pack(callOf('lead'))).headers.get('etag')).toBeUndefined();
  const wholeRoute = timePackHandler(
    { analyze: (async () => ({ lanes: [] })) as never, tag: (async () => '"t4"') as never, whole: () => true },
    { mayTouch: () => true },
  );
  expect((await wholeRoute(callOf('lead'))).headers.get('etag')).toBe('"t4"');
});

test('the tag differs when any ONE input of the answer changes (the same rig before and after)', async () => {
  type Rig = ReturnType<typeof rig>;
  const everyone = (): boolean => true;
  const tags = async (r: Rig, reach: (ferret: string) => boolean = everyone) => ({
    context: await r.context.tag('lead' as FerretId, 'pack', { fresh: false, mayRead: reach }),
    pack: await r.pack.tag('lead' as FerretId, reach),
  });
  const warm = async (): Promise<Rig> => {
    const r = rig();
    await r.ask();
    await r.pack.analyze('lead' as FerretId, everyone);
    return r;
  };
  const repriced = (r: Rig): void => {
    r.inputs.rates = CATALOG.map(rate => ({ ...rate, modelId: `${rate.modelId}!` }));
  };
  const renamed = (r: Rig): void => {
    r.ferrets[1] = { ...(r.ferrets[1] as FerretSummary), name: 'renamed' };
  };
  const launched = (r: Rig): void => {
    r.inputs.launch = { at: new Date(T0).toISOString(), entries: [] };
  };
  const packed = (r: Rig): void => {
    r.inputs.packs = [{ inPerTurn: 1 }] as never;
  };
  const changes: readonly (readonly [what: string, change: (r: Rig) => void, packMoves: boolean])[] = [
    ['the prices', repriced, true],
    ['a name', renamed, true],
    ['what a helper handed back', r => void r.inputs.handed.set('a', 123), false],
    ['the launch record', launched, false],
    ['the comparison packs', packed, false],
  ];
  for (const [what, change, packMoves] of changes) {
    const r = await warm();
    const before = await tags(r);
    expect(before.context, `${what}: a tag before`).toBeDefined();
    expect(before.pack, `${what}: a Pack tag before`).toBeDefined();
    expect(await tags(r), `${what}: nothing changed, the same tags`).toEqual(before);
    change(r);
    const after = await tags(r);
    expect(after.context, `${what}: Context`).toBeDefined();
    expect(after.context, `${what}: Context`).not.toBe(before.context);
    if (packMoves) expect(after.pack, `${what}: Pack`).not.toBe(before.pack);
  }
  // The caller's reach: one rig, one set of files, two callers, two tags, for Pack as for Context.
  const r = await warm();
  const all = await tags(r);
  const narrow = await tags(r, (ferret: string) => ferret !== 'b');
  expect(narrow.context).not.toBe(all.context);
  expect(narrow.pack).not.toBe(all.pack);
});

test('a stopped helper whose time fold was dropped keeps the Pack tag: the kept lane stands for it', async () => {
  const r = rig(true);
  await r.pack.analyze('lead' as FerretId, () => true);
  await r.pack.analyze('lead' as FerretId, () => true);
  r.timeCache.remove('a');
  expect(await r.pack.tag('lead' as FerretId, () => true)).toBeDefined();
});

test('a run that ends while Calls waits for the meter is not counted in the answer it is giving', async () => {
  const fold = emptyTime();
  foldTime(fold, [turn(0, 'started'), message(1, 'user', 50), usage(3)]);
  fold.file = 'a1b2c3d4e5f60718293a4b';
  const gate = Promise.withResolvers<void>();
  const calls = new TimeCallsAnalyzer({
    analyzer: { gated: async work => await work(), advance: async () => ({ fold, status: 'read', note: undefined }) },
    get: async () => ({ id: 'a', state: 'stopped' }) as never,
    meter: () => ({ rows: async () => await gate.promise.then(() => []) }) as never,
    nowMs: () => T0,
  });
  const asked = calls.analyze('a' as FerretId);
  await new Promise(resolve => setImmediate(resolve));
  recordRun(fold.runs, { tool: 'Bash', group: 'tool', from: 0, ms: 50, failed: false, offset: 0, waiting: false });
  gate.resolve();
  expect((await asked).callsTotal).toBe(0);
});

const draft = (n: number, startAt: number, extra: Partial<TurnDraft> = {}): TurnDraft =>
  ({
    n,
    startAt,
    endAt: startAt + 10,
    calls: 1,
    inCache: 0,
    inNew: 0,
    out: 0,
    costMicros: 5,
    parts: { cached: 0, rebuilt: 0, fresh: 0, output: 0 },
    unpricedCalls: 0,
    costWhy: undefined,
    priceReasons: {},
    models: [],
    lastModel: undefined,
    ctxBefore: null,
    ctxAfter: null,
    window: null,
    items: [],
    messageBytes: 0,
    miss: null,
    compacted: false,
    toolCalls: 0,
    ...extra,
  }) as TurnDraft;

const answerOf = (turnsByFerret: Record<string, TurnDraft[]>) => {
  const folded = Object.entries(turnsByFerret).map(([id, turns]) => {
    const fold = {
      ...snapshotFold(emptyFold()),
      turns,
      totals: { ...emptyFold().totals, turns: turns.length, calls: turns.length },
    };
    return {
      fold,
      member: {
        id,
        name: id,
        harness: 'claude-code',
        status: 'read',
        turns: turns.length,
        calls: turns.length,
      } as never,
    };
  });
  return assembleContext({
    ferret: 'a' as FerretId,
    scope: 'pack',
    now: T0,
    folded,
    partial: null,
    fixedLoad: fixedLoadOf({
      ferret: 'a' as FerretId,
      harness: 'claude-code',
      fold: undefined,
      status: 'read',
      launch: undefined,
      why: 'none',
    }),
    resultBytes: new Map(),
    packs: [],
  });
};

test('equal times keep their order in the newest 400 turns, and equal costs theirs in the costliest 25', () => {
  const same = Array.from({ length: 250 }, (_, at) => draft(at + 1, T0));
  const turns = answerOf({ a: same, b: same.map(item => ({ ...item })) }).turns;
  expect(turns).toHaveLength(400);
  expect([turns[0]?.ferret, turns[0]?.n, turns[399]?.ferret, turns[399]?.n]).toEqual([
    'a' as FerretId,
    51,
    'b' as FerretId,
    250,
  ]);
  const costly = Array.from({ length: 30 }, (_, at) => draft(at + 1, T0 + (30 - at) * 1_000));
  const unpriced = draft(31, T0, { unpricedCalls: 1, costMicros: 999 });
  const ranked = answerOf({ a: [...costly, unpriced] }).costliest.map(row => row.n);
  expect(ranked).toEqual(Array.from({ length: 25 }, (_, at) => 30 - at));
});

test('the time fold a page finishes shares no cell with the one it was given', () => {
  const fold = emptyTime();
  foldTime(fold, [turn(0, 'started'), message(1, 'user', 50), call(2, 'c1', 'Bash', '/x'), usage(3)]);
  const before = JSON.stringify(fold);
  const first = finishedTime(fold, T0 + 60_000, true);
  expect(JSON.stringify(fold)).toBe(before);
  const sums = JSON.stringify([first.totals, [...first.breakdown]]);
  foldTime(fold, [result(4, 'c1', 10)]);
  finishedTime(fold, T0 + 120_000, true);
  expect(JSON.stringify([first.totals, [...first.breakdown]])).toBe(sums);
});

test('snapshots count in the cache bytes and never push a fold out; no more than the newest 64 are kept', async () => {
  const cache = new MemoryFoldCache();
  const big = (): FerretFold => ({ ...emptyFold(), lastSettings: 'x'.repeat(1_000_000) });
  const folds = Array.from({ length: 31 }, big);
  for (const [at, fold] of folds.entries()) await cache.write(`f${String(at)}`, fold);
  const snapshot = { ...snapshotFold(emptyFold()), firstContext: 1, windows: {} } as FoldSnapshot;
  const heavy = {
    ...snapshot,
    tools: { x: { calls: 0, errors: 0, bytes: 0, note: 'y'.repeat(500_000) } },
  } as unknown as FoldSnapshot;
  for (const [at, fold] of folds.entries()) cache.keepSnapshot(`f${String(at)}`, fold, 'k', heavy);
  const held = folds.filter((fold, at) => cache.snapshot(`f${String(at)}`, fold, 'k') !== undefined).length;
  // 31 folds of 4 MB leave little of the 128: not every snapshot fits, and the folds are all still there.
  expect(held).toBeGreaterThan(0);
  expect(held).toBeLessThan(folds.length);
  for (let at = 0; at < 31; at += 1) expect(await cache.read(`f${String(at)}`)).toBeDefined();
  const small = new MemoryFoldCache();
  const many = Array.from({ length: SNAPSHOT_LIMIT + 6 }, () => emptyFold());
  for (const [at, fold] of many.entries()) {
    await small.write(`s${String(at)}`, fold);
    small.keepSnapshot(`s${String(at)}`, fold, 'k', snapshot);
  }
  expect(many.filter((fold, at) => small.snapshot(`s${String(at)}`, fold, 'k') !== undefined)).toHaveLength(
    SNAPSHOT_LIMIT,
  );
});

test('a fold written again without a page weighs what weighing it would say, whatever moved in its header', () => {
  const fold = emptyFold();
  const first = weighFold(undefined, fold, true);
  const held = { fold, ...first };
  fold.size = 123_456_789;
  fold.file = 'a-much-longer-file-name-than-before';
  fold.checkpoint = 'checkpoint-of-some-length';
  fold.launchesWhy = 'why not';
  fold.attributedWith = '["work",[],1]';
  expect(weighFold(held, fold, false).bytes).toBe(estimatedFoldBytes(fold));
});

test('a lane kept after a restart never carries the serial of one kept before it', () => {
  const lane = { spans: [], breakdown: [] } as never;
  const before = new LaneCache();
  const after = new LaneCache();
  before.set('a', 'key', lane);
  after.set('a', 'key', lane);
  expect(before.serial('a')).not.toBe(after.serial('a'));
  expect(new LaneCache().serial('a')).toBe('');
});

test('a Pack answer is whole only when every lane was read; a probe that cannot be answered leaves no tag', async () => {
  const r = rig();
  const answer = await r.pack.analyze('lead' as FerretId, () => true);
  expect(r.pack.whole(answer)).toBe(true);
  expect(r.pack.whole({ ...answer })).toBe(false);
  expect(await r.pack.tag('lead' as FerretId, () => true)).toBeDefined();
  r.inputs.probeFails = true;
  expect(await r.time.stamp('lead' as FerretId)).toBeUndefined();
  expect(await r.pack.tag('lead' as FerretId, () => true)).toBeUndefined();
});

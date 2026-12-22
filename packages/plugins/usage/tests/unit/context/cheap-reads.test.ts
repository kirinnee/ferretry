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
import type { FerretFold, FoldSnapshot } from '../../../daemon/lib/context/fold-state.ts';
import { rollByLogin, rollWindows } from '../../../daemon/lib/context/rolling.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { emptyTime, finishedTime, foldTime } from '../../../daemon/lib/time/fold.ts';
import { TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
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
function rig() {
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
  const ferrets: FerretSummary[] = NAMES.map(
    name =>
      ({
        id: name,
        name: `${name} name`,
        harness: 'claude-code',
        state: 'working',
        createdAt: new Date(T0).toISOString(),
        stateAt: new Date(T0).toISOString(),
        ...(name === 'lead' ? {} : { parent: 'lead' }),
      }) as unknown as FerretSummary,
  );
  const events = async (
    ferret: FerretId,
    options: ContextEventsOptions,
  ): Promise<Result<ContextEventPage, { code: string; message: string }>> => {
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
    rates: async () => CATALOG,
    nowMs: () => now,
    yieldToLoop: async () => undefined,
  };
  const store = new FrozenCache();
  const reads = new FoldReads({ ...deps, store, pageBytes: 100 });
  const context = new ContextAnalyzer({ ...deps, store }, reads);
  const time = new TimeAnalyzer({ ...deps, costs: reads, cache: new TimeFoldCache() });
  const pack = new TimePackAnalyzer({ ...deps, analyzer: time });
  return {
    reads,
    context,
    time,
    pack,
    ferrets,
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
    { analyze: (async () => ({ lanes: [{ status: 'partial' }] })) as never, tag: (async () => '"t3"') as never },
    { mayTouch: () => true },
  );
  expect((await pack(callOf('lead'))).headers.get('etag')).toBeUndefined();
});

/**
 * THE OLD CODE AND THE NEW, over random stories of one machine (append, helpers starting and ending, a stop, a relaunch on
 * another login, a file replaced or rewritten, a stall, a limit reached, prices that change, a forgotten fold, two reads at once,
 * two callers with different reach): the same answers byte for byte with the same clock, and a tag that never lies.
 *
 * `old/` is the code before the work, kept only while it was built. `FY_STORIES` sets how many stories (the default is small).
 */
import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { err, ok, type Result } from '@ferretry/std';
import { ContextAnalyzer } from '../../../daemon/lib/context/analyzer.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import type { LoginTimeline } from '../../../daemon/lib/context/fold-state.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { foldSpans } from '../../../daemon/lib/time/spans.ts';
import { foldSpans as oldFoldSpans } from '../../../old/daemon/lib/time/spans.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { ContextAnalyzer as OldContext } from '../../../old/daemon/lib/context/analyzer.ts';
import { MemoryFoldCache as OldCache } from '../../../old/daemon/lib/context/fold-cache.ts';
import { FoldReads as OldReads } from '../../../old/daemon/lib/context/fold-reads.ts';
import { TimeAnalyzer as OldTime } from '../../../old/daemon/lib/time/analyzer.ts';
import { TimeFoldCache as OldTimeCache } from '../../../old/daemon/lib/time/cache.ts';
import { TimePackAnalyzer as OldPack } from '../../../old/daemon/lib/time/pack.ts';
import { call, CATALOG, message, result, T0, turn, usage } from '../../support/context-fixtures.ts';

/** A small seeded generator: the same seed is the same story. */
const random = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Transcript {
  file: string;
  checkpoint: string;
  pages: ContextEvent[][];
  stalled: boolean;
}

/** One machine as an implementation sees it: every call it makes lands here, and the clock moves the same way for both. */
class World {
  now = T0 + 1_000_000_000;
  tick = 0;
  rates = CATALOG;
  readonly transcripts = new Map<string, Transcript>();
  readonly ferrets = new Map<string, FerretSummary>();
  readonly logins = new Map<string, LoginTimeline>();
  readonly handed = new Map<string, number>();
  seconds = 0;

  readonly events = async (
    ferret: FerretId,
    options: ContextEventsOptions,
  ): Promise<Result<ContextEventPage, { code: string; message: string }>> => {
    if (options.validateOnly !== true) this.now += this.tick;
    const transcript = this.transcripts.get(ferret);
    if (transcript === undefined) return err({ code: 'not_found', message: 'none' });
    if (
      (options.file !== undefined && options.file !== transcript.file) ||
      (options.checkpoint !== undefined && options.checkpoint !== transcript.checkpoint)
    )
      return err({ code: 'log_cursor_stale', message: 'moved' });
    const size = transcript.pages.length * 100;
    const from = options.from ?? 0;
    const page = transcript.pages[Math.floor(from / 100)];
    const end = options.validateOnly === true || page === undefined || transcript.stalled ? from : from + 100;
    return ok({
      v: 1,
      spendFromOffset: 0,
      file: transcript.file,
      checkpoint: transcript.checkpoint,
      from,
      end,
      size,
      events: end === from ? [] : (page ?? []),
    } as ContextEventPage);
  };
}

const summary = (id: string, parent: string | undefined, state: FerretSummary['state'], born: number): FerretSummary =>
  ({
    id,
    name: `${id} name`,
    harness: 'claude-code',
    createdAt: new Date(T0 + born * 1_000).toISOString(),
    stateAt: new Date(T0 + born * 1_000).toISOString(),
    state,
    ...(parent === undefined ? {} : { parent }),
  }) as unknown as FerretSummary;

type Impl = {
  readonly context: Pick<ContextAnalyzer, 'analyze'> & Partial<Pick<ContextAnalyzer, 'tag'>>;
  readonly pack: Pick<TimePackAnalyzer, 'analyze'> & Partial<Pick<TimePackAnalyzer, 'tag'>>;
  readonly reads: Pick<FoldReads, 'forget' | 'stamp'>;
};

function build(world: World, old: boolean): Impl {
  const get = async (ferret: FerretId) => world.ferrets.get(ferret);
  const list = async () => [...world.ferrets.values()];
  const rates = async () => world.rates;
  const clock = { nowMs: () => world.now, yieldToLoop: async () => undefined };
  const logins = async (ferret: FerretId) => world.logins.get(ferret);
  const deps = {
    events: world.events,
    get,
    list,
    rates,
    logins,
    resultBytes: async (ferret: FerretId) => world.handed.get(ferret),
    ...clock,
  };
  if (old) {
    const store = new OldCache();
    const reads = new OldReads({ ...deps, store, pageBytes: 100 } as never);
    const time = new OldTime({
      events: world.events,
      costs: reads,
      cache: new OldTimeCache(),
      get,
      list,
      rates,
      ...clock,
    } as never);
    return {
      context: new OldContext({ ...deps, store } as never, reads) as never,
      pack: new OldPack({
        analyzer: time,
        onInvalidated: l => reads.onInvalidated(l),
        get,
        list,
        rates,
        nowMs: clock.nowMs,
      } as never) as never,
      reads: reads as never,
    };
  }
  const store = new MemoryFoldCache();
  const reads = new FoldReads({ ...deps, store, pageBytes: 100 });
  const time = new TimeAnalyzer({
    events: world.events,
    costs: reads,
    cache: new TimeFoldCache(),
    get,
    list,
    rates,
    ...clock,
  });
  return {
    context: new ContextAnalyzer({ ...deps, store }, reads),
    pack: new TimePackAnalyzer({
      analyzer: time,
      onInvalidated: l => reads.onInvalidated(l),
      get,
      list,
      rates,
      nowMs: clock.nowMs,
    }),
    reads,
  };
}

/** What a ferret writes in one page: a person, a call, its result, a reply, the turn's end. */
function page(world: World, rand: () => number, id: string): ContextEvent[] {
  const s = (world.seconds += 3 + Math.floor(rand() * 60));
  const name = `${id}-${String(s)}`;
  const models = ['sonnet-x', 'opus-x', 'gpt-x', 'unpriced-x'];
  return [
    turn(s, 'started'),
    message(s, 'user', 100 + Math.floor(rand() * 500)),
    call(s + 1, `c-${name}`, rand() < 0.5 ? 'Bash' : 'Read', `/f/${String(Math.floor(rand() * 5))}`),
    result(s + 2 + Math.floor(rand() * 20), `c-${name}`, 200 + Math.floor(rand() * 5_000), rand() < 0.1),
    usage(s + 30, { messageId: `m-${name}`, model: models[Math.floor(rand() * models.length)] as string }),
    turn(s + 31, 'completed'),
  ];
}

const strip = (answer: unknown): string =>
  JSON.stringify(answer, (key, value: unknown) => (key === 'computedAt' ? undefined : value));
/** What a pack answer says apart from where the clock has taken a live lane. */
const atRest = (answer: { lanes: { live: boolean; ferret: string; status: string }[] } & object): string =>
  JSON.stringify({
    ...answer,
    computedAt: undefined,
    wallMs: undefined,
    lanes: (answer.lanes as { live: boolean; ferret: string; status: string }[]).map(lane =>
      lane.live ? { ferret: lane.ferret, status: lane.status, live: true } : lane,
    ),
  });

const sketch = (text: string): string => {
  try {
    const answer = JSON.parse(text) as {
      lanes?: {
        ferret: string;
        status: string;
        live: boolean;
        from: number | null;
        to: number | null;
        usdMicros: number | null;
      }[];
      members?: { id: string; status: string }[];
    };
    return JSON.stringify(
      answer.lanes?.map(lane => [lane.ferret, lane.status, lane.live, lane.from, lane.to, lane.usdMicros]) ??
        answer.members?.map(m => [m.id, m.status]),
    );
  } catch {
    return text.slice(0, 200);
  }
};
/** Says which story and step two answers parted at, and how, instead of two whole documents. */
const agree = (log: readonly string[], what: string, before: string, after: string): void => {
  if (before !== after)
    throw new Error(`${what} differ after ${log.join(' > ')}\nOLD ${sketch(before)}\nNEW ${sketch(after)}`);
};

/** A tag names one answer: what it said before is what it says now, or the two are shown where they part. */
const holds = (log: readonly string[], seen: Map<string, string>, key: string, said: string, why: string): void => {
  const before = seen.get(key);
  if (before !== undefined && before !== said) {
    let at = 0;
    while (before[at] === said[at]) at += 1;
    throw new Error(
      `one tag, two answers after ${log.join(' > ')}\nWHY ${why}\nSEEN ${seen.get(`why|${key}`) ?? ''}\nFIRST ${before.slice(Math.max(0, at - 200), at + 200)}\nNOW   ${said.slice(Math.max(0, at - 200), at + 200)}`,
    );
  }
  seen.set(key, said);
  seen.set(`why|${key}`, why);
};

const settled = async <T>(work: () => Promise<T>): Promise<string> =>
  await work().then(
    value => JSON.stringify(value),
    (error: unknown) => `refused: ${String((error as { code?: string }).code ?? error)}`,
  );

async function story(seed: number, digest: (line: string) => void): Promise<void> {
  const rand = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
  const worlds = [new World(), new World()] as const;
  const impls = [build(worlds[0], true), build(worlds[1], false)] as const;
  const both = (change: (world: World) => void): void => {
    for (const world of worlds) change(world);
  };
  const ids = ['lead'];
  const add = (id: string, parent: string | undefined): void => {
    ids.push(id);
    const seed2 = Math.floor(rand() * 1e9);
    both(world => {
      world.ferrets.set(id, summary(id, parent, 'working', world.seconds));
      world.transcripts.set(id, {
        file: `file-${id}`,
        checkpoint: `cp-${id}-0`,
        pages: [page(world, random(seed2), id)],
        stalled: false,
      });
    });
  };
  add('lead', undefined);
  const whyOf = async (): Promise<string> =>
    JSON.stringify([
      await Promise.all(ids.map(async id => await impls[1].reads.stamp(id as FerretId))),
      [...worlds[1].logins],
      [...worlds[1].transcripts].map(([id, t]) => [id, t.file, t.checkpoint, t.pages.length]),
    ]);
  const tags = new Map<string, string>();
  const rest = new Map<string, string>();
  const log: string[] = [`seed ${String(seed)}`];
  const steps = 8 + Math.floor(rand() * 14);
  for (let step = 0; step < steps; step += 1) {
    const id = pick(ids);
    const seed2 = Math.floor(rand() * 1e9);
    const op = Math.floor(rand() * 15);
    log.push(`${String(op)}:${id}`);
    if (op <= 3) both(world => world.transcripts.get(id)?.pages.push(page(world, random(seed2), id)));
    else if (op === 4 && ids.length < 6) add(`h${String(ids.length)}`, pick(ids));
    else if (op === 5)
      both(world => {
        const held = world.ferrets.get(id);
        if (held !== undefined)
          world.ferrets.set(id, {
            ...held,
            state: 'stopped',
            finishedAt: new Date(world.now).toISOString(),
            stateAt: new Date(world.now).toISOString(),
          } as unknown as FerretSummary);
      });
    else if (op === 6)
      both(world => {
        const was = world.logins.get(id);
        world.logins.set(id, {
          first: was?.first ?? 'work',
          moves: [...(was?.moves ?? []), { at: world.now, to: `login-${String(step)}` }],
          transcripts: (was?.transcripts ?? 1) + (seed2 % 2),
          launches: (was?.launches ?? 1) + 1,
        });
      });
    else if (op === 7)
      both(world => {
        const held = world.transcripts.get(id);
        if (held !== undefined) {
          held.file = `${held.file}+`;
          held.pages = [page(world, random(seed2), id)];
        }
      });
    else if (op === 8)
      both(world => {
        const held = world.transcripts.get(id);
        if (held !== undefined) {
          held.checkpoint = `${held.checkpoint}!`;
          held.pages = [page(world, random(seed2), id), page(world, random(seed2 + 1), id)];
        }
      });
    else if (op === 9)
      both(world => {
        const held = world.transcripts.get(id);
        if (held !== undefined) held.stalled = !held.stalled;
      });
    else if (op === 10) both(world => (world.tick = world.tick === 0 ? 15_000 : 0));
    else if (op === 11)
      both(world => {
        world.rates = world.rates === CATALOG ? CATALOG.map(rate => ({ ...rate, modelId: rate.modelId })) : CATALOG;
        if (seed2 % 2 === 0)
          world.rates = world.rates.map(rate =>
            rate.modelId === 'sonnet-x' ? { ...rate, rates: { ...rate.rates, input: rate.rates.input + seed2 } } : rate,
          );
      });
    else if (op === 12) for (const impl of impls) impl.reads.forget(id);
    else if (op === 13) both(world => world.handed.set(id, 1 + (seed2 % 9_000)));
    else both(world => (world.now += 60_000));
    // Every caller's reach: all of it, or without one ferret.
    const left = pick(ids);
    for (const reach of [(): boolean => true, (ferret: string): boolean => ferret !== left]) {
      for (const scope of ['pack', 'self'] as const) {
        // The tag is made BEFORE the answer, as the route makes it, and only a state at rest has one.
        const tag = await impls[1].context.tag?.('lead' as FerretId, scope, { fresh: false, mayRead: reach });
        const ask = async (impl: Impl): Promise<string> =>
          await settled(
            async () => await impl.context.analyze('lead' as FerretId, scope, { fresh: false, mayRead: reach }),
          );
        // Two reads at once on each: the second joins the first.
        const [before, after, againBefore, againAfter] = await Promise.all([
          ask(impls[0]),
          ask(impls[1]),
          ask(impls[0]),
          ask(impls[1]),
        ]);
        agree(log, `context ${scope}`, before, after);
        agree(log, `context ${scope} twice`, againBefore, againAfter);
        digest(before);
        // A tag rides only a whole answer (the route attaches none to a partial one), so only a whole one is held to it.
        if (tag !== undefined && (JSON.parse(after) as { partial?: unknown }).partial === null) {
          const key = `ctx|${scope}|${tag}`;
          const said = strip(JSON.parse(after));
          holds(log, tags, key, said, await whyOf());
        }
      }
      for (const breakdown of [false, true]) {
        const tag = await impls[1].pack.tag?.('lead' as FerretId, reach, { breakdown });
        const [before, after] = await Promise.all(
          impls.map(impl => settled(async () => await impl.pack.analyze('lead' as FerretId, reach, { breakdown }))),
        );
        agree(log, `pack ${String(breakdown)}`, String(before), String(after));
        digest(String(before));
        if (
          tag !== undefined &&
          !String(after).startsWith('refused') &&
          (JSON.parse(String(after)) as { lanes: { status: string }[] }).lanes.every(lane => lane.status === 'read')
        ) {
          const key = `pack|${String(breakdown)}|${tag}`;
          const said = atRest(JSON.parse(String(after)));
          holds(log, rest, key, said, await whyOf());
        }
      }
    }
  }
}

test('the old code and the new give the same answers over random stories, and a tag never names two answers', async () => {
  const total = Number(process.env.FY_STORIES ?? 12);
  const hash = createHash('sha256');
  for (let seed = 1; seed <= total; seed += 1) await story(seed, line => hash.update(line));
  console.log(`stories ${String(total)} digest ${hash.digest('hex').slice(0, 16)}`);
}, 3_000_000);

test('folding spans gives the same spans as before, over random timelines', () => {
  const rand = random(7);
  const golden = createHash('sha256');
  const kinds = ['model', 'command', 'build', 'idle', 'you', 'ci'] as const;
  for (let round = 0; round < 400; round += 1) {
    let at = 0;
    const spans = Array.from({ length: Math.floor(rand() * 4_000) }, () => {
      const kind = kinds[Math.floor(rand() * kinds.length)] as (typeof kinds)[number];
      const width = rand() < 0.3 ? 1_000 : 1 + Math.floor(rand() * 5_000);
      const span = {
        kind,
        waiting: kind === 'idle' || kind === 'you' || kind === 'ci',
        from: at,
        to: at + width,
        ...(rand() < 0.05 ? { failed: true as const } : {}),
      };
      at += width;
      return span;
    });
    const minWidth = rand() < 0.5 ? 0 : Math.floor(rand() * 3_000);
    const cap = 1 + Math.floor(rand() * 400);
    const keepLast = rand() < 0.5;
    const strict = rand() < 0.5;
    if (round < 40) golden.update(JSON.stringify(oldFoldSpans(spans, minWidth, cap, keepLast, strict)));
    expect(JSON.stringify(foldSpans(spans, minWidth, cap, keepLast, strict))).toBe(
      JSON.stringify(oldFoldSpans(spans, minWidth, cap, keepLast, strict)),
    );
  }
  console.log(`spans digest ${golden.digest('hex').slice(0, 16)}`);
});

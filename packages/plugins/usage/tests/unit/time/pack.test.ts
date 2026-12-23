import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { TimePackSchema } from '../../../contract/index.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { chooseLanes, LaneCache, TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { foldSpans, type Span } from '../../../daemon/lib/time/spans.ts';
import { timePackHandler } from '../../../daemon/routes/time.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

const iso = (seconds: number): string => new Date(T0 + seconds * 1_000).toISOString();

interface Member {
  id: string;
  parent?: string;
  born: number;
  state?: FerretSummary['state'];
  /** Seconds the helper's transcript runs for; it is a person, a reply, then a person at the end. */
  length?: number;
  done?: number;
  model?: string;
  size?: number;
  /** Bytes its file has grown by since it was first read. */
  grown?: number;
  /** Reading it fails (a file that cannot be read). */
  broken?: boolean;
  /** Its transcript does not exist yet (a new helper): the reader answers "not found". */
  absent?: boolean;
  /** Its transcript, when it is not the short default. */
  script?: ContextEvent[];
}

const summaryOf = (member: Member, stateAt = member.born + (member.length ?? 100)): FerretSummary =>
  ({
    id: member.id,
    name: member.id,
    harness: 'claude-code',
    createdAt: iso(member.born),
    stateAt: iso(stateAt),
    state: member.state ?? 'stopped',
    ...(member.parent === undefined ? {} : { parent: member.parent }),
    ...(member.done === undefined ? {} : { finishedAt: iso(member.done) }),
  }) as FerretSummary;

/** A pack of invented ferrets whose transcripts are one page each; every byte the reader hands out is counted. */
function rig(members: Member[], now = T0 + 10_000_000) {
  const stats = { calls: new Map<string, number>(), bytes: 0, probes: 0 };
  const listed = members.map(member => summaryOf(member));
  const read = async (ferret: string, options: { from?: number; validateOnly?: boolean } = {}) => {
    const member = members.find(each => each.id === ferret) as Member;
    if (member.broken === true) throw new Error('unreadable transcript');
    if (member.absent === true) return err({ code: 'not_found', message: 'no transcript' } as never);
    const events: ContextEvent[] =
      member.script ??
      new Scenario()
        .person(member.born)
        .reply(member.born + 2, member.model === undefined ? {} : { model: member.model })
        .person(member.born + (member.length ?? 100)).events;
    const end = (member.size ?? events.length * 100) + (member.grown ?? 0);
    const from = options.from ?? 0;
    if (options.validateOnly === true) {
      stats.probes += 1;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        checkpoint: 'c',
        from,
        end: from,
        size: end,
        events: [],
      } as ContextEventPage);
    }
    stats.calls.set(ferret, (stats.calls.get(ferret) ?? 0) + 1);
    const moved = from >= end ? 0 : Math.min(end - from, member.size === undefined ? end : 1 << 20);
    stats.bytes += moved;
    return ok({
      v: 1,
      spendFromOffset: 0,
      file: 'f',
      checkpoint: 'c',
      from,
      end: from + moved,
      size: end,
      events: from === 0 && moved > 0 && member.size === undefined ? events : [],
    } as ContextEventPage);
  };
  const clock = { nowMs: () => now, yieldToLoop: async () => undefined };
  const costs = new FoldReads({ events: read, store: new MemoryFoldCache(), ...clock, pageBytes: 1 << 20 });
  const timeCache = new TimeFoldCache();
  const analyzer = new TimeAnalyzer({
    events: read,
    costs,
    cache: timeCache,
    get: async id => listed.find(each => each.id === id),
    rates: async () => CATALOG,
    ...clock,
    list: async () => listed,
  });
  const pack = new TimePackAnalyzer({
    analyzer,
    onInvalidated: listener => costs.onInvalidated(listener),
    get: async id => listed.find(each => each.id === id),
    list: async () => listed,
    rates: async () => CATALOG,
    nowMs: clock.nowMs,
  });
  return { pack, analyzer, stats, listed, costs, timeCache };
}

const all = (): boolean => true;
const lead: Member = { id: 'lead', born: 0, length: 1_000 };

describe('the pack timeline', () => {
  test('puts each lane on the pack’s clock by its own first event, and its totals add up to its length', async () => {
    const { pack, analyzer } = rig([
      lead,
      { id: 'a', parent: 'lead', born: 60, length: 300, done: 360 },
      { id: 'b', parent: 'a', born: 120 },
    ]);
    const answer = await pack.analyze('lead' as FerretId, all, { breakdown: true });
    expect(TimePackSchema.parse(answer)).toEqual(answer);
    // asked for or not asked for: the lanes carry the sum only when it was
    expect((await pack.analyze('lead' as FerretId, all)).lanes.every(lane => lane.breakdown === undefined)).toBe(true);
    expect(answer.lanes.map(lane => [lane.ferret, lane.parent, lane.depth, lane.from])).toEqual([
      ['lead', undefined, 0, 0],
      ['a', 'lead', 1, 60_000],
      ['b', 'a', 2, 120_000],
    ] as never);
    for (const lane of answer.lanes) {
      expect(lane.totals.reduce((sum, row) => sum + row.ms, 0)).toBe((lane.to ?? 0) - (lane.from ?? 0));
      expect(lane.breakdown?.reduce((sum, row) => sum + row.ms, 0)).toBe((lane.to ?? 0) - (lane.from ?? 0));
    }
    expect(answer.wallMs).toBe(1_000_000);
    expect((await analyzer.analyze('lead' as FerretId, {})).helpers).toBe(2);
    expect(answer.handoffs).toEqual([
      { kind: 'started', from: 'lead', to: 'a', at: 60_000 },
      { kind: 'started', from: 'a', to: 'b', at: 120_000 },
      { kind: 'finished', from: 'a', to: 'lead', at: 360_000 },
    ] as never);
  });

  test('a helper that asks reads its own subtree only, and no count of anyone else', async () => {
    const { pack, listed } = rig([
      lead,
      { id: 'a', parent: 'lead', born: 60 },
      { id: 'b', parent: 'a', born: 120 },
      { id: 'c', parent: 'lead', born: 70 },
    ]);
    const mayTouch = (caller: FerretId, ferret: FerretId): boolean => ferret === caller || ferret === 'b';
    const call = {
      params: new Map([['ferretId', 'a']]),
      credential: { tokenClass: 'ferret', ferret: 'a' },
      request: { query: new Map<string, string[]>(), headers: new Headers() },
    } as never;
    const handler = timePackHandler(pack, { mayTouch });
    const body = JSON.parse(String(((await handler(call)) as { body: string }).body)) as {
      lanes: { ferret: string }[];
      lanesTotal: number;
    };
    expect(body.lanes.map(lane => lane.ferret)).toEqual(['a', 'b']);
    expect(body.lanesTotal).toBe(2);
    expect(listed.length).toBe(4);
    for (const target of ['lead', 'c'])
      await expect(
        handler({
          params: new Map([['ferretId', target]]),
          credential: { tokenClass: 'ferret', ferret: 'a' },
        } as never),
      ).rejects.toMatchObject({ status: 403 });
  });

  test('keeps the root, the live ones and the longest alive past 40, and always the parents of one it keeps', async () => {
    const members: Member[] = [
      { id: 'lead', born: 0, state: 'working' },
      { id: 'p', parent: 'lead', born: 10, length: 10 },
      { id: 'q', parent: 'p', born: 20, length: 90_000 },
      ...Array.from({ length: 45 }, (_, index) => ({
        id: `h${String(index)}`,
        parent: 'lead',
        born: 30 + index,
        length: 100,
      })),
      { id: 'live', parent: 'lead', born: 5_000, state: 'working' as const },
    ];
    const order = rig(members).listed;
    const shown = chooseLanes(order, T0 + 10_000_000, 40);
    expect(shown.size).toBe(40);
    for (const id of ['lead', 'live', 'p', 'q']) expect(shown.has(id)).toBe(true);
    const answer = await rig(members).pack.analyze('lead' as FerretId, all);
    expect(answer.lanes.length).toBe(40);
    expect(answer.lanesTotal).toBe(49);
    expect(answer.cut).toContain('lanes');
    const names = answer.lanes.map(lane => lane.ferret);
    expect(names.slice(0, 3)).toEqual(['lead', 'p', 'q'] as never);
    expect(answer.lanes[2]?.depth).toBe(2);
  });

  describe('a cost that could not be read', () => {
    /** A pack whose cost read answers as told: 'unreadable' (Context could not read it) or 'missing' (the prices could not be read). */
    function costRig(helpers: number) {
      const members: Member[] = [
        lead,
        { id: 'run', parent: 'lead', born: 10, length: 300, state: 'working' },
        ...Array.from({ length: helpers }, (_, i) => ({
          id: `h${String(i)}`,
          parent: 'lead',
          born: 20 + i,
          length: 300,
          done: 400,
        })),
      ];
      const { analyzer, listed } = rig(members);
      const clock = { at: T0 + 10_000_000 };
      const mode = { is: 'ok' as 'ok' | 'unreadable' | 'missing' };
      const tries = new Map<string, number>();
      const pack = new TimePackAnalyzer({
        analyzer: {
          gated: async work => await analyzer.gated(work),
          advance: async (ferret, budget) => await analyzer.advance(ferret, budget),
          fileState: async (ferret, from) => await analyzer.fileState(ferret, from),
          cost: async (ferret, budget) => {
            tries.set(ferret, (tries.get(ferret) ?? 0) + 1);
            if (mode.is === 'missing') return undefined;
            return mode.is === 'unreadable'
              ? { status: 'unreadable', note: undefined, fold: undefined as never }
              : await analyzer.cost(ferret, budget);
          },
        },
        get: async id => listed.find(each => each.id === id),
        list: async () => listed,
        rates: async () => CATALOG,
        nowMs: () => clock.at,
      });
      /** Looks again after `seconds`; the cells of the lanes that show a price. */
      const look = async (seconds: number) => {
        clock.at += seconds * 1_000;
        const answer = await pack.analyze('lead' as FerretId, all);
        return answer.lanes.filter(lane => typeof lane.usdMicros === 'number').map(lane => String(lane.ferret));
      };
      return { mode, tries, look, members };
    }

    test('once is not kept: a running and a stopped ferret show the number at the next look', async () => {
      const { mode, look } = costRig(1);
      mode.is = 'unreadable';
      expect(await look(0)).toEqual([]);
      mode.is = 'ok';
      expect((await look(5)).sort()).toEqual(['h0', 'lead', 'run']);
    });

    test('a new helper with no transcript yet is not paused: its cost shows at the next look once the file is there', async () => {
      const { look, members } = costRig(1);
      const helper = members.find(each => each.id === 'h0') as Member;
      helper.absent = true;
      for (const seconds of [0, 5, 5]) expect(await look(seconds)).not.toContain('h0');
      helper.absent = false;
      expect(await look(2)).toContain('h0');
    });

    test('never readable: tried at once, at the next look, then once a minute', async () => {
      const { mode, tries, look } = costRig(1);
      mode.is = 'unreadable';
      for (const seconds of [0, 5, 20, 30]) await look(seconds);
      expect(tries.get('h0')).toBe(2);
      await look(10);
      expect(tries.get('h0')).toBe(3);
    });

    test('prices that could not be read are never paused: a full pack of 40 is back at the next look', async () => {
      const { mode, tries, look } = costRig(38);
      mode.is = 'missing';
      for (const seconds of [0, 5, 5]) await look(seconds);
      expect(tries.get('h37')).toBe(3);
      mode.is = 'ok';
      expect(await look(5)).toHaveLength(40);
    });
  });

  test('THE TRAP: a second request reads nothing of 40 ended helpers, and one that was resumed is read again', async () => {
    const members: Member[] = [
      { id: 'lead', born: 0, length: 5_000 },
      ...Array.from({ length: 39 }, (_, index) => ({
        id: `h${String(index)}`,
        parent: 'lead',
        born: 10 + index,
        length: 200,
        done: 300 + index,
      })),
    ];
    const { pack, stats, listed, costs } = rig(members);
    const first = await pack.analyze('lead' as FerretId, all);
    expect(first.lanes.length).toBe(40);
    expect(stats.bytes).toBeGreaterThan(0);
    stats.bytes = 0;
    stats.calls.clear();
    expect(await pack.analyze('lead' as FerretId, all)).toEqual({ ...first, computedAt: expect.any(String) });
    expect([stats.bytes, stats.calls.size]).toEqual([0, 0]);
    // a probe folds nothing, and a Context recompute or a file that grew after the stop reads that one ferret again
    expect(stats.probes).toBe(40);
    members[3]!.grown = 100;
    costs.forget('h9');
    stats.calls.clear();
    await pack.analyze('lead' as FerretId, all);
    expect([...stats.calls.keys()].sort()).toEqual(['h2', 'h9']);
    // helper 7 runs again: its state moved, so only it is read once more
    stats.calls.clear();
    const at = listed.findIndex(each => each.id === 'h7');
    listed[at] = { ...(listed[at] as FerretSummary), state: 'working', stateAt: iso(9_000) } as FerretSummary;
    await pack.analyze('lead' as FerretId, all);
    expect([...stats.calls.keys()]).toEqual(['h7']);
  });

  test('THE TRAP for live ferrets: 40 idle ones are not read again, and one Time page keeps its fold while the pack is polled', async () => {
    const members: Member[] = [
      { id: 'lead', born: 0, length: 5_000, state: 'idle' },
      ...Array.from({ length: 39 }, (_, index) => ({
        id: `h${String(index)}`,
        parent: 'lead',
        born: 10 + index,
        length: 200,
        state: 'idle' as const,
      })),
    ];
    const { pack, analyzer, stats } = rig(members);
    await analyzer.analyze('h3' as FerretId, {});
    await pack.analyze('lead' as FerretId, all);
    stats.bytes = 0;
    await pack.analyze('lead' as FerretId, all);
    await analyzer.analyze('h3' as FerretId, {});
    expect(stats.bytes).toBe(0);
  });

  test('a lane is never more spans than its share, even when thousands alternate work and wait, and its totals stay exact', async () => {
    const script = new Scenario().person(0);
    for (let n = 0; n < 1_500; n += 1)
      script
        .call(n * 20 + 1, `c${String(n)}`, 'Bash', { command: 'sleep' })
        .result(n * 20 + 9, `c${String(n)}`)
        .person(n * 20 + 19);
    const answer = await rig([{ id: 'lead', born: 0, length: 30_000, script: script.events }]).pack.analyze(
      'lead' as FerretId,
      all,
      { breakdown: true },
    );
    const lane = answer.lanes[0];
    expect(lane?.spans.length).toBeLessThanOrEqual(300);
    expect(lane?.totals.reduce((sum, row) => sum + row.ms, 0)).toBe((lane?.to ?? 0) - (lane?.from ?? 0));
    // folding the drawn spans never touches the exact sum
    expect(lane?.breakdown?.reduce((sum, row) => sum + row.ms, 0)).toBe((lane?.to ?? 0) - (lane?.from ?? 0));
  });

  test('a live lane carries the running call in its exact sum, up to now', async () => {
    const script = new Scenario().person(0).reply(2).call(3, 'a', 'Read', { target: 'a.ts' }).events;
    const answer = await rig([{ id: 'lead', born: 0, length: 3, state: 'working', script }], T0 + 503_000).pack.analyze(
      'lead' as FerretId,
      all,
      { breakdown: true },
    );
    const lane = answer.lanes[0];
    expect(lane?.live).toBe(true);
    const cells = lane?.breakdown ?? [];
    expect(cells.find(cell => cell.target === 'a.ts')).toMatchObject({ ms: 500_000, count: 1 });
    expect(cells.reduce((sum, cell) => sum + cell.ms, 0)).toBe((lane?.to ?? 0) - (lane?.from ?? 0));
  });

  test('the lane cache counts the cells of a lane: one with very many cells pushes an older lane out', () => {
    const cache = new LaneCache();
    const lane = (cells: number) =>
      ({
        spans: [],
        breakdown: Array.from({ length: cells }, () => ({})),
      }) as never;
    cache.set('old', 'k', lane(0));
    expect(cache.get('old', 'k')).toBeDefined();
    // 15,000 cells are over the 8 MB the cache holds when a cell is counted at its real size (not at half of it)
    cache.set('big', 'k', lane(15_000));
    expect(cache.get('old', 'k')).toBeUndefined();
    expect(cache.get('big', 'k')).toBeDefined();
  });

  test('a lane keeps at most 32 named cells in the pack, the rest in one "other" per kind, and still adds up', async () => {
    const script = new Scenario().person(0);
    for (let n = 0; n < 150; n += 1)
      script
        .call(n * 10 + 1, `c${String(n)}`, 'Read', { target: `file-${String(n)}.ts` })
        .result(n * 10 + 1 + (n % 7) + 1, `c${String(n)}`)
        .reply(n * 10 + 9);
    const answer = await rig([{ id: 'lead', born: 0, length: 30_000, script: script.events }]).pack.analyze(
      'lead' as FerretId,
      all,
      { breakdown: true },
    );
    const cells = answer.lanes[0]?.breakdown ?? [];
    expect(cells.filter(cell => cell.tool !== undefined)).toHaveLength(32);
    expect(cells.some(cell => cell.other === true && cell.kind === 'command')).toBe(true);
    expect(cells.reduce((sum, cell) => sum + cell.ms, 0)).toBe(
      (answer.lanes[0]?.to ?? 0) - (answer.lanes[0]?.from ?? 0),
    );
    expect(cells.reduce((sum, cell) => sum + (cell.tool === 'Read' || cell.other === true ? cell.count : 0), 0)).toBe(
      150,
    );
  });

  test('one limit for the whole answer: the lead is read first, what the limit left out is unread, and the next request reads on', async () => {
    const huge = 300 * 1024 * 1024;
    const { pack, stats } = rig([
      { id: 'lead', born: 0, size: huge * 2 },
      { id: 'a', parent: 'lead', born: 60 },
      { id: 'b', parent: 'lead', born: 70 },
    ]);
    const answer = await pack.analyze('lead' as FerretId, all);
    expect(answer.lanes.map(lane => lane.status)).toEqual(['unread', 'unread', 'unread']);
    expect(answer.cut).toContain('time');
    expect(stats.calls.has('a')).toBe(false);
    expect(answer.note).toContain('Read so far: 0 of 3');
  });

  test('a ferret whose file cannot be read is an unreadable lane, and the others are still read', async () => {
    const { pack } = rig([
      lead,
      { id: 'a', parent: 'lead', born: 60, broken: true },
      { id: 'b', parent: 'lead', born: 70 },
    ]);
    const answer = await pack.analyze('lead' as FerretId, all);
    expect(answer.lanes.map(lane => [lane.ferret, lane.status, lane.spans.length > 0])).toEqual([
      ['lead', 'read', true],
      ['a', 'unreadable', false],
      ['b', 'read', true],
    ] as never);
    expect(answer.lanes[1]?.usdMicros).toBeNull();
  });

  test('the finished lanes kept are bounded: past 400 the oldest are read again and the newest are not', async () => {
    // 11 leads of 40 ferrets each: 440 lanes, more than the memory keeps.
    const members: Member[] = [];
    for (let l = 0; l < 11; l += 1) {
      members.push({ id: `l${String(l)}`, born: l * 10, length: 500 });
      for (let h = 1; h < 40; h += 1)
        members.push({ id: `l${String(l)}h${String(h)}`, parent: `l${String(l)}`, born: l * 10 + h, length: 50 });
    }
    const { pack, stats } = rig(members);
    for (let l = 0; l < 11; l += 1) await pack.analyze(`l${String(l)}` as FerretId, all);
    const before = [stats.calls.get('l0'), stats.calls.get('l10')];
    await pack.analyze('l0' as FerretId, all);
    await pack.analyze('l10' as FerretId, all);
    expect([(stats.calls.get('l0') as number) > (before[0] as number), stats.calls.get('l10')]).toEqual([
      true,
      before[1],
    ]);
  });

  test('a cost nobody can price is unknown, never 0, and a lane with a cost nobody asked about says why', async () => {
    const { pack } = rig([lead, { id: 'a', parent: 'lead', born: 60, model: 'mystery-model' }]);
    const answer = await pack.analyze('lead' as FerretId, all);
    expect(answer.lanes[1]).toMatchObject({ usdMicros: null, costWhy: expect.stringContaining('mystery-model') });
    expect(answer.lanes[0]?.usdMicros).toBeGreaterThan(0);
    expect(answer.cut).toContain('cost');
  });

  test('shares Time’s gate: two answers running, a third is told it is busy', async () => {
    const { pack, analyzer } = rig([lead]);
    const hold = new Promise<never>(() => undefined);
    void analyzer.gated(async () => await hold);
    void analyzer.gated(async () => await hold);
    await expect(pack.analyze('lead' as FerretId, all)).rejects.toMatchObject({ status: 429, code: 'time_busy' });
  });
});

describe('folding a span', () => {
  const span = (kind: Span['kind'], waiting: boolean, at: number, extra: Partial<Span> = {}): Span => ({
    kind,
    waiting,
    from: at,
    to: at + 1,
    ...extra,
  });

  test('keeps how many failures it holds, so the count on the page stays exact (TIME-JOINED-DROPS-FAILED)', () => {
    const spans = Array.from({ length: 40 }, (_, index) =>
      span(index % 2 === 0 ? 'build' : 'command', false, index, index % 5 === 0 ? { failed: true } : {}),
    );
    const folded = foldSpans(spans, 0, 4, false);
    expect(folded.reduce((sum, each) => sum + (each.failures ?? (each.failed === true ? 1 : 0)), 0)).toBe(8);
  });

  test('strictly never joins waiting with working, even past the cap', () => {
    const spans = [span('model', false, 0), span('idle', true, 1), span('model', false, 2), span('idle', true, 3)];
    expect(foldSpans(spans, 0, 1, false, true).map(each => each.waiting)).toEqual([false, true, false, true]);
  });
});

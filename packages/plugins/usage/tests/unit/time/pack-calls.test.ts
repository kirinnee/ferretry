import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage } from '@ferretry/plugin-conversation/contract';
import type { CallMeterApi, CallMeterRow, CallTreeStack, CallWord } from '@ferretry/plugin-terminals/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { recordRun } from '../../../daemon/lib/time/calls.ts';
import { emptyTime, foldTime } from '../../../daemon/lib/time/fold.ts';
import { message, turn, usage } from '../../support/context-fixtures.ts';
import { err, ok } from '@ferretry/std';
import { TimePackCallsSchema } from '../../../contract/index.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { emptyTreeSum, type TreeSum } from '../../../daemon/lib/time/calls-tree.ts';
import { NO_READINGS } from '../../../daemon/lib/time/calls-analyzer.ts';
import {
  SUM_CACHE_LIMITS,
  sumBytes,
  TimePackCallsAnalyzer,
  TreeSumCache,
} from '../../../daemon/lib/time/pack-calls.ts';
import { timePackCallsHandler } from '../../../daemon/routes/time.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

/** The reader's file token (22 hex characters); the meter keeps its first 16, the tail's source identity. */
const TOKEN = 'a1b2c3d4e5f60718293a4b';
const iso = (seconds: number): string => new Date(T0 + seconds * 1_000).toISOString();
const NOW = T0 + 10_000_000;

interface Member {
  id: string;
  parent?: string;
  born: number;
  state?: FerretSummary['state'];
  done?: number;
  /** What its one Bash run is (the command word decides its kind: "test" is a test run, "git" a git one). */
  command?: string;
  /** Bytes its file has grown by since it was first read. */
  grown?: number;
  size?: number;
  broken?: boolean;
  /** Its transcript is refused (the reader says not found). */
  refused?: boolean;
  /** Its transcript has no events yet. */
  empty?: boolean;
  /** The reader says a plugin it needs is off. */
  unavailable?: boolean;
}

const summaryOf = (member: Member): FerretSummary =>
  ({
    id: member.id,
    name: member.id,
    harness: 'claude-code',
    createdAt: iso(member.born),
    stateAt: iso(member.born + 700),
    state: member.state ?? 'stopped',
    ...(member.parent === undefined ? {} : { parent: member.parent }),
    ...(member.done === undefined ? {} : { finishedAt: iso(member.done) }),
  }) as FerretSummary;

const stack = (words: CallWord[], cpuMs: number, seenMs: number, selfMs: number): CallTreeStack => ({
  words,
  cpuMs,
  seenMs,
  selfMs,
  peakBytes: 1_000_000,
});
/** The meter's row for the ONE Bash run every ferret has: its call is the second event, so its offset is 200. */
const rowOf = (tree: CallTreeStack[]): CallMeterRow =>
  ({
    offset: 200,
    start: 0,
    end: 1,
    cpuMs: tree.reduce((sum, each) => sum + each.cpuMs, 0) + 5,
    peakBytes: 1_000_000,
    seenMs: 1,
    how: 'seen',
    why: null,
    tree,
    away: false,
  }) as CallMeterRow;

function rig(
  members: Member[],
  options: { rows?: Record<string, CallMeterRow[]>; noMeter?: boolean; slowAfter?: string; failMeter?: boolean } = {},
) {
  const stats = { calls: new Map<string, number>(), probes: 0, asked: [] as string[] };
  let skew = 0;
  const listed = members.map(summaryOf);
  const read = async (ferret: string, page: { from?: number; validateOnly?: boolean } = {}) => {
    const member = members.find(each => each.id === ferret) as Member;
    if (member.broken === true) throw new Error('unreadable transcript');
    if (member.unavailable === true) throw new ApiError(503, 'Conversation is off', 'plugin_unavailable');
    if (member.refused === true) return err({ code: 'not_found', message: 'no transcript' } as never);
    const events: ContextEvent[] =
      member.empty === true
        ? []
        : new Scenario()
            .person(member.born)
            .call(member.born + 1, 'c1', 'Bash', { command: member.command ?? 'test' })
            .result(member.born + 601, 'c1').events;
    const end = (member.size ?? events.length * 100) + (member.grown ?? 0);
    const from = page.from ?? 0;
    if (page.validateOnly === true) {
      stats.probes += 1;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: TOKEN,
        checkpoint: 'c',
        from,
        end: from,
        size: end,
        events: [],
      } as ContextEventPage);
    }
    stats.calls.set(ferret, (stats.calls.get(ferret) ?? 0) + 1);
    if (options.slowAfter === ferret) skew = 25_000; // this read takes longer than the pack's 20 s
    const moved = from >= end ? 0 : Math.min(end - from, member.size === undefined ? end : 1 << 20);
    return ok({
      v: 1,
      spendFromOffset: 0,
      file: TOKEN,
      checkpoint: 'c',
      from,
      end: from + moved,
      size: end,
      events: from === 0 && moved > 0 && member.size === undefined ? events : [],
    } as ContextEventPage);
  };
  const clock = { nowMs: () => NOW + skew, yieldToLoop: async () => undefined };
  const analyzer = new TimeAnalyzer({
    events: read,
    costs: new FoldReads({ events: read, store: new MemoryFoldCache(), ...clock, pageBytes: 1 << 20 }),
    cache: new TimeFoldCache(),
    get: async id => listed.find(each => each.id === id),
    rates: async () => CATALOG,
    ...clock,
    list: async () => listed,
  });
  const meter: CallMeterApi = {
    rows: async (ferret, identity) => {
      stats.asked.push(`${ferret}:${identity}`);
      if (options.failMeter === true) throw new Error('the meter is down');
      return identity === TOKEN.slice(0, 16) ? (options.rows?.[ferret] ?? []) : [];
    },
  };
  const packCalls = new TimePackCallsAnalyzer({
    analyzer,
    get: async id => listed.find(each => each.id === id),
    list: async () => listed,
    meter: () => (options.noMeter === true ? undefined : meter),
    nowMs: clock.nowMs,
    yieldToLoop: async () => undefined,
  });
  return { packCalls, stats, listed, reset: () => (skew = 0) };
}

const all = (): boolean => true;
const lead: Member = { id: 'lead', born: 0, done: 800 };
const ROWS = {
  lead: [
    rowOf([stack(['direnv', 'bash', 'nix', 'bun'], 4_000, 590_000, 500_000), stack(['direnv'], 10, 600_000, 5_000)]),
  ],
  a: [rowOf([stack(['direnv', 'bash', 'nix', 'bun'], 6_000, 300_000, 200_000), stack(['direnv'], 20, 310_000, 7_000)])],
  b: [rowOf([stack(['git'], 100, 2_000, 2_000)])],
};

describe('the command tree over a pack', () => {
  test('is the sum of every ferret’s tree, cut once, with the counts of what was read', async () => {
    const { packCalls, stats } = rig(
      [
        lead,
        { id: 'a', parent: 'lead', born: 60, done: 700 },
        { id: 'b', parent: 'a', born: 120, done: 750, command: 'git' },
      ],
      { rows: ROWS },
    );
    const answer = await packCalls.analyze('lead' as FerretId, all);
    expect(TimePackCallsSchema.parse(answer)).toEqual(answer);
    expect(answer.ferrets).toEqual({
      total: 3,
      shown: 3,
      read: 3,
      partial: 0,
      unread: 0,
      unreadable: 0,
      noReadings: 0,
    });
    expect(answer.meter).toEqual({ state: 'on' });
    expect(answer.live).toBe(false);
    expect(answer.note).toBeUndefined();
    const test = answer.tree.groups.find(group => group.group === 'test');
    expect(test).toMatchObject({ runs: 2, wallMs: 1_200_000, cpuMs: 4_015 + 6_025 });
    const bun = test?.nodes.find(node => node.words.join('>') === 'direnv>bash>nix>bun');
    expect(bun).toMatchObject({ cpuMs: 10_000, seenMs: 890_000, selfMs: 700_000, runs: 2 });
    expect(test?.alone.find(each => each.word === 'bun')?.ms).toBe(700_000);
    expect(answer.tree.groups.find(group => group.group === 'git')).toMatchObject({ runs: 1, wallMs: 600_000 });
    // the meter is asked once per ferret, with the tail's source identity
    expect(stats.asked.sort()).toEqual(['a', 'b', 'lead'].map(id => `${id}:${TOKEN.slice(0, 16)}`));
  });

  test('a ferret that asks gets its own subtree only: no sibling, no lead, no count of them, and the meter is never asked for them', async () => {
    const { packCalls, stats } = rig(
      [
        lead,
        { id: 'a', parent: 'lead', born: 60 },
        { id: 'b', parent: 'a', born: 120 },
        { id: 'c', parent: 'lead', born: 70 },
      ],
      { rows: ROWS },
    );
    const mayTouch = (caller: FerretId, ferret: FerretId): boolean => ferret === caller || ferret === 'b';
    const handler = timePackCallsHandler(packCalls, { mayTouch });
    const call = {
      params: new Map([['ferretId', 'a']]),
      credential: { tokenClass: 'ferret', ferret: 'a' },
      request: { query: new Map<string, string[]>(), headers: new Headers() },
    } as never;
    const body = JSON.parse(String(((await handler(call)) as { body: string }).body)) as {
      ferrets: { total: number; shown: number };
      tree: { groups: { runs: number }[] };
    };
    expect(body.ferrets).toMatchObject({ total: 2, shown: 2 });
    expect(body.tree.groups.reduce((sum, group) => sum + group.runs, 0)).toBe(2);
    expect(stats.asked.sort()).toEqual([`a:${TOKEN.slice(0, 16)}`, `b:${TOKEN.slice(0, 16)}`]);
    for (const target of ['lead', 'c'])
      await expect(
        handler({
          params: new Map([['ferretId', target]]),
          credential: { tokenClass: 'ferret', ferret: 'a' },
        } as never),
      ).rejects.toMatchObject({ status: 403 });
    await expect(packCalls.analyze('nobody' as FerretId, all)).rejects.toMatchObject({ status: 404 });
  });

  test('one limit for the whole answer: what it left out is counted and said, and the next request reads on', async () => {
    const { packCalls, stats, reset } = rig(
      [lead, { id: 'a', parent: 'lead', born: 60, done: 700 }, { id: 'b', parent: 'lead', born: 70, done: 750 }],
      { rows: ROWS, slowAfter: 'lead' },
    );
    const first = await packCalls.analyze('lead' as FerretId, all);
    expect(first.ferrets).toMatchObject({ total: 3, shown: 3, read: 1, unread: 2 });
    expect(first.note).toContain('Read so far: 1 of 3 ferrets.');
    expect(stats.calls.has('a')).toBe(false);
    expect(first.tree.groups[0]?.runs).toBe(1); // only the lead's run, never a guess for the others
    reset();
    const second = await packCalls.analyze('lead' as FerretId, all);
    expect(second.ferrets).toMatchObject({ read: 3, unread: 0 });
    expect(second.note).toBeUndefined();
    expect(second.tree.groups[0]?.runs).toBe(3);
  });

  test('a ferret that cannot be read is counted, the others are still read; no ferret with no readings is counted as read-with-numbers', async () => {
    const broken = rig(
      [lead, { id: 'a', parent: 'lead', born: 60, broken: true }, { id: 'b', parent: 'lead', born: 70 }],
      {
        rows: ROWS,
      },
    );
    const answer = await broken.packCalls.analyze('lead' as FerretId, all);
    expect(answer.ferrets).toMatchObject({ total: 3, read: 2, unreadable: 1 });
    // a meter that has no rows for a ferret that ran shell commands: no readings, and the pack says so
    const silent = rig([lead, { id: 'a', parent: 'lead', born: 60 }], { rows: {} });
    const none = await silent.packCalls.analyze('lead' as FerretId, all);
    expect(none.ferrets).toMatchObject({ read: 2, noReadings: 2 });
    expect(none.meter.state).toBe('off');
    expect(none.tree.groups).toEqual([]);
    expect(none.tree.unmeasured).toBe(2);
    // a daemon with no meter at all
    const nothing = await rig([lead], { noMeter: true }).packCalls.analyze('lead' as FerretId, all);
    expect(nothing.meter.state).toBe('off');
    expect(nothing.ferrets).toMatchObject({ total: 1, shown: 1, noReadings: 0 });
  });

  test('a stopped ferret is read once, and again when its file grew; a live one is read every time', async () => {
    const members: Member[] = [
      lead,
      { id: 'a', parent: 'lead', born: 60, done: 700 },
      { id: 'w', parent: 'lead', born: 70, state: 'working' },
    ];
    const { packCalls, stats } = rig(members, { rows: ROWS });
    const first = await packCalls.analyze('lead' as FerretId, all);
    expect(first.live).toBe(true);
    expect([...stats.calls.entries()].sort()).toEqual([
      ['a', 1],
      ['lead', 1],
      ['w', 1],
    ]);
    stats.calls.clear();
    await packCalls.analyze('lead' as FerretId, all);
    expect([...stats.calls.keys()]).toEqual(['w']); // the stopped ones came from memory, after a probe that folds nothing
    expect(stats.probes).toBeGreaterThan(0);
    stats.calls.clear();
    (members[1] as Member).grown = 100;
    await packCalls.analyze('lead' as FerretId, all);
    expect([...stats.calls.keys()].sort()).toEqual(['a', 'w']);
  });

  test('a ferret that stopped a moment ago is not kept: the meter may still be handing out late readings', async () => {
    const justNow: Member = { id: 'a', parent: 'lead', born: 60, done: (NOW - T0) / 1_000 - 10 };
    const { packCalls, stats } = rig([lead, justNow], { rows: ROWS });
    await packCalls.analyze('lead' as FerretId, all);
    stats.calls.clear();
    await packCalls.analyze('lead' as FerretId, all);
    expect([...stats.calls.keys()]).toEqual(['a']);
  });

  test('a pack of more than 40 ferrets answers for 40 and says so', async () => {
    const members: Member[] = [
      lead,
      ...Array.from({ length: 45 }, (_, at) => ({
        id: `h${String(at)}`,
        parent: 'lead',
        born: 10 + at,
        done: 700 + at,
      })),
    ];
    const answer = await rig(members, { rows: {} }).packCalls.analyze('lead' as FerretId, all);
    expect(answer.ferrets).toMatchObject({ total: 46, shown: 40, read: 40 });
    expect(answer.note).toContain('Showing 40 of 46 ferrets');
  });
});

describe('old ferrets with no readings, a meter that fails, and no meter at all', () => {
  const old = (count: number): Member[] => [
    lead,
    ...Array.from({ length: count - 1 }, (_, at) => ({
      id: `h${String(at)}`,
      parent: 'lead',
      born: 10 + at,
      done: 700 + at,
    })),
  ];
  const reads = (stats: { calls: Map<string, number> }): number =>
    [...stats.calls.values()].reduce((sum, each) => sum + each, 0);

  test('40 old ferrets the meter has nothing for are read once: two asks are 40 reads, not 80, and the meter is asked both times', async () => {
    const { packCalls, stats } = rig(old(40), { rows: {} });
    const first = await packCalls.analyze('lead' as FerretId, all);
    expect(first.ferrets).toMatchObject({ shown: 40, read: 40, noReadings: 40 });
    expect(reads(stats)).toBe(40);
    const second = await packCalls.analyze('lead' as FerretId, all);
    expect(reads(stats)).toBe(40); // no transcript was read again
    expect(stats.asked.length).toBe(80); // only the meter was asked again, and the file probed
    expect(second.ferrets).toEqual(first.ferrets);
    expect(second.meter).toEqual(first.meter);
    expect(second.tree).toEqual(first.tree);
  });

  test('a meter that has rows later is seen: that ferret is read again and now has a tree', async () => {
    const rows: Record<string, CallMeterRow[]> = {};
    const { packCalls, stats } = rig(old(3), { rows });
    const first = await packCalls.analyze('lead' as FerretId, all);
    expect(first.tree.groups).toEqual([]);
    rows.h0 = ROWS.a;
    const second = await packCalls.analyze('lead' as FerretId, all);
    expect(stats.calls.get('h0')).toBe(2);
    expect(stats.calls.get('h1')).toBe(1);
    expect(second.ferrets).toMatchObject({ read: 3, noReadings: 2 });
    expect(second.meter).toEqual({ state: 'on' });
    expect(second.tree.groups[0]).toMatchObject({ group: 'test', runs: 1 });
  });

  test('a meter that fails is not an answer: nothing is kept, and the next ask reads again', async () => {
    const { packCalls, stats } = rig(old(3), { failMeter: true });
    const first = await packCalls.analyze('lead' as FerretId, all);
    expect(first.meter.state).toBe('off');
    expect(first.ferrets.noReadings).toBe(0); // the meter failed: that is not "no readings", and the page says the meter's own words
    expect(first.meter.why).not.toBe(NO_READINGS);
    await packCalls.analyze('lead' as FerretId, all);
    expect(reads(stats)).toBe(6);
  });

  test('a kept ferret with no readings whose meter now fails is still the kept one', async () => {
    const options = { rows: {} as Record<string, CallMeterRow[]>, failMeter: false };
    const { packCalls, stats } = rig(old(2), options);
    await packCalls.analyze('lead' as FerretId, all);
    options.failMeter = true;
    const second = await packCalls.analyze('lead' as FerretId, all);
    expect(reads(stats)).toBe(2);
    expect(second.ferrets).toMatchObject({ read: 2, noReadings: 2 });
  });

  test('a daemon with no meter answers at once, with the reason, and reads no transcript at all', async () => {
    const { packCalls, stats } = rig(old(5), { noMeter: true });
    const answer = await packCalls.analyze('lead' as FerretId, all);
    expect(TimePackCallsSchema.parse(answer)).toEqual(answer);
    expect(reads(stats)).toBe(0);
    expect(stats.probes).toBe(0);
    expect(answer.meter.state).toBe('off');
    expect(answer.meter.why).toContain('no call meter');
    expect(answer.tree).toEqual({ groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 });
    expect(answer.ferrets).toEqual({
      total: 5,
      shown: 5,
      read: 0,
      partial: 0,
      unread: 0,
      unreadable: 0,
      noReadings: 0,
    });
    // and over the pack's limit it still says how many it left out
    const many = await rig(old(45), { noMeter: true }).packCalls.analyze('lead' as FerretId, all);
    expect(many.ferrets).toMatchObject({ total: 45, shown: 40 });
    expect(many.note).toContain('Showing 40 of 45 ferrets');
  });

  test('a transcript that is refused is unreadable, one with no events has no tree, and a plugin that is off is the answer', async () => {
    const answer = await rig(
      [lead, { id: 'a', parent: 'lead', born: 60, refused: true }, { id: 'b', parent: 'lead', born: 70, empty: true }],
      { rows: ROWS },
    ).packCalls.analyze('lead' as FerretId, all);
    expect(answer.ferrets).toMatchObject({ total: 3, read: 2, unreadable: 1 });
    expect(answer.tree.groups[0]).toMatchObject({ runs: 1 });
    await expect(
      rig([lead, { id: 'a', parent: 'lead', born: 60, unavailable: true }], { rows: ROWS }).packCalls.analyze(
        'lead' as FerretId,
        all,
      ),
    ).rejects.toMatchObject({ code: 'plugin_unavailable' });
  });
});

describe('the memory of finished ferrets', () => {
  const sumWith = (stacks: number): TreeSum => {
    const nodes = new Map<
      string,
      { words: readonly CallWord[]; cpuMs: number; seenMs: number; selfMs: number; peak: number | null; runs: number }
    >();
    for (let at = 0; at < stacks; at += 1)
      nodes.set(`n${String(at)}`, { words: ['bash'], cpuMs: 1, seenMs: 1, selfMs: 1, peak: null, runs: 1 });
    return {
      ...emptyTreeSum(),
      groups: new Map([['test', { runs: 1, wallMs: 1, cpuMs: 1, away: 0, alone: new Map(), nodes }]]) as never,
    };
  };
  const keep = (cache: TreeSumCache, ferret: string, sum: TreeSum): void =>
    cache.set(ferret, {
      key: 'k',
      sum,
      file: 'f',
      size: 1,
      checkpoint: undefined,
      noReadings: false,
      identity: undefined,
    });

  test('holds at most 16 MB, the least recently asked for goes first, and one that alone would not fit is never kept', () => {
    const cache = new TreeSumCache();
    const each = sumWith(1_000);
    const fits = Math.floor(SUM_CACHE_LIMITS.bytes / sumBytes(each));
    expect(fits).toBeGreaterThan(5);
    for (let at = 0; at < fits; at += 1) keep(cache, `f${String(at)}`, each);
    expect(cache.get('f0', 'k')).toBeDefined(); // asked for: now the newest
    keep(cache, 'extra', each);
    expect(cache.get('f1', 'k')).toBeUndefined(); // the oldest unasked one went
    expect(cache.get('f0', 'k')).toBeDefined();
    expect(cache.get('extra', 'k')).toBeDefined();
    expect(cache.get('extra', 'other key')).toBeUndefined(); // a key that changed finds nothing
    keep(cache, 'huge', sumWith(Math.ceil(SUM_CACHE_LIMITS.bytes / 100))); // more than the limit whatever the limit is
    expect(cache.get('huge', 'k')).toBeUndefined();
    cache.delete('extra');
    cache.delete('nobody');
    expect(cache.get('extra', 'k')).toBeUndefined();
    // replacing a ferret's entry gives its bytes back
    for (let at = 0; at < 200; at += 1) keep(cache, 'same', each);
    expect(cache.get('f0', 'k')).toBeDefined();
  });
});

describe('a run that ends while the meter is asked', () => {
  test('is not counted in the answer being given (the fold is shared with the next ask)', async () => {
    const fold = emptyTime();
    foldTime(fold, [turn(0, 'started'), message(1, 'user', 50), usage(3)]);
    fold.file = 'a1b2c3d4e5f60718293a4b';
    const gate = Promise.withResolvers<void>();
    const listed = [summaryOf({ id: 'a', born: 0, done: 800 })];
    const packCalls = new TimePackCallsAnalyzer({
      analyzer: {
        gated: async (work: () => Promise<unknown>) => await work(),
        advance: async () => ({ fold, status: 'read', note: undefined }),
        fileState: async () => undefined,
      } as never,
      get: async id => listed.find(each => each.id === id),
      list: async () => listed,
      meter: () => ({ rows: async () => await gate.promise.then(() => []) }) as never,
      nowMs: () => NOW,
      yieldToLoop: async () => undefined,
    });
    const asked = packCalls.analyze('a' as FerretId, () => true);
    await new Promise(resolve => setImmediate(resolve));
    recordRun(fold.runs, { tool: 'Bash', group: 'tool', from: 0, ms: 50, failed: false, offset: 0, waiting: false });
    gate.resolve();
    const answer = await asked;
    expect(answer.tree.groups).toEqual([]);
    expect(answer.tree.unmeasured).toBe(0);
  });
});

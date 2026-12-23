import { describe, expect, test } from 'bun:test';
import type { TimeKind } from '../../../contract/index.ts';
import { LaneCache, TimePackAnalyzer } from '../../../daemon/lib/time/pack.ts';
import { emptyTime, foldState, foldTime } from '../../../daemon/lib/time/fold.ts';
import { foldLane, newestOf, refoldLane, replayEnd, type Span } from '../../../daemon/lib/time/spans.ts';
import { root, script, seeded, stack, type Member } from '../../support/pack-stories.ts';
import { T0 } from '../../support/context-fixtures.ts';

const KINDS = ['model', 'command', 'build', 'ci', 'sleep', 'you', 'idle', 'none'] as TimeKind[];
const WAITING = new Set<string>(['ci', 'sleep', 'you', 'idle', 'none']);

/** Contiguous spans of every kind, many thin and a few very long. */
function spansOf(random: () => number, length: number): Span[] {
  let at = 1_700_000_000_000;
  return Array.from({ length }, () => {
    const kind = KINDS[Math.floor(random() * KINDS.length)] as TimeKind;
    const roll = random();
    const ms =
      roll < 0.5
        ? 1 + Math.floor(random() * 50)
        : roll < 0.9
          ? 1 + Math.floor(random() * 5_000)
          : 1 + Math.floor(random() * 3_000_000);
    const span: Span = {
      kind,
      waiting: WAITING.has(kind),
      from: at,
      to: at + ms,
      ...(random() < 0.05 ? { failed: true as const } : {}),
    };
    at += ms;
    return span;
  });
}

describe('a lane folded again from the rounds it was folded with', () => {
  test('is the lane folded from every span, or says it cannot be', () => {
    const random = seeded(77);
    let replayed = 0;
    let refused = 0;
    for (let n = 0; n < 150; n += 1) {
      const spans = spansOf(random, n % 9 === 0 ? 5_500 : 20 + Math.floor(random() * 1_200));
      const cap = [2, 40, 75, 176, 300][n % 5] as number;
      const kept = foldLane(spans, cap) as NonNullable<ReturnType<typeof foldLane>>;
      const end = spans.at(-1) as Span;
      // the newest span grows by nothing, a ms, a second, ten minutes, a day; shrinks (a clock that went back); or is another kind
      const width = end.to - end.from;
      const nexts: Span[] = [0, 1, 1_000, 600_000, 86_400_000, -1, -Math.floor(width / 2), 1 - width].map(grow => ({
        ...end,
        to: Math.max(end.from + 1, end.to + grow),
      }));
      nexts.push({ ...end, kind: end.kind === 'model' ? 'idle' : 'model', waiting: !end.waiting });
      for (const next of nexts) {
        const input = [...spans.slice(0, -1), next];
        const again = refoldLane(kept, newestOf(input));
        if (again === undefined) refused += 1;
        else {
          replayed += 1;
          expect(JSON.stringify(again.spans)).toBe(JSON.stringify(foldLane(input, cap)?.spans));
          // and again from the same rounds, the newest span a little longer
          const later = [...input.slice(0, -1), { ...next, to: next.to + 1_000 }];
          const twice = refoldLane(again, newestOf(later));
          if (twice !== undefined)
            expect(JSON.stringify(twice.spans)).toBe(JSON.stringify(foldLane(later, cap)?.spans));
        }
      }
    }
    // both ways are walked: it replays where the order holds, and folds again where it would not
    expect(replayed).toBeGreaterThan(400);
    expect(refused).toBeGreaterThan(30);
  });
});

test('a pair that was no candidate and is one now (waiting next to working) is folded again, never replayed', () => {
  const working: Span = { kind: 'model', waiting: false, from: 0, to: 10 };
  const waiting: Span = { kind: 'idle', waiting: true, from: 10, to: 20 };
  const kept = foldLane([working, waiting], 1) as NonNullable<ReturnType<typeof foldLane>>;
  // the strict round could not join a working span with a waiting one; with the end working it would
  expect(replayEnd(kept.strict, true, { ...waiting, kind: 'model', waiting: false })).toBeUndefined();
  expect(replayEnd(kept.strict, true, { ...waiting, to: 30 })).toBeDefined();
});

describe('the pack folds a running ferret that did not move zero times', () => {
  const world = (): { members: Member[]; clock: { now: number } } => {
    const events = script(seeded(5), 0, 3_000);
    const members: Member[] = [
      { id: 'lead', born: 0, events, visible: events.length - 40, state: 'working', stateAt: 10 },
    ];
    return { members, clock: { now: T0 + 400_000_000 } };
  };

  test('and a moved one, a state that changed, a forgotten fold or a restart exactly once each; every answer is the answer of a pack that kept nothing', async () => {
    const { members, clock } = world();
    const { pack, costs } = stack(TimePackAnalyzer, members, clock);
    const lead = members[0] as Member;
    const look = async (): Promise<number> => {
      const answer = await pack.analyze(root, () => true);
      const fresh = stack(TimePackAnalyzer, members, clock).pack;
      expect(JSON.stringify(answer)).toBe(JSON.stringify(await fresh.analyze(root, () => true)));
      return pack.folded;
    };
    expect(await look()).toBe(1);
    for (const move of [0, 1, 1_000, 600_000, -2_000]) {
      clock.now += move;
      expect(await look()).toBe(1);
    }
    lead.visible += 3;
    expect(await look()).toBe(2);
    costs.forget('lead');
    expect(await look()).toBe(3);
    lead.state = 'idle';
    lead.stateAt += 1;
    expect(await look()).toBe(4);
    expect(await look()).toBe(4);
    const restarted = stack(TimePackAnalyzer, members, clock).pack;
    await restarted.analyze(root, () => true);
    expect(restarted.folded).toBe(1);
  });

  test('a pack of many running ferrets, each lane shown in fewer pieces than it keeps, folds none of them again when the clock moves or the pack gets smaller or bigger', async () => {
    const random = seeded(9);
    const members: Member[] = Array.from({ length: 20 }, (_, n) => {
      const events = script(random, 0, 4_000);
      return {
        id: n === 0 ? 'lead' : `child${String(n)}`,
        ...(n === 0 ? {} : { parent: 'lead' }),
        born: 0,
        events,
        visible: events.length - 40,
        state: 'working',
        stateAt: 10,
      } as Member;
    });
    const clock = { now: T0 + 10_000_000_000 };
    const { pack } = stack(TimePackAnalyzer, members, clock);
    const look = async (): Promise<number> => {
      const answer = await pack.analyze(root, () => true);
      const fresh = stack(TimePackAnalyzer, members, clock).pack;
      expect(JSON.stringify(answer)).toBe(JSON.stringify(await fresh.analyze(root, () => true)));
      return pack.folded;
    };
    const first = await look();
    expect(first).toBeGreaterThan(0);
    for (const move of [1, 1_000, 600_000, 86_400_000, -2_000]) {
      clock.now += move;
      expect(await look()).toBe(first);
    }
    // the same ferrets in a smaller pack (each lane shown in more pieces), and in the big one again
    const all = [...members];
    members.length = 12;
    clock.now += 1_000;
    expect(await look()).toBe(first);
    members.push(...all.slice(12));
    clock.now += 1_000;
    expect(await look()).toBe(first);
  });
});

describe('what a kept lane was made from', () => {
  test('the state of a fold changes when events are folded into it and when it is another fold, and not otherwise', () => {
    const fold = emptyTime();
    const before = foldState(fold);
    expect(foldState(fold)).toBe(before);
    foldTime(fold, []);
    expect(foldState(fold)).toBe(before);
    foldTime(fold, script(seeded(2), 0, 5));
    expect(foldState(fold)).not.toBe(before);
    expect(foldState(emptyTime())).not.toBe(foldState(fold));
  });

  test('is used only under the key and the state it was made from', () => {
    const cache = new LaneCache();
    cache.remember('f', {
      key: 'k',
      state: 1,
      lane: foldLane([{ kind: 'model', waiting: false, from: 0, to: 1 }], 1),
      shown: undefined,
      bytes: 10,
    } as never);
    expect(cache.memo('f', 'k', 1)).toBeDefined();
    expect(cache.memo('f', 'k', 2)).toBeUndefined();
    expect(cache.memo('f', 'other', 1)).toBeUndefined();
  });
});

describe('what the lane cache keeps for a running lane', () => {
  const memo = (bytes: number) =>
    ({
      key: 'k',
      state: 1,
      lane: foldLane([{ kind: 'model', waiting: false, from: 0, to: 1 }], 1),
      shown: undefined,
      bytes,
    }) as never;
  const MiB = 1024 * 1024;

  test('counts in the cache bytes, goes first when room is needed, and goes with the lane', () => {
    const cache = new LaneCache();
    for (let n = 0; n < 10; n += 1) cache.remember(`m${String(n)}`, memo(MiB));
    expect(cache.memo('m0', 'k', 1)).toBeUndefined();
    expect(cache.memo('m9', 'k', 1)).toBeDefined();
    cache.delete('m9');
    expect(cache.memo('m9', 'k', 1)).toBeUndefined();
    // a stopped ferret's lane pushes the running ones out before any lane
    const lane = { spans: new Array(66_000).fill(null), breakdown: [] } as never;
    cache.set('stopped', 'k', lane);
    expect(cache.memo('m8', 'k', 1)).toBeUndefined();
    expect(cache.get('stopped', 'k')).toBeDefined();
  });
});

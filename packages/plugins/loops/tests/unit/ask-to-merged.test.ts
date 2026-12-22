import { describe, expect, test } from 'bun:test';
import type { TaskEvent } from '@ferretry/plugin-board/contract';
import { type Facts, buildView } from '../../app/features/ask-to-merged/model.ts';
import { assignedSpans, replayLanes } from '../../app/features/ask-to-merged/lanes.ts';
import { sharesOf } from '../../app/features/ask-to-merged/format.ts';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const H = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const base = { actor: { kind: 'owner' } } as const;
const ev = (seq: number, at: number, rest: Record<string, unknown>): TaskEvent =>
  ({ seq, at: iso(at), ...base, ...rest }) as unknown as TaskEvent;
const created = (at = T0) => ev(1, at, { type: 'created', laneId: 'new' });
const staged = (seq: number, at: number, to: string) =>
  ev(seq, at, { type: 'staged', from: null, to, reason: null, lane: 'new' });
const assigned = (seq: number, at: number, to: string | null, from: string | null = null) =>
  ev(seq, at, { type: 'assigned', from, to });

/** A small seeded generator, so a failure names its seed. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const lanesOf = (segments: ReturnType<typeof replayLanes>) => segments.map(s => [s.lane, s.to - s.from]);

describe('the lane replay', () => {
  test('a ferret splits Ready from Doing, and a task moved back, parked and taken up again keeps adding up', () => {
    const events = [
      created(),
      staged(2, T0 + H, 'work'),
      assigned(3, T0 + 2 * H, 'f1'),
      staged(4, T0 + 3 * H, 'built'),
      staged(5, T0 + 4 * H, 'work'), // moved back
      staged(6, T0 + 5 * H, 'parked'),
      staged(7, T0 + 6 * H, 'work'), // taken up again, f1 still holds it
    ];
    const segments = replayLanes(events, { start: T0, end: T0 + 8 * H });
    expect(lanesOf(segments)).toEqual([
      ['new', H],
      ['ready', H],
      ['doing', H],
      ['built', H],
      ['doing', H],
      ['parked', H],
      ['doing', 2 * H],
    ]);
  });

  test('for any order of events, equal instants and a cut-off history, the stretches add up to the task age', () => {
    const lanes = ['new', 'discovery', 'spec', 'ready', 'doing', 'built', 'done', 'parked'];
    const stages = ['triage', 'discovery', 'spec', 'work', 'built', 'done', 'parked', 'stalled'];
    for (let seed = 1; seed <= 60; seed++) {
      const next = seeded(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)] as T;
      let at = T0;
      const events: TaskEvent[] = [created()];
      for (let seq = 2; seq < 2 + Math.floor(next() * 14); seq++) {
        at += next() < 0.3 ? 0 : Math.floor(next() * 5 * H);
        const kind = Math.floor(next() * 4);
        events.push(
          kind === 0
            ? staged(seq, at, pick(stages))
            : kind === 1
              ? assigned(seq, at, next() < 0.3 ? null : 'f1')
              : kind === 2
                ? ev(seq, at, { type: 'refiled', toLane: pick(lanes) })
                : ev(seq, at, { type: 'triaged', lane: pick(lanes) }),
        );
      }
      const shuffled = [...events].sort(() => next() - 0.5);
      const end = at + Math.floor(next() * 3 * H);
      const cut = shuffled.filter(event => event.type !== 'created');
      for (const given of [shuffled, cut]) {
        const segments = replayLanes(given, { start: T0, end });
        expect(
          segments.reduce((sum, s) => sum + (s.to - s.from), 0),
          `seed ${String(seed)}`,
        ).toBe(end - T0);
        segments.forEach((s, i) => {
          expect(s.to).toBeGreaterThan(s.from);
          expect(s.from).toBe(i === 0 ? T0 : (segments[i - 1]?.to as number));
        });
      }
    }
  });

  test('who held the task is cut to each assignment', () => {
    const spans = assignedSpans([
      created(),
      assigned(2, T0 + H, 'a'),
      assigned(3, T0 + 2 * H, 'b', 'a'),
      assigned(4, T0 + 3 * H, null, 'b'),
    ]);
    expect(spans).toEqual([
      { ferret: 'a', from: T0 + H, to: T0 + 2 * H },
      { ferret: 'b', from: T0 + 2 * H, to: T0 + 3 * H },
    ]);
  });
});

const ok = <T>(value: T) => ({ state: 'ok', value }) as const;
const facts = (over: Partial<Facts> = {}): Facts => ({
  now: T0 + 40 * H,
  createdAt: T0,
  history: ok({
    complete: true,
    events: [created(), staged(2, T0 + H, 'work'), assigned(3, T0 + 2 * H, 'f1'), staged(4, T0 + 6 * H, 'built')],
  }),
  ferrets: ok([{ id: 'f1', name: 'ada', endedAt: T0 + 5 * H }]),
  prs: [{ number: 7, openedAt: T0 + 6 * H, mergedAt: T0 + 28 * H, state: 'merged' }],
  ci: ok([{ name: 'unit', from: T0 + 7 * H, to: T0 + 8 * H, failed: true }]),
  rounds: ok([{ key: 'round:1', label: 'Round 1', from: T0 + 9 * H, to: T0 + 12 * H }]),
  asks: ok([{ key: 'ask:^A1', label: 'Plan ok?', from: T0 + H, to: T0 + 2.5 * H }]),
  ...over,
});
const names = (view: ReturnType<typeof buildView>) => view.lanes.map(lane => lane.key);

describe('the section view', () => {
  test('says the whole time, the longest lane, shares that add to 100, and the three longest waits', () => {
    const view = buildView(facts());
    expect(view.headline).toBe('1 day 4 h from task to merged. Longest: 22 h in Built.');
    expect(view.rows.reduce((sum, row) => sum + row.share, 0)).toBe(100);
    expect(view.rows.reduce((sum, row) => sum + row.ms, 0)).toBe(28 * H);
    expect(view.rows.find(row => row.key === 'doing')?.striped).toBe(false);
    expect(view.rows.find(row => row.key === 'built')?.striped).toBe(true);
    expect(names(view)).toEqual(['stage', 'ferrets', 'pr', 'ci', 'rounds', 'asks']);
    expect(view.waits.map(wait => wait.title)).toEqual(['Built', 'Round 1', 'Plan ok?']);
    expect(view.missing).toContain('CI shows the last version only. Earlier runs are not kept.');
  });

  test('a ferret bar is cut to the time it held this task and to the time it lived; an open task says so', () => {
    const view = buildView(facts({ prs: [{ number: 7, openedAt: T0 + 6 * H, mergedAt: null, state: 'open' }] }));
    const ferret = view.lanes.find(lane => lane.key === 'ferrets')?.bars[0];
    expect([ferret?.from, ferret?.to]).toEqual([2 * H, 5 * H]);
    expect(view.headline).toStartWith('Open for 1 day 16 h. Longest so far: ');
  });

  test('a lane with no data is not drawn and the line under the chart says why: refused, failed, none, or not known', () => {
    const view = buildView(
      facts({
        ferrets: { state: 'denied' },
        ci: { state: 'failed' },
        rounds: ok([]),
        asks: { state: 'denied' },
        prs: [{ number: 7, openedAt: null, mergedAt: T0 + 28 * H, state: 'merged' }],
      }),
    );
    expect(names(view)).toEqual(['stage']);
    expect(view.missing).toBe(
      'Ferrets: not available to you. Pull request: opening time not known. CI: could not be read. Reviews: none recorded. Waiting for you: not available to you.',
    );
  });

  test('a history that was not read says so, and a refused one draws no stage', () => {
    const cut = buildView(facts({ history: ok({ complete: false, events: [staged(9, T0 + 3 * H, 'work')] }) }));
    expect(cut.rows.find(row => row.key === 'unknown')?.word).toBe('Not known');
    expect(cut.cutNote).toContain('Older moves are not shown');
    const denied = buildView(facts({ history: { state: 'denied' } }));
    expect(names(denied)).not.toContain('stage');
    expect(denied.missing).toContain('Stage: not available to you.');
    expect(sharesOf([1, 1, 1])).toEqual([34, 33, 33]);
  });
});

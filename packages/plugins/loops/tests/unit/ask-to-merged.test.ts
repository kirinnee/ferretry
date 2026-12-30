import { describe, expect, test } from 'bun:test';
import { replayLanes, type TaskEvent } from '@ferretry/plugin-board/contract';
import { durationText, sharesOf } from '../../../rounds/app/features/ask-to-merged/format.ts';
import { buildView, laneTone, type Facts } from '../../../rounds/app/features/ask-to-merged/model.ts';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const H = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const ev = (seq: number, at: number, rest: Record<string, unknown>): TaskEvent =>
  ({ seq, at: iso(at), actor: { kind: 'owner' }, ...rest }) as unknown as TaskEvent;
const created = ev(1, T0, { type: 'created', laneId: 'new' });
const staged = (seq: number, at: number, to: string, lane: string) =>
  ev(seq, at, { type: 'staged', from: null, to, reason: null, lane });
const assigned = (seq: number, at: number, to: string | null, from: string | null = null) =>
  ev(seq, at, { type: 'assigned', from, to });

const ok = <T>(value: T) => ({ state: 'ok', value }) as const;
const history = [
  created,
  staged(2, T0 + H, 'work', 'ready'),
  assigned(3, T0 + 2 * H, 'f1'),
  staged(4, T0 + 6 * H, 'built', 'built'),
];
const facts = (over: Partial<Facts> = {}): Facts => ({
  now: T0 + 40 * H,
  createdAt: T0,
  laneId: 'built',
  assignee: 'f1',
  history: ok({ complete: true, events: history }),
  ferrets: ok([{ id: 'f1', name: 'ada', startedAt: T0 + H, endedAt: T0 + 5 * H }]),
  prs: [{ number: 7, openedAt: T0 + 6 * H, mergedAt: T0 + 28 * H, state: 'merged' }],
  ci: ok([{ name: 'unit', from: T0 + 7 * H, to: T0 + 8 * H, failed: true }]),
  rounds: ok([{ key: 'round:1', label: 'Round 1', from: T0 + 9 * H, to: T0 + 12 * H }]),
  asks: ok([{ key: 'ask:^A1', label: 'Plan ok?', from: T0 + H, to: T0 + 2.5 * H }]),
  older: [],
  ...over,
});
const names = (view: ReturnType<typeof buildView>) => view.lanes.map(lane => lane.key);

describe('the section view', () => {
  test('says the whole time, the longest lane, shares that add to 100, and the three longest waits', () => {
    const view = buildView(facts());
    expect(view.headline).toBe('1 day 4 h from task to merge. Longest: 22 h in Built.');
    expect(view.rows.reduce((sum, row) => sum + row.share, 0)).toBe(100);
    expect(view.rows.reduce((sum, row) => sum + row.ms, 0)).toBe(28 * H);
    expect(view.rows.find(row => row.key === 'doing')?.striped).toBe(false);
    expect(view.rows.find(row => row.key === 'built')?.striped).toBe(true);
    expect(names(view)).toEqual(['stage', 'ferrets', 'pr', 'ci', 'rounds', 'asks']);
    expect(view.waits.map(wait => wait.title)).toEqual(['Built', 'Round 1', 'Plan ok?']);
    expect(view.missing).toContain('CI shows the last version only. Earlier runs are not kept.');
  });

  test('the end is the entry into Done: to merged only with no work after the last merge, a closed PR does not count', () => {
    const merged = { number: 7, openedAt: T0 + 6 * H, mergedAt: T0 + 28 * H, state: 'merged' } as const;
    const closed = { number: 6, openedAt: T0 + 3 * H, mergedAt: null, state: 'closed' } as const;
    expect(buildView(facts({ prs: [closed, merged] })).headline).toStartWith('1 day 4 h from task to merge.');
    expect(buildView(facts({ prs: [merged, { ...closed, state: 'open' }] })).headline).toStartWith(
      'Open for 1 day 16 h.',
    );
    const after = [...history, staged(5, T0 + 30 * H, 'work', 'doing'), staged(6, T0 + 36 * H, 'done', 'done')];
    const reworked = buildView(facts({ history: ok({ complete: true, events: after }), laneId: 'done' }));
    expect(reworked.headline).toStartWith('1 day 12 h from task to done.');
    expect(reworked.rows.map(row => row.key)).not.toContain('done');
    expect(reworked.rows.reduce((sum, row) => sum + row.ms, 0)).toBe(36 * H);
    // Its lead said where it stands two hours after the merge, and nothing was worked on: it ended at the merge. With no word of it yet it is open.
    const at = [created, staged(2, T0 + H, 'work', 'doing')];
    const said = [...at, staged(3, T0 + 30 * H, 'done', 'done')];
    expect(buildView(facts({ history: ok({ complete: true, events: said }), laneId: 'done' })).headline).toStartWith(
      '1 day 4 h from task to merge.',
    );
    expect(buildView(facts({ history: ok({ complete: true, events: at }), laneId: 'doing' })).headline).toStartWith(
      'Open for 1 day 16 h.',
    );
    const dropped = [created, ev(2, T0 + 72 * H, { type: 'dropped', reason: 'no' })];
    const gone = buildView(
      facts({ history: ok({ complete: true, events: dropped }), prs: [], laneId: 'done', now: T0 + 90 * H }),
    );
    expect(gone.headline).toStartWith('Dropped after 3 days.');
  });

  test('a ferret bar is cut to the time it held the task and to the time it lived; one nobody could read is not drawn', () => {
    const ferret = buildView(facts()).lanes.find(lane => lane.key === 'ferrets')?.bars[0];
    expect([ferret?.from, ferret?.to]).toEqual([2 * H, 5 * H]);
    const unread = buildView(facts({ ferrets: ok([{ id: 'f1', name: null, startedAt: null, endedAt: null }]) }));
    expect(names(unread)).not.toContain('ferrets');
    expect(unread.missing).toContain('1 ferret is not drawn');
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

  test('a question whose end was not read, or a wait that runs past the task, is never drawn longer than it was', () => {
    const view = buildView(
      facts({
        asks: ok([
          { key: 'ask:^A1', label: 'Plan ok?', from: T0 + H, to: null, endUnknown: true },
          { key: 'ask:^A2', label: 'Merge now?', from: T0 + 20 * H, to: T0 + 60 * H },
        ]),
        older: ['3 older review rounds are not shown.'],
      }),
    );
    expect(view.waits.map(wait => wait.title)).not.toContain('Plan ok?');
    expect(view.waits.find(wait => wait.title === 'Merge now?')?.ms).toBe(8 * H);
    expect(view.missing).toContain('Waiting for you: some end times are not known.');
    expect(view.missing).toContain('3 older review rounds are not shown.');
  });

  test('a history that was not read, or a lane the events do not reach, is "Not known", never a guess', () => {
    const cut = buildView(
      facts({ history: ok({ complete: false, events: [staged(9, T0 + 3 * H, 'work', 'doing')] }) }),
    );
    expect(cut.rows.find(row => row.key === 'unknown')?.word).toBe('Not known');
    expect(cut.headline).not.toContain('Not known');
    expect(replayLanes([created], { start: T0, end: T0 + H, current: 'parked' }).map(part => part.lane)).toEqual([
      null,
    ]);
    const denied = buildView(facts({ history: { state: 'denied' } }));
    expect(names(denied)).not.toContain('stage');
    expect(denied.missing).toContain('Stage: not available to you.');
  });

  test('spells a number the way Time does: 59.6 s is 1 min, a small part is under 1%', () => {
    expect(durationText(59_600)).toBe('1 min');
    expect(durationText(40_000)).toBe('40 s');
    expect(sharesOf([1, 1, 1])).toEqual([34, 33, 33]);
    expect(sharesOf([1_000_000, 1])).toEqual([100, 0]);
  });
  test('every row that can stand in Where it went has its own colour', () => {
    const rows = [null, 'merge-wait', 'new', 'discovery', 'spec', 'ready', 'doing', 'built', 'parked'] as const;
    const tones = rows.map(row => laneTone(row));
    expect(new Set(tones).size).toBe(rows.length);
  });
});

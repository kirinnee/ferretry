/**
 * THE FLEET ROW, BOTH ENDS. The daemon writes a row with `toFleetRow`, the app reads it with `fromFleetRow`; today's path
 * (`GET /v1/ferrets`) hands each summary through `listedOf`. For every combination of what a ferret can be, the list must
 * see the same ferret whichever way it came: the left-out values may not change what is drawn, counted or filtered.
 */
import { describe, expect, test } from 'bun:test';
import {
  type FerretSummary,
  FleetRowSchema,
  fromFleetRow,
  isBackground,
  isMine,
  listedOf,
  modeOf,
  toFleetRow,
  WAIT_TEXT_MAX,
} from '../../../contract/index.ts';
import { ferretListView } from '../../../app/features/list/list-model.ts';
import { statusMark } from '../../../app/lib/status-mark.tsx';
import { ferretSummary } from '../app/header/support.ts';

const STATES = ['starting', 'working', 'idle', 'stopped'] as const;
const MODES = [undefined, 'auto', 'interactive'] as const;
const BIRTHS = [undefined, 'person', 'agent', 'daemon'] as const;
const WAITS = [undefined, { since: '2026-01-01T00:00:00.000Z', peerName: 'river', condition: 'review' }] as const;

/** Every summary the combinations name, one id each, in a fixed order. */
const everySummary = (): readonly FerretSummary[] => {
  const all: FerretSummary[] = [];
  for (const state of STATES)
    for (const mode of MODES)
      for (const birth of BIRTHS)
        for (const waiting of WAITS) {
          const at = all.length;
          all.push(
            ferretSummary(`f${at}`, {
              state,
              ...(mode === undefined ? {} : { mode }),
              ...(birth === undefined ? {} : { birth }),
              ...(waiting === undefined ? {} : { waiting: waiting as unknown as FerretSummary['waiting'] }),
              ...(at % 3 === 0 ? { title: `Task ${at}`, titleSource: 'owner' as const } : {}),
              ...(at % 5 === 0 ? { pinnedAt: '2026-01-02T00:00:00.000Z' as FerretSummary['pinnedAt'] } : {}),
              ...(at % 7 === 0 ? { parent: 'f0' as FerretSummary['parent'], login: 'claude-main' } : {}),
              ...(state === 'stopped' && at % 2 === 0
                ? { finishedAt: '2026-01-03T00:00:00.000Z' as FerretSummary['finishedAt'] }
                : {}),
              folder: `/work/${at % 4}`,
            }),
          );
        }
  return all;
};

const viaRow = (summary: FerretSummary) =>
  fromFleetRow(summary.id, FleetRowSchema.parse(JSON.parse(JSON.stringify(toFleetRow(summary)))));

describe('a summary through a row', () => {
  const summaries = everySummary();

  test('covers every combination (so the comparison below is not a sample)', () => {
    expect(summaries).toHaveLength(STATES.length * MODES.length * BIRTHS.length * WAITS.length);
  });

  test("is the same ferret as today's path shows: mode, who started it, mark and every other field the list reads", () => {
    for (const summary of summaries) {
      const today = listedOf(summary);
      const synced = viaRow(summary);
      expect(modeOf(synced)).toBe(modeOf(today));
      expect(isMine(synced)).toBe(isMine(today));
      expect(statusMark(synced)).toEqual(statusMark(today));
      const { mode: _m, birth: _b, ...restToday } = today;
      const { mode: _sm, birth: _sb, ...restSynced } = synced;
      expect(restSynced).toEqual(restToday);
    }
  });

  test('works in the background: on its own and started by an agent or the daemon; no word of who started it is not one', () => {
    const background = MODES.flatMap(mode =>
      BIRTHS.filter(birth =>
        isBackground({ ...(mode === undefined ? {} : { mode }), ...(birth === undefined ? {} : { birth }) }),
      ).map(birth => [mode, birth]),
    );
    expect(background).toEqual([
      [undefined, 'agent'],
      [undefined, 'daemon'],
      ['auto', 'agent'],
      ['auto', 'daemon'],
    ]);
  });

  test('draws, counts and filters the same list: groups, Pinned, tallies for every kind and both stopped settings', () => {
    for (const mode of ['all', 'interactive', 'auto'] as const)
      for (const showStopped of [false, true]) {
        const filter = { mode, showStopped };
        const today = ferretListView(summaries.map(listedOf), filter);
        const synced = ferretListView(summaries.map(viaRow), filter);
        const ids = (view: typeof today) => ({
          pinned: view.pinned.map(ferret => ferret.id),
          groups: view.groups.map(group => [group.path, group.rows.map(ferret => ferret.id)]),
          counts: view.counts,
          hiddenStopped: view.hiddenStopped,
        });
        expect(ids(synced)).toEqual(ids(today));
      }
  });

  test('leaves out what is usual and nothing else: no id, no auto mode, no implied birth, no handle', () => {
    const row = toFleetRow(ferretSummary('a', { mode: 'auto', birth: 'agent', role: 'lead', runner: 'tmux' }));
    expect(Object.keys(row).sort()).toEqual(['folder', 'name', 'runtime', 'state', 'stateAt']);
    expect(row).not.toHaveProperty('id');
    expect(row).not.toHaveProperty('mode');
    expect(row).not.toHaveProperty('birth');
    expect(row).not.toHaveProperty('role');
    expect(row).not.toHaveProperty('createdAt');
  });

  test("keeps a birth the mode does not imply: a person's auto ferret and an agent's interactive one", () => {
    expect(toFleetRow(ferretSummary('a', { mode: 'auto', birth: 'person' })).birth).toBe('person');
    expect(toFleetRow(ferretSummary('a', { mode: 'interactive', birth: 'agent' })).birth).toBe('agent');
    expect(toFleetRow(ferretSummary('a', { mode: 'interactive', birth: 'person' }))).not.toHaveProperty('birth');
    expect(toFleetRow(ferretSummary('a', { mode: 'interactive' })).mode).toBe('interactive');
  });
});

describe('the link chip in a row', () => {
  const chip = { show: 'unreachable', since: '2026-12-20T09:00:00.000Z', held: 3 } as unknown as NonNullable<
    FerretSummary['link']
  >;
  test('crosses as it is, so the list sees the same chip by either route; a ferret that is reachable has none', () => {
    const there = ferretSummary('a', { link: chip });
    expect(toFleetRow(there).link).toEqual(chip);
    expect(viaRow(there)).toEqual(listedOf(there));
    expect(toFleetRow(ferretSummary('b'))).not.toHaveProperty('link');
    expect(FleetRowSchema.safeParse({ ...toFleetRow(there), link: { show: 'down' } }).success).toBe(false);
  });
});

describe('a wait in a row', () => {
  const waiting = (text: string) => ({ since: '2026-01-01T00:00:00.000Z', peerName: text, condition: text });
  const row = (text: string) => toFleetRow(ferretSummary('a', { waiting: waiting(text) as FerretSummary['waiting'] }));

  test('carries who and what for, and never the deadline or the start', () => {
    expect(row('river').waiting).toEqual({ peerName: 'river', condition: 'river' });
    expect(JSON.stringify(row('river'))).not.toContain('since');
    expect(toFleetRow(ferretSummary('a', { waiting: { since: '2026-01-01T00:00:00.000Z' } as never })).waiting).toEqual(
      {},
    );
  });

  test('is cut at the limit, on a whole character, and the cut row still proves', () => {
    const long = 'x'.repeat(WAIT_TEXT_MAX + 40);
    expect(row(long).waiting?.peerName).toHaveLength(WAIT_TEXT_MAX);
    // a character of two UTF-16 units that would straddle the limit leaves one unit less, never half a character
    const straddle = `${'x'.repeat(WAIT_TEXT_MAX - 1)}😀tail`;
    const cutText = row(straddle).waiting?.peerName ?? '';
    expect(cutText).toBe('x'.repeat(WAIT_TEXT_MAX - 1));
    expect(FleetRowSchema.safeParse(row(straddle)).success).toBe(true);
    const fits = `${'x'.repeat(WAIT_TEXT_MAX - 2)}😀`;
    expect(row(fits).waiting?.peerName).toBe(fits);
  });
});

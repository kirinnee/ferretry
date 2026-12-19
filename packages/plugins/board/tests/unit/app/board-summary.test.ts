import { describe, expect, it } from 'bun:test';
import { NO_BOARD_FILTERS } from '../../../app/lib/board-model.ts';
import {
  agoLabel,
  DEFAULT_SUMMARY_WINDOW,
  isActionCategory,
  parseSummaryWindow,
  sectionOf,
  SUMMARY_SECTIONS,
  summarySections,
} from '../../../app/lib/board-summary.ts';
import { listRows } from '../../../app/lib/board-view.ts';
import { COUNTS, boardTask, laneSetFor, laptop, originTask, PROJECT } from './board-support.ts';
import { mergeBoardAt as mergeBoard } from './board-support.ts';

const NOW = Date.parse('2026-08-01T10:00:00.000Z');
const HOUR = '2026-08-01T09:00:00.000Z';
const TWO_DAYS = '2026-07-30T10:00:00.000Z';
const OLD = '2026-07-01T10:00:00.000Z';
const release = (at: string) => ({ version: '4.110.0', tag: 'v4.110.0', at });

const rowsOf = (tasks: ReturnType<typeof boardTask>[]) =>
  listRows(
    mergeBoard(
      [
        {
          daemonId: laptop.daemonId,
          machine: 'laptop',
          version: '4.110.0',
          cards: tasks,
          laneSets: new Map([[PROJECT, laneSetFor()]]),
          counts: COUNTS,
          quarantined: [],
          laneCounts: new Map(),
          moreLanes: new Set<string>(),
        },
      ],
      { ...NO_BOARD_FILTERS, agents: true },
    ),
  );

const idsOf = (tasks: ReturnType<typeof boardTask>[], window: 'today' | '7d' = '7d') =>
  summarySections({ rows: rowsOf(tasks), window, now: NOW }).map(section => [
    section.id,
    section.rows.map(row => row.card.task.id),
  ]);

describe('the summary window', () => {
  it('defaults to 7 days and ignores nonsense', () => {
    expect(DEFAULT_SUMMARY_WINDOW).toBe('7d');
    expect(parseSummaryWindow('today')).toBe('today');
    expect(parseSummaryWindow('30d')).toBe('7d');
    expect(parseSummaryWindow(null)).toBe('7d');
  });
});

describe('which section a card belongs to', () => {
  it('puts verify lanes first as the action section, and leaves backlog and closed out', () => {
    expect(isActionCategory('verify')).toBe(true);
    expect(isActionCategory('shipped')).toBe(false);
    expect(SUMMARY_SECTIONS['to-test'].action).toBe(true);
    const some = rowsOf([boardTask('F1')])[0]?.card;
    if (some === undefined) throw new Error('no card');
    expect(sectionOf(some, 'verify')).toBe('to-test');
    expect(sectionOf(some, 'active')).toBe('working');
    expect(sectionOf(some, 'review')).toBe('working');
    expect(sectionOf(some, 'backlog')).toBeNull();
    expect(sectionOf(some, 'closed')).toBeNull();
    expect(sectionOf(some, null)).toBeNull();
    expect(sectionOf(some, 'shipped')).toBe('merged');
  });
});

describe('the four sections', () => {
  const tasks = [
    boardTask('F1', { laneId: 'tested', shippedIn: release(HOUR) }),
    boardTask('F2', { laneId: 'implement' }),
    boardTask('F3', { laneId: 'review' }),
    boardTask('F4', { laneId: 'merged', lastTouchedAt: HOUR }),
    boardTask('F5', { laneId: 'released', shippedIn: release(TWO_DAYS) }),
    boardTask('F6', { laneId: 'todo' }),
    boardTask('F7', { laneId: 'closed' }),
  ];

  it('orders them to-test, working, merged, released and drops backlog and closed', () => {
    expect(idsOf(tasks)).toEqual([
      ['to-test', ['F1']],
      ['working', ['F2', 'F3']],
      ['merged', ['F4']],
      ['released', ['F5']],
    ]);
  });

  it('narrows only merged and released by the window', () => {
    const stale = [
      ...tasks,
      boardTask('F8', { laneId: 'merged', lastTouchedAt: OLD }),
      boardTask('F9', { laneId: 'tested', shippedIn: release(OLD) }),
      boardTask('F10', { laneId: 'implement', lastTouchedAt: OLD }),
    ];
    expect(idsOf(stale, 'today')).toEqual([
      ['to-test', ['F1', 'F9']],
      ['working', ['F2', 'F3', 'F10']],
      ['merged', ['F4']],
    ]);
    expect(idsOf(stale).flatMap(([, ids]) => ids)).not.toContain('F8');
  });

  it('uses the latest merged PR as the merge time', () => {
    const pr = (n: number, mergedAt: string | null) => ({
      number: n,
      url: `https://github.com/ferretry/ferretry/pull/${n}`,
      repo: 'ferretry/ferretry',
      state: mergedAt === null ? 'open' : 'merged',
      draft: false,
      checks: 'passing',
      mergedAt,
      mergeSha: mergedAt === null ? null : 'a'.repeat(40),
      releasedIn: null,
      polledAt: HOUR,
    });
    const merged = boardTask('F4', {
      laneId: 'merged',
      lastTouchedAt: OLD,
      links: { prs: [pr(1, HOUR), pr(2, null)], branch: null, commits: [], docs: [] },
    });
    const sections = summarySections({ rows: rowsOf([merged]), window: 'today', now: NOW });
    expect(sections[0]?.rows[0]?.when).toBe('merged 1h ago');
  });

  it('says when each row last mattered', () => {
    const whens = summarySections({ rows: rowsOf(tasks), window: '7d', now: NOW }).flatMap(section =>
      section.rows.map(row => [row.card.task.id, row.when]),
    );
    expect(whens).toEqual([
      ['F1', 'released in 4.110.0 · 1h ago'],
      ['F2', 'working now'],
      ['F3', 'working now'],
      ['F4', 'merged 1h ago'],
      ['F5', 'released in 4.110.0 · 2d ago'],
    ]);
  });

  it('describes a quiet working card by its activity and when it was touched', () => {
    const quiet = boardTask('F2', { laneId: 'implement', activity: 'stale', lastTouchedAt: TWO_DAYS });
    const rows = summarySections({ rows: rowsOf([quiet]), window: '7d', now: NOW })[0]?.rows;
    expect(rows?.[0]?.when).toBe('stale · touched 2d ago');
    const unknown = summarySections({
      rows: rowsOf([boardTask('F3', { laneId: 'implement', activity: 'idle', lastTouchedAt: HOUR })]),
      window: '7d',
      now: NOW,
    })[0]?.rows[0];
    expect(unknown?.when).toBe('idle · touched 1h ago');
  });

  it('says "ready to test" for a to-test card nothing has released, and "merged" with no time', () => {
    const waiting = summarySections({ rows: rowsOf([boardTask('F1', { laneId: 'tested' })]), window: '7d', now: NOW });
    expect(waiting[0]?.rows[0]?.when).toBe('ready to test');
    expect(agoLabel(null, NOW)).toBeNull();
    expect(agoLabel(new Date(NOW).toISOString(), NOW)).toBe('just now');
  });

  it('lists a closed card that shipped in the window, once, and never a dropped or unreleased one', () => {
    const closed = rowsOf([
      boardTask('F20', { laneId: 'closed', shippedIn: release(HOUR) }),
      boardTask('F21', { laneId: 'closed', shippedIn: release(OLD) }),
      boardTask('F22', { laneId: 'closed' }),
      boardTask('F23', {
        laneId: 'closed',
        shippedIn: release(HOUR),
        dropped: { at: HOUR, reason: 'no' },
      }),
    ]);
    const sections = summarySections({ rows: rowsOf(tasks), closedRows: closed, window: '7d', now: NOW });
    expect(sections.find(section => section.id === 'released')?.rows.map(row => row.card.task.id)).toEqual([
      'F20',
      'F5',
    ]);
  });
});

describe('agent cards in the summary', () => {
  it('sits an agent card right under the human card it serves', () => {
    const tasks = [
      originTask('F2', 'human', null, { laneId: 'implement', lastTouchedAt: '2026-08-01T09:30:00.000Z' }),
      originTask('F3', 'human', null, { laneId: 'implement', lastTouchedAt: '2026-08-01T09:20:00.000Z' }),
      originTask('F4', 'agent', { id: 'F2' }, { laneId: 'implement', lastTouchedAt: '2026-08-01T09:00:00.000Z' }),
    ];
    const section = summarySections({ rows: rowsOf(tasks), window: '7d', now: NOW })[0];
    expect(section?.rows.map(row => [row.card.task.id, row.under === null])).toEqual([
      ['F2', true],
      ['F4', false],
      ['F3', true],
    ]);
  });
});

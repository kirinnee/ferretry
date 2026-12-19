/**
 * `holderAction` is ONE pure decision: every (holder state x starts) cell has exactly one answer, written out below by hand (never
 * recomputed by the rule under test). Rounds 1 to 3 of the review each found a holder state one path handled and another did not;
 * round 3 removed the run's state from the decision altogether (the board never keeps a run held across a holder change), so a cell
 * can no longer depend on a run that outlives its holder. A cell with no row here fails the "every cell is listed" test.
 */
import { expect, test } from 'bun:test';
import type { WorkKind } from '../../../contract/index.ts';
import {
  type HolderDecision,
  type HolderEnd,
  type HolderState,
  MAX_REPLACEMENTS,
  asksRounds,
  holderAction,
  isOrderedKind,
} from '../../../daemon/lib/work/holder-action.ts';

const keep: HolderDecision = { action: 'keep' };
const replace = (clearPause = false): HolderDecision => ({ action: 'replace', clearPause });
const hand = (why: 'finished' | 'stopped' | 'paused' | 'failed', clearPause = false): HolderDecision => ({
  action: 'hand-to-lead',
  why,
  clearPause,
});

const ENDS: readonly HolderEnd[] = ['finished', 'stopped', 'crashed'];
/** below the cap, at its last replacement, and over it. */
const STARTS = [0, 1, MAX_REPLACEMENTS, MAX_REPLACEMENTS + 1, 9] as const;
const overCap = (starts: number): boolean => starts > MAX_REPLACEMENTS;

// ── the plan wants the task WORKED ───────────────────────────────────────────────────────────────────────────────────

/** The answer for every holder, written out. `crash` is what a crashed holder (or none) gets at that start count. */
const runRows = (starts: number): readonly (readonly [string, HolderState, HolderDecision])[] => {
  const crash = overCap(starts) ? hand('failed') : replace();
  const crashRefused = overCap(starts) ? hand('failed', true) : replace(true);
  return [
    ['no holder', { state: 'none' }, crash],
    ['a live helper', { state: 'live', lead: false }, keep],
    ['a live lead', { state: 'live', lead: true }, keep],
    ['it finished (signal done)', { state: 'ended', end: 'finished' }, hand('finished')],
    ['the owner stopped it', { state: 'ended', end: 'stopped' }, hand('stopped')],
    ['it crashed', { state: 'ended', end: 'crashed' }, crash],
    ['paused, resumable', { state: 'paused', refused: false }, { action: 'resume' }],
    [
      'paused, resume refused, it had finished',
      { state: 'paused', refused: true, end: 'finished' },
      hand('finished', true),
    ],
    [
      'paused, resume refused, the owner stopped it',
      { state: 'paused', refused: true, end: 'stopped' },
      hand('stopped', true),
    ],
    [
      'paused, resume refused, the scheduler’s own pause stop (not anybody’s choice)',
      { state: 'paused', refused: true, end: 'scheduler' },
      hand('paused', true),
    ],
    ['paused, resume refused, it had crashed', { state: 'paused', refused: true, end: 'crashed' }, crashRefused],
  ];
};

for (const starts of STARTS)
  for (const [name, holder, expected] of runRows(starts))
    test(`want run: starts ${String(starts)}, ${name}`, () => {
      expect(holderAction({ want: 'run', holder, starts })).toEqual(expected);
    });

// ── an emergency takes the task's slot ───────────────────────────────────────────────────────────────────────────────

const pauseRows: readonly (readonly [string, HolderState, HolderDecision])[] = [
  ['no holder', { state: 'none' }, keep],
  ['a live helper', { state: 'live', lead: false }, { action: 'pause-stop' }],
  ['a live lead (D14: told, its rounds are not asked)', { state: 'live', lead: true }, keep],
  ['it finished', { state: 'ended', end: 'finished' }, keep],
  ['it was stopped', { state: 'ended', end: 'stopped' }, keep],
  ['it crashed', { state: 'ended', end: 'crashed' }, keep],
  ['it is already paused', { state: 'paused', refused: false }, keep],
];

for (const starts of [0, MAX_REPLACEMENTS + 1])
  for (const [name, holder, expected] of pauseRows)
    test(`want pause: starts ${String(starts)}, ${name}`, () => {
      expect(holderAction({ want: 'pause', holder, starts })).toEqual(expected);
    });

test('every cell of the table is listed: run (5 starts x 11 holders) and pause (2 starts x 7 holders)', () => {
  expect(ENDS).toHaveLength(3);
  expect(runRows(0)).toHaveLength(11);
  expect(pauseRows).toHaveLength(7);
});

test('the decision reads no run: there is no run input for a cell to depend on', () => {
  expect(Object.keys({ want: 'run', holder: { state: 'none' }, starts: 0 })).not.toContain('rounds');
  expect(holderAction({ want: 'run', holder: { state: 'paused', refused: false }, starts: 1 })).toEqual({
    action: 'resume',
  });
});

test('the cap is three replacements: a crash is replaced at starts 1, 2 and 3 and handed to the lead at 4', () => {
  const crashed: HolderState = { state: 'ended', end: 'crashed' };
  const at = (starts: number) => holderAction({ want: 'run', holder: crashed, starts });
  expect([1, 2, 3].map(starts => at(starts).action)).toEqual(['replace', 'replace', 'replace']);
  expect(at(MAX_REPLACEMENTS + 1)).toEqual(hand('failed'));
});

test('a lead holder is the only one whose rounds are not asked to pause', () => {
  expect(asksRounds({ state: 'live', lead: true })).toBe(false);
  for (const holder of [
    { state: 'none' },
    { state: 'live', lead: false },
    { state: 'ended', end: 'crashed' },
    { state: 'paused', refused: false },
  ] as const)
    expect(asksRounds(holder)).toBe(true);
});

test('only make and watch work is run by somebody other than its holder', () => {
  const kinds: readonly [WorkKind, boolean][] = [
    ['make', true],
    ['watch', true],
    ['find-out', false],
    ['act', false],
  ];
  for (const [kind, ordered] of kinds) expect([kind, isOrderedKind(kind)]).toEqual([kind, ordered]);
});

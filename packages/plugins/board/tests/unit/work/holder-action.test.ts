/**
 * `holderAction` is ONE pure decision: every (holder state x rounds x starts) cell has exactly one answer, written out below by
 * hand (never recomputed by the rule under test). Rounds 1 and 2 of the review each found a cell one path handled and another did
 * not; a cell with no row here fails the "every cell is listed" test.
 */
import { expect, test } from 'bun:test';
import type { WorkKind } from '../../../contract/index.ts';
import {
  type HolderDecision,
  type HolderEnd,
  type HolderState,
  type Rounds,
  MAX_REPLACEMENTS,
  asksRounds,
  holderAction,
  isOrderedKind,
} from '../../../daemon/lib/work/holder-action.ts';

const keep: HolderDecision = { action: 'keep' };
const replace = (clearPause = false): HolderDecision => ({ action: 'replace', clearPause });
const hand = (why: 'finished' | 'stopped' | 'failed', clearPause = false): HolderDecision => ({
  action: 'hand-to-lead',
  why,
  clearPause,
});

const ENDS: readonly HolderEnd[] = ['finished', 'stopped', 'crashed'];
const ROUNDS: readonly Rounds[] = ['none', 'running', 'held'];
/** below the cap, at its last replacement, and over it. */
const STARTS = [0, 1, MAX_REPLACEMENTS, MAX_REPLACEMENTS + 1, 9] as const;
const overCap = (starts: number): boolean => starts > MAX_REPLACEMENTS;

// ── the plan wants the task WORKED ───────────────────────────────────────────────────────────────────────────────────

/** The answer for every holder, written out. `crash` is what a crashed holder (or none) gets at that start count. */
const runRows = (starts: number, order: boolean): readonly (readonly [string, HolderState, HolderDecision])[] => {
  const crash = overCap(starts) ? hand('failed') : replace();
  const crashRefused = overCap(starts) ? hand('failed', true) : replace(true);
  return [
    ['no holder', { state: 'none' }, crash],
    ['a live helper', { state: 'live', lead: false }, keep],
    ['a live lead', { state: 'live', lead: true }, keep],
    ['it finished (signal done)', { state: 'ended', end: 'finished' }, hand('finished')],
    ['the owner stopped it', { state: 'ended', end: 'stopped' }, hand('stopped')],
    ['it crashed', { state: 'ended', end: 'crashed' }, crash],
    ['paused, resumable', { state: 'paused', refused: false }, { action: 'resume', order }],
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
    ['paused, resume refused, it had crashed', { state: 'paused', refused: true, end: 'crashed' }, crashRefused],
  ];
};

for (const kind of ['find-out', 'make', 'watch', 'act'] as const satisfies readonly WorkKind[])
  for (const rounds of ROUNDS)
    for (const starts of STARTS)
      for (const [name, holder, expected] of runRows(
        starts,
        // a held run goes on with its paused holder only for the kinds whose rounds or timer another ferret runs
        isOrderedKind(kind) && rounds === 'held',
      ))
        test(`want run: ${kind}, rounds ${rounds}, starts ${String(starts)}, ${name}`, () => {
          expect(holderAction({ want: 'run', kind, holder, rounds, starts })).toEqual(expected);
        });

// ── an emergency takes the task's slot ───────────────────────────────────────────────────────────────────────────────

const pauseRows = (ordered: boolean, rounds: Rounds): readonly (readonly [string, HolderState, HolderDecision])[] => {
  const stopped: HolderDecision = { action: 'pause-stop' };
  // a make or watch task whose round is still running is asked to end it at its end, whoever holds it but a live lead
  const running: HolderDecision = { action: 'pause-order' };
  const ask = ordered && rounds === 'running';
  return [
    ['no holder', { state: 'none' }, ask ? running : keep],
    ['a live helper', { state: 'live', lead: false }, ask ? running : stopped],
    ['a live lead (D14: told, its rounds are not asked)', { state: 'live', lead: true }, keep],
    ['it finished', { state: 'ended', end: 'finished' }, ask ? running : keep],
    ['it was stopped', { state: 'ended', end: 'stopped' }, ask ? running : keep],
    ['it crashed', { state: 'ended', end: 'crashed' }, ask ? running : keep],
  ];
};

for (const kind of ['find-out', 'make', 'watch', 'act'] as const satisfies readonly WorkKind[])
  for (const rounds of ROUNDS)
    for (const starts of [0, MAX_REPLACEMENTS + 1])
      for (const [name, holder, expected] of pauseRows(isOrderedKind(kind), rounds))
        test(`want pause: ${kind}, rounds ${rounds}, starts ${String(starts)}, ${name}`, () => {
          expect(holderAction({ want: 'pause', kind, holder, rounds, starts })).toEqual(expected);
        });

test('every cell of the table is listed: run (4 kinds x 3 rounds x 5 starts x 10 holders) and pause (4 x 3 x 2 x 6)', () => {
  expect(ENDS).toHaveLength(3);
  expect(runRows(0, false)).toHaveLength(10);
  expect(pauseRows(false, 'none')).toHaveLength(6);
});

test('the cap is three replacements: a crash is replaced at starts 1, 2 and 3 and handed to the lead at 4', () => {
  const crashed: HolderState = { state: 'ended', end: 'crashed' };
  const at = (starts: number) =>
    holderAction({ want: 'run', kind: 'find-out', holder: crashed, rounds: 'none', starts });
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

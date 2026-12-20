/**
 * `holderAction` is ONE pure decision: every (holder state x starts) cell has exactly one answer, written out below by hand (never
 * recomputed by the rule under test). A cell with no row here fails the "every cell is listed" test.
 */
import { expect, test } from 'bun:test';
import type { WorkKind } from '../../../contract/index.ts';
import {
  type HolderDecision,
  type HolderEnd,
  type HolderState,
  MAX_REPLACEMENTS,
  holderAction,
  isOrderedKind,
} from '../../../daemon/lib/work/holder-action.ts';

const keep: HolderDecision = { action: 'keep' };
const replace: HolderDecision = { action: 'replace' };
const hand = (why: 'finished' | 'stopped' | 'failed'): HolderDecision => ({ action: 'hand-to-lead', why });

const ENDS: readonly HolderEnd[] = ['finished', 'stopped', 'crashed'];
/** below the cap, at its last replacement, and over it. */
const STARTS = [0, 1, MAX_REPLACEMENTS, MAX_REPLACEMENTS + 1, 9] as const;
const overCap = (starts: number): boolean => starts > MAX_REPLACEMENTS;

/** The answer for every holder, written out. `crash` is what a crashed holder (or none) gets at that start count. */
const rows = (starts: number): readonly (readonly [string, HolderState, HolderDecision])[] => {
  const crash = overCap(starts) ? hand('failed') : replace;
  return [
    ['no holder', { state: 'none' }, crash],
    ['a live helper', { state: 'live', lead: false }, keep],
    ['a live lead', { state: 'live', lead: true }, keep],
    ['it finished (signal done)', { state: 'ended', end: 'finished' }, hand('finished')],
    ['the owner stopped it', { state: 'ended', end: 'stopped' }, hand('stopped')],
    ['it crashed', { state: 'ended', end: 'crashed' }, crash],
  ];
};

for (const starts of STARTS)
  for (const [name, holder, expected] of rows(starts))
    test(`starts ${String(starts)}, ${name}`, () => {
      expect(holderAction({ holder, starts })).toEqual(expected);
    });

test('every cell of the table is listed: 5 start counts x 6 holders', () => {
  expect(ENDS).toHaveLength(3);
  expect(STARTS).toHaveLength(5);
  expect(rows(0)).toHaveLength(6);
});

test('the cap is three replacements: a crash is replaced at starts 1, 2 and 3 and handed to the lead at 4', () => {
  const crashed: HolderState = { state: 'ended', end: 'crashed' };
  const at = (starts: number) => holderAction({ holder: crashed, starts });
  expect([1, 2, 3].map(starts => at(starts).action)).toEqual(['replace', 'replace', 'replace']);
  expect(at(MAX_REPLACEMENTS + 1)).toEqual(hand('failed'));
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

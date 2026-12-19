/**
 * (`ejecting` straight from testing, red, base-red or green is a lead's `train.ts eject`; `recut` from red is a clash fix
 * handed in with `train.ts fix`.)
 *
 * The legal moves of one open train. Everything the cutter does to a train goes through `move`, so an impossible
 * sequence (a green train that becomes "bisecting") is a thrown error in a test, not a quiet state on a Tuesday.
 *
 *   testing → green | red | recut | ejecting | aborted
 *   red → rerun-flake | base-red | attributing | recut | ejecting | aborted
 *   rerun-flake → testing
 *   attributing → bisecting | fixing | ejecting | red | aborted
 *   bisecting → ejecting | fixing | base-red | inconclusive | aborted
 *   inconclusive → recut | ejecting | aborted   (the probes proved nothing within their attempts: a lead decides)
 *   fixing → recut | ejecting | aborted
 *   ejecting → recut | aborted
 *   recut → testing | aborted
 *   base-red → recut | testing | ejecting | aborted
 *   green → landed | recut | ejecting | aborted
 *   landed, aborted → (end)
 */
import type { Phase } from './types.ts';

export const MOVES: Readonly<Record<Phase, readonly Phase[]>> = {
  testing: ['green', 'red', 'recut', 'ejecting', 'aborted'],
  red: ['rerun-flake', 'base-red', 'attributing', 'recut', 'ejecting', 'aborted'],
  'rerun-flake': ['testing'],
  attributing: ['bisecting', 'fixing', 'ejecting', 'red', 'aborted'],
  bisecting: ['ejecting', 'fixing', 'base-red', 'inconclusive', 'aborted'],
  inconclusive: ['recut', 'ejecting', 'aborted'],
  fixing: ['recut', 'ejecting', 'aborted'],
  ejecting: ['recut', 'aborted'],
  recut: ['testing', 'aborted'],
  'base-red': ['recut', 'testing', 'ejecting', 'aborted'],
  green: ['landed', 'recut', 'ejecting', 'aborted'],
  landed: [],
  aborted: [],
};

export class IllegalMove extends Error {
  constructor(
    readonly from: Phase,
    readonly to: Phase,
  ) {
    super(`a train cannot go from ${from} to ${to}`);
    this.name = 'IllegalMove';
  }
}

export const canMove = (from: Phase, to: Phase): boolean => from === to || MOVES[from].includes(to);

/** The new phase, or throws `IllegalMove`. Staying put is always allowed. */
export function move(from: Phase, to: Phase): Phase {
  if (!canMove(from, to)) throw new IllegalMove(from, to);
  return to;
}

export const isEnd = (phase: Phase): boolean => MOVES[phase].length === 0;

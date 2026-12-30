/** THE END OF THE DECK, in one block: a heading, the lines that are true, what the last act did, and one filled button at most. The counts are `deck-end.ts`. */

import type { ReactElement, ReactNode } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { Button } from '../../shell.ts';
import {
  type EndCounts,
  elsewhereLine,
  emptyLine,
  LEAVE_SKIPPED,
  newLine,
  putOffLine,
  REVIEW_SKIPPED,
  SORT_NEW,
  SORTED,
  showPutOff,
  skippedQuestion,
  typedLine,
} from './deck-end.ts';

export interface DeckEndProps {
  readonly place: string;
  readonly counts: Pick<EndCounts<AskRow>, 'skipped' | 'typed' | 'putOff' | 'allDone' | 'elsewhere'> & {
    readonly fresh: readonly Pick<AskRow, 'id'>[];
  };
  /** What the last act did, with its way back. */
  readonly last?: ReactNode;
  /** Starts the pass again with the skipped ones alone. */
  readonly onReview: () => void;
  readonly onSortNew: () => void;
  /** Shows what is put off, in the list. */
  readonly onLater?: (() => void) | undefined;
  readonly onClose: () => void;
}

export function DeckEnd({ place, counts, last, onReview, onSortNew, onLater, onClose }: DeckEndProps): ReactElement {
  const { skipped, fresh, typed, putOff, allDone, elsewhere } = counts;
  const asked = skipped.length > 0;
  const open = elsewhereLine(elsewhere);
  const later = putOff.count === 0 ? null : putOffLine(putOff, new Date());
  // Nothing is open and something is put off: that line is what the end says.
  const onlyLater = allDone && later !== null;
  return (
    <div className="fy-deck__done" data-deck-done="">
      <h2 className="fy-deck__done-title" data-deck-stay={asked ? '' : undefined}>
        {asked ? skippedQuestion(skipped.length) : onlyLater ? later : allDone ? emptyLine(place) : SORTED}
      </h2>
      {fresh.length === 0 ? null : <p data-deck-new="">{newLine(fresh.length)}</p>}
      {open === null ? null : <p data-deck-elsewhere="">{open}</p>}
      {typed === 0 ? null : <p data-deck-typed="">{typedLine(typed)}</p>}
      {later === null || onlyLater ? null : <p data-deck-back="">{later}</p>}
      {last}
      <div className="fy-deck__done-tools">
        {asked ? (
          <Button data-deck-review="" onClick={onReview} type="button" variant="primary">
            {REVIEW_SKIPPED}
          </Button>
        ) : null}
        {fresh.length === 0 ? null : (
          <Button data-deck-sort-new="" onClick={onSortNew} type="button" variant={asked ? 'quiet' : 'primary'}>
            {SORT_NEW}
          </Button>
        )}
        {later === null || onLater === undefined ? null : (
          <Button data-deck-show-later="" onClick={onLater} type="button" variant={asked ? 'quiet' : 'secondary'}>
            {showPutOff(putOff.count)}
          </Button>
        )}
        {asked ? (
          <Button data-deck-leave="" onClick={onClose} type="button" variant="quiet">
            {LEAVE_SKIPPED}
          </Button>
        ) : (
          <Button data-deck-leave="" onClick={onClose} type="button" variant="secondary">
            Back to {place}
          </Button>
        )}
      </div>
    </div>
  );
}

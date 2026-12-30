/** THE END OF THE DECK: one heading, the lines that are true, and one filled button at most. The counts are `deck-end.ts`. */

import type { ReactElement } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { Button } from '../../shell.ts';
import {
  comeBackLine,
  type EndCounts,
  elsewhereLine,
  emptyLine,
  LEAVE_SKIPPED,
  newLine,
  REVIEW_SKIPPED,
  SORT_NEW,
  SORTED,
  skippedQuestion,
  typedLine,
} from './deck-end.ts';

export interface DeckEndProps {
  readonly place: string;
  readonly counts: Pick<EndCounts<AskRow>, 'skipped' | 'typed' | 'putOff' | 'empty' | 'elsewhere'> & {
    readonly fresh: readonly Pick<AskRow, 'id'>[];
  };
  /** Starts the pass again with the skipped ones alone. */
  readonly onReview: () => void;
  readonly onSortNew: () => void;
  readonly onClose: () => void;
}

export function DeckEnd({ place, counts, onReview, onSortNew, onClose }: DeckEndProps): ReactElement {
  const { skipped, fresh, typed, putOff, empty, elsewhere } = counts;
  const asked = skipped.length > 0;
  const open = elsewhereLine(elsewhere);
  return (
    <div className="fy-deck__done" data-deck-done="">
      <h2 className="fy-deck__done-title" data-deck-stay={asked ? '' : undefined}>
        {asked ? skippedQuestion(skipped.length) : empty ? emptyLine(place) : SORTED}
      </h2>
      {fresh.length === 0 ? null : <p data-deck-new="">{newLine(fresh.length)}</p>}
      {open === null ? null : <p data-deck-elsewhere="">{open}</p>}
      {typed === 0 ? null : <p data-deck-typed="">{typedLine(typed)}</p>}
      {putOff === 0 ? null : <p data-deck-back="">{comeBackLine(putOff)}</p>}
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

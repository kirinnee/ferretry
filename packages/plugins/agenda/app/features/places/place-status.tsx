/** The sentence under a place's tabs when its list has nothing to draw yet, or something to say about what is drawn. */

import { EmptyFerret, type EmptyFerretProps } from '@ferretry/app/ui';
import type { AskList } from '../../lib/ask-store.ts';
import { pacificClock } from '../../lib/ask-time.ts';

/**
 * "Nothing here" is said only when a live read reached the end of the list: a held page, a first page with more behind it and a
 * failed read never make it true (`lib/ask-store.ts`).
 */
export function PlaceStatus({
  list,
  empty,
  none = list.rows.length === 0,
  pose,
}: {
  readonly list: Pick<AskList, 'held' | 'failed' | 'complete' | 'reading' | 'savedAt' | 'rows'>;
  readonly empty: string;
  /** Whether there is nothing to draw: the list's own rows, unless the place merges several lists. */
  readonly none?: boolean;
  /** The ferret that keeps the empty line company: only a list that is really empty gets one. */
  readonly pose?: EmptyFerretProps['pose'];
}) {
  if (list.held)
    return (
      <p className="fy-asks__status" data-asks-held="" role="status">
        {list.savedAt === undefined ? 'Showing what this device holds.' : `As of ${pacificClock(list.savedAt)}.`}{' '}
        Updating…
      </p>
    );
  if (list.failed)
    return (
      <p className="fy-asks__status" data-asks-failed="" role="alert">
        Couldn’t reach this machine{none ? '.' : ': showing the last list it gave.'}
      </p>
    );
  if (none && list.complete)
    return (
      <>
        {pose === undefined ? null : <EmptyFerret kind="page" pose={pose} />}
        <p
          className="fy-asks__status"
          data-asks-empty=""
          data-with-ferret={pose === undefined ? undefined : ''}
          role="status"
        >
          {empty}
        </p>
      </>
    );
  if (none || list.reading)
    return (
      <p className="fy-asks__status" data-asks-reading="" role="status">
        Reading…
      </p>
    );
  return null;
}

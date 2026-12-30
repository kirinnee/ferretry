/** "3 are put off. The next comes back at 4:00 PM today." with the press that shows them: at the end of Answer quickly, in the Inbox and over a chat. */

import type { ReactElement } from 'react';
import { Button } from '../../shell.ts';
import { type PutOff, putOffLine, showPutOff } from './deck-end.ts';
import './put-off-line.css';

export function PutOffLine({
  putOff,
  before,
  onShow,
}: {
  readonly putOff: PutOff;
  /** What is said before it, in the same line. */
  readonly before?: string | undefined;
  /** Absent where the list has no way to them. */
  readonly onShow: (() => void) | undefined;
}): ReactElement {
  return (
    <p className="fy-put-off" data-put-off={String(putOff.count)}>
      <span>
        {before === undefined ? null : `${before} `}
        {putOffLine(putOff, new Date())}
      </span>
      {onShow === undefined ? null : (
        <Button data-put-off-show="" onClick={onShow} type="button" variant="quiet">
          {showPutOff(putOff.count)}
        </Button>
      )}
    </p>
  );
}

/** What the owner pressed a moment ago, over the list the press led to (`lib/answered-notice.ts`); it goes by itself. An item page says it itself. */

import { useSyncExternalStore } from 'react';
import { answeredNotice } from '../lib/answered-notice.ts';

export function AnsweredLine() {
  const line = useSyncExternalStore(answeredNotice.subscribe, answeredNotice.snapshot, answeredNotice.snapshot);
  return line === null ? null : (
    <p className="fy-ask-page__sent" data-agenda-answered="" role="status">
      {line}
    </p>
  );
}

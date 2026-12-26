/** What the owner pressed a moment ago, over the item or the list the press led to (`lib/answered-notice.ts`); it goes by itself. */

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

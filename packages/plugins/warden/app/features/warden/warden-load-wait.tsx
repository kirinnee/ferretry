/**
 * One quiet line on the Warden page while a busy computer holds the Warden's optional work. It is the page's own words about the
 * daemon's status: no agenda item, no push, and it goes by itself when the computer calms down.
 */

import type { WardenStatusView } from '../../wire.ts';
import { wardenLoadWaitWords } from './warden-load-wait-model.ts';

export function LoadWaitLine({
  status,
}: {
  readonly status: Pick<WardenStatusView, 'loadWait' | 'config'> | undefined;
}) {
  const words = status === undefined ? undefined : wardenLoadWaitWords(status);
  if (words === undefined) return null;
  return (
    <p role="status" className="m-0 text-meta leading-base text-muted" data-warden-load-wait="">
      {words}
    </p>
  );
}

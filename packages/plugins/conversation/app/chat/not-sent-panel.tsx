/**
 * What stands under a message that was never sent (`queue/not-sent.ts`): one plain sentence and the ONE button that sends it again.
 * The daemon's own reason is behind the mark, as for every message; it was written when the message was given back, so it is not
 * repeated here as if it still held.
 */
import { RotateCw } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { ActionButton } from '@ferretry/app/ui';
import { sendAgainRefusal, watchRefusals } from '../queue/not-sent.ts';
import type { LedgerSendRecord } from './send-ledger.ts';

const STOPPED_COPY = 'Not sent: the ferret was stopped. Press Send again, that also starts it.';
const NOT_SENT_COPY = 'Not sent: the ferret never got it. Press Send again.';
/** How the daemon's sentence for a message a stop called off begins (`stoppedRefusal`). Any other reason gets the plain words. */
const STOPPED = /^the ferret is stopped\b/u;

export function NotSentPanel({
  record,
  onSendAgain,
}: {
  readonly record: LedgerSendRecord;
  readonly onSendAgain: () => Promise<unknown>;
}) {
  const refused = useSyncExternalStore(watchRefusals, () => sendAgainRefusal(record.sendId));
  return (
    <div
      className="mx-panel mb-2 mt-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-border-soft pt-2 text-meta text-muted"
      data-not-sent-message=""
    >
      <span className="min-w-0">{STOPPED.test(record.queue?.failure ?? '') ? STOPPED_COPY : NOT_SENT_COPY}</span>
      <ActionButton
        busyLabel="Sending…"
        className="kt-btn kt-btn--sm shrink-0"
        icon={<RotateCw aria-hidden="true" size={16} />}
        onAction={onSendAgain}
      >
        Send again
      </ActionButton>
      {refused === undefined ? null : (
        <span className="w-full text-err" role="alert">
          {refused}
        </span>
      )}
    </div>
  );
}

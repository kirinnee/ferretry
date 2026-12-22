/**
 * "Could not read this machine's setup": the one quiet line the steps opener says when it could not find out what is left to set up
 * (an error, an answer of the wrong shape, or no answer in time). It claims nothing about the machine: it does not know whether it
 * is set up. It blocks nothing (a status line, not a dialog), offers Try again, and can be let go of. While a Try again is reading it
 * says so ("Trying again…", the button busy and pressed once), and when the machine cannot be reached now (offline, locked) it says
 * that, instead of doing nothing.
 */
import { Button } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import './unread-notice.css';

/** Why a Try again could not even start: the machine is offline, or locked to this device. */
export type UnreadBlock = 'offline' | 'locked';

const BLOCKED_WORDS: Readonly<Record<UnreadBlock, string>> = {
  offline: 'is offline right now, so it cannot be read. Try again when it is back.',
  locked: 'is locked to this device right now, so it cannot be read. Unlock it, then try again.',
};

export function UnreadNotice({
  machine,
  trying = false,
  blocked,
  onRetry,
  onDismiss,
}: {
  readonly machine: string;
  /** A Try again is reading now. */
  readonly trying?: boolean;
  /** The last Try again found the machine unreachable. */
  readonly blocked?: UnreadBlock;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  return (
    <div className="fy-ob-unread" role="status" data-setup-unread="" aria-busy={trying || undefined}>
      <p className="fy-ob-unread__text">
        {trying ? (
          <span data-setup-unread-trying="">Trying again…</span>
        ) : (
          <>
            Could not read the setup of <strong>{machine}</strong>, so we do not know whether it needs setting up.
            {blocked === undefined ? null : (
              <span data-setup-unread-blocked={blocked}>
                {' '}
                <strong>{machine}</strong> {BLOCKED_WORDS[blocked]}
              </span>
            )}
          </>
        )}
      </p>
      <div className="fy-ob-unread__actions">
        <Button size="sm" disabled={trying} onClick={onRetry} data-setup-unread-retry="">
          {trying ? 'Trying again…' : 'Try again'}
        </Button>
        <Button size="sm" variant="quiet" onClick={onDismiss} data-setup-unread-dismiss="">
          Dismiss
        </Button>
      </div>
    </div>
  );
}

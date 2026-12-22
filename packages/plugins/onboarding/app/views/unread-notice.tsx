/**
 * "Could not read this machine's setup": the one quiet line the steps opener says when it could not find out what is left to set up
 * (an error, an answer of the wrong shape, or no answer in time). It claims nothing about the machine: it does not know whether it
 * is set up. It blocks nothing (a status line, not a dialog), offers Try again, and can be let go of.
 */
import { Button } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import './unread-notice.css';

export function UnreadNotice({
  machine,
  onRetry,
  onDismiss,
}: {
  readonly machine: string;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  return (
    <div className="fy-ob-unread" role="status" data-setup-unread="">
      <p className="fy-ob-unread__text">
        Could not read the setup of <strong>{machine}</strong>, so we do not know whether it needs setting up.
      </p>
      <div className="fy-ob-unread__actions">
        <Button size="sm" onClick={onRetry} data-setup-unread-retry="">
          Try again
        </Button>
        <Button size="sm" variant="quiet" onClick={onDismiss} data-setup-unread-dismiss="">
          Dismiss
        </Button>
      </div>
    </div>
  );
}

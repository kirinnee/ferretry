/**
 * THE STOPPED-SIGN-IN CARD (W1-17, https://ferretry-secrets.pages.dev/sign-in/ "Stuck?"). The Requests modal draws it under the
 * header line that names the ferret, account, site and profile: where the machine stopped and why, the machine's own picture of
 * its window with the sensitive boxes covered, and the owner's two choices.
 *
 * - I'LL FINISH IT hands the window to the owner; the machine checks signed-in afterwards. STOP closes it and tells the ferret.
 * - The picture is the daemon's, in memory while this request is open; it is drawn as an image and never stored here.
 */
import { RequestAnswer } from '@ferretry/app';
import { ActionRow, Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { SignInStopAnswer, SignInStopCard } from '../../../contract/routes/index.ts';
import {
  CHOICE_WORDS,
  NO_PICTURE_WORDS,
  PICTURE_WORDS,
  STOP_FINISH,
  STOP_STOP,
  stopLead,
  stopOutcome,
} from '../../lib/sign-in-stop-card.ts';

export interface SignInStopCardProps {
  readonly card: SignInStopCard;
  /** The ferret's name as the owner knows it. */
  readonly ferretName: string;
  /** Sends the owner's choice for THIS card. Rejects with why. */
  readonly onAnswer: (choice: 'finish' | 'stop') => Promise<SignInStopAnswer>;
  /** The card is finished with (answered, or gone). */
  /** The machine took his press (not an ask that had already ended): the words he left in the host's message box follow it. */
  readonly onTaken?: (() => void) | undefined;
  readonly onDone: () => void;
}

export function SignInStopCardView({ card, ferretName, onAnswer, onDone, onTaken }: SignInStopCardProps) {
  const [sending, setSending] = useState<'finish' | 'stop' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const answer = async (choice: 'finish' | 'stop'): Promise<void> => {
    if (sending !== null) return;
    setSending(choice);
    setNotice(null);
    try {
      const answered = await onAnswer(choice);
      stopOutcome(answered);
      if (answered.kind !== 'no-request') onTaken?.();
      onDone();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-sign-in-stop={card.id} data-sign-in-stop-step={card.step}>
      <p className="m-0 min-w-0 break-words text-ui text-fg" data-sign-in-stop-lead="">
        {stopLead(card, ferretName)}
      </p>
      <figure
        className="m-0 flex min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-surface-2"
        data-sign-in-stop-picture={card.picture === undefined ? 'none' : 'shown'}
      >
        {card.picture === undefined ? null : (
          <img
            alt={`The machine’s window on ${card.host} at the moment it stopped`}
            className="block h-auto max-h-[50vh] w-full object-contain object-top"
            src={`data:image/png;base64,${card.picture}`}
          />
        )}
        <figcaption className="m-0 px-3 py-2 text-meta text-muted">
          {card.picture === undefined ? NO_PICTURE_WORDS : PICTURE_WORDS}
        </figcaption>
      </figure>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-sign-in-stop-choices="">
        {CHOICE_WORDS}
      </p>
      {notice === null ? null : (
        <p className="m-0 text-ui text-err" data-sign-in-stop-notice="" role="alert">
          {notice}
        </p>
      )}
      <RequestAnswer>
        <ActionRow
          secondary={
            <Button
              busy={sending === 'stop'}
              busyLabel="Stopping…"
              className="min-h-[44px]"
              data-sign-in-stop-stop=""
              disabled={sending === 'finish'}
              onClick={() => void answer('stop')}
              type="button"
            >
              {STOP_STOP}
            </Button>
          }
          primary={
            <Button
              busy={sending === 'finish'}
              busyLabel="Opening…"
              className="min-h-[44px]"
              data-sign-in-stop-finish=""
              disabled={sending === 'stop'}
              onClick={() => void answer('finish')}
              type="button"
              variant="primary"
            >
              {STOP_FINISH}
            </Button>
          }
        />
      </RequestAnswer>
    </div>
  );
}

/**
 * THE PASSWORD-CHANGE CARD (W4-1b). The Requests modal draws it under the header line that names who asked, the account and the
 * site: what a yes does, and the owner's ONE choice. A ferret can only ask; nothing changes until this yes. The card holds names
 * and a host: no password, old or new, ever reaches it.
 */
import { RequestButtons } from '@ferretry/app';
import { ActionRow, Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { PasswordChangeAnswer, PasswordChangeCard } from '../../../contract/routes/index.ts';
import { CHANGE_NO, CHANGE_STEPS, CHANGE_YES, changeLead, changeOutcome } from '../../lib/password-change-card.ts';
import { AnswerNotice, AnswerTaken } from './answer-taken.tsx';

export interface PasswordChangeCardProps {
  readonly card: PasswordChangeCard;
  /** Who asked, as the owner knows them. */
  readonly askerName: string;
  /** Asks this machine's passkey for the yes; absent where nothing can ask. */
  readonly askPasskey?: (() => Promise<boolean>) | undefined;
  /** Sends the owner's choice for THIS card. Rejects with why. */
  readonly onAnswer: (choice: 'yes' | 'no') => Promise<PasswordChangeAnswer>;
  /** The card is finished with (answered, or gone). */
  /** The machine took his press (not an ask that had already ended): the words he left in the host's message box follow it. */
  readonly onTaken?: (() => void) | undefined;
  readonly onDone: () => void;
}

const PASSKEY_DECLINED = 'The passkey was not confirmed, so nothing was changed.';

export function PasswordChangeCardView({
  card,
  askerName,
  askPasskey,
  onAnswer,
  onDone,
  onTaken,
}: PasswordChangeCardProps) {
  const [sending, setSending] = useState<'yes' | 'no' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** What came of the answer that was taken: from then on the card has nothing to press. */
  const [taken, setTaken] = useState<string | null>(null);

  const answer = async (choice: 'yes' | 'no'): Promise<void> => {
    if (sending !== null || taken !== null) return;
    setSending(choice);
    setNotice(null);
    try {
      // The passkey comes right after the yes and before anything is sent: a prompt that is dismissed changes nothing.
      if (choice === 'yes' && askPasskey !== undefined && !(await askPasskey())) {
        setNotice(PASSKEY_DECLINED);
        return;
      }
      const answered = await onAnswer(choice);
      setTaken(changeOutcome(answered, choice === 'yes').words);
      if (answered.kind !== 'no-request') onTaken?.();
      onDone();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-password-change={card.id}>
      <p className="m-0 min-w-0 break-words text-ui text-fg" data-password-change-lead="">
        {changeLead(card, askerName)}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-password-change-steps="">
        {CHANGE_STEPS}
      </p>
      {taken === null ? (
        <RequestButtons says={notice === null ? null : <AnswerNotice words={notice} />}>
          <ActionRow
            secondary={
              <Button
                busy={sending === 'no'}
                busyLabel="Declining…"
                className="min-h-[44px]"
                data-password-change-no=""
                disabled={sending === 'yes'}
                onClick={() => void answer('no')}
                type="button"
              >
                {CHANGE_NO}
              </Button>
            }
            primary={
              <Button
                busy={sending === 'yes'}
                busyLabel="Starting…"
                className="min-h-[44px]"
                data-password-change-yes=""
                disabled={sending === 'no'}
                onClick={() => void answer('yes')}
                type="button"
                variant="primary"
              >
                {CHANGE_YES}
              </Button>
            }
          />
        </RequestButtons>
      ) : (
        <AnswerTaken words={taken} />
      )}
    </div>
  );
}

/**
 * THE JUST-IN-TIME GRANT CARD (W1-9, owner ruling 17 Dec: https://ferretry-secrets.pages.dev/grant/ "The modal"). The
 * Requests modal draws it under the header line that names the ferret, account, site and profile.
 *
 * - A WHOLE CHAIN lists every sign-in, root first, and takes ONE yes.
 * - A FIRST-SEEN FORM shows a picture; the yes approves that form once.
 * - A plain Yes / No by default. At strength `passkey` the yes is asked for the passkey right after it: one screen, two
 *   steps. Where this device cannot ask for one, the yes is not offered and the card says why.
 * - The yes sends what the card SHOWED. A card that moved since answers `changed`: nothing is granted and the card is
 *   read again, never granted on.
 */
import { RequestButtons } from '@ferretry/app';
import { ActionRow, Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { SignInGrantAnswer, SignInGrantCard } from '../../../contract/routes/index.ts';
import {
  answerOutcome,
  FORM_WORDS,
  GRANT_NO,
  GRANT_YES,
  grantLead,
  grantScope,
  PASSKEY_DECLINED_WORDS,
  PASSKEY_MISSING_WORDS,
  PASSKEY_WORDS,
  stepWords,
} from '../../lib/sign-in-grant-card.ts';
import { ShieldCheck } from '../../shell.tsx';
import { AnswerNotice, AnswerTaken } from './answer-taken.tsx';

export interface SignInGrantCardProps {
  readonly card: SignInGrantCard;
  /** The ferret's name as the owner knows it. */
  readonly ferretName: string;
  /** Asks this machine's passkey for the yes; absent where nothing can ask. */
  readonly askPasskey?: (() => Promise<boolean>) | undefined;
  /** Sends the owner's answer to THIS card. Rejects with why. */
  readonly onAnswer: (yes: boolean) => Promise<SignInGrantAnswer>;
  /** The card is finished with (answered, or gone). */
  readonly onDone: () => void;
  /** The machine took his press (not an ask that had already ended): the words he left in the host's message box follow it. */
  readonly onTaken?: (() => void) | undefined;
  /** The card moved: the list is read again and the card drawn anew. */
  readonly onRefresh: () => void;
}

export function SignInGrantCardView({
  card,
  ferretName,
  askPasskey,
  onAnswer,
  onDone,
  onTaken,
  onRefresh,
}: SignInGrantCardProps) {
  const [sending, setSending] = useState<'yes' | 'no' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** What came of the answer that was taken: from then on the card has nothing to press. */
  const [taken, setTaken] = useState<string | null>(null);
  const passkey = card.strength === 'passkey';
  const cannotAsk = passkey && askPasskey === undefined;

  const answer = async (yes: boolean): Promise<void> => {
    if (sending !== null || taken !== null) return;
    setSending(yes ? 'yes' : 'no');
    setNotice(null);
    try {
      // The passkey comes right after the yes and before anything is sent: a prompt that is dismissed grants nothing.
      if (yes && passkey && (askPasskey === undefined || !(await askPasskey()))) {
        setNotice(PASSKEY_DECLINED_WORDS);
        return;
      }
      const answered = await onAnswer(yes);
      const outcome = answerOutcome(answered);
      if (outcome.done) {
        setTaken(outcome.words);
        if (answered.kind !== 'no-card') onTaken?.();
        onDone();
      } else {
        setNotice(outcome.words);
        onRefresh();
      }
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-sign-in-grant={card.ask}
      data-sign-in-grant-strength={card.strength}
    >
      <p className="m-0 min-w-0 break-words text-ui text-fg" data-sign-in-grant-lead="">
        {grantLead(card, ferretName)}
      </p>
      <ol className="m-0 flex list-none flex-col gap-2 p-0" data-sign-in-grant-chain="">
        {card.steps.map((step, index) => {
          const words = stepWords(step);
          const form = card.forms.find(each => each.signIn === step.signIn);
          return (
            <li
              className="flex min-w-0 flex-col gap-2 rounded-panel border border-border bg-surface-2 p-3"
              data-sign-in-grant-step={step.signIn}
              key={step.signIn}
            >
              <div className="flex min-w-0 items-baseline gap-2">
                <span aria-hidden="true" className="mono text-meta text-faint">
                  {index + 1}
                </span>
                <span className="min-w-0 break-words text-ui font-medium text-fg">{words.who}</span>
              </div>
              <span className="min-w-0 break-words pl-5 text-cell text-muted">{words.where}</span>
              {form === undefined ? null : (
                <figure
                  className="m-0 flex min-w-0 flex-col gap-1 overflow-hidden rounded-control border border-border"
                  data-sign-in-grant-form={step.signIn}
                >
                  <img
                    alt={`The sign-in form on ${words.where}, seen for the first time`}
                    className="block h-auto w-full"
                    src={`data:image/png;base64,${form.pngBase64}`}
                  />
                  <figcaption className="m-0 px-3 pb-2 text-meta text-muted">{FORM_WORDS}</figcaption>
                </figure>
              )}
            </li>
          );
        })}
      </ol>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-sign-in-grant-scope="">
        {grantScope(card, ferretName)}
      </p>
      {passkey && taken === null ? (
        <p className="m-0 flex items-start gap-1.5 text-meta text-muted" data-sign-in-grant-passkey="">
          <ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          {cannotAsk ? PASSKEY_MISSING_WORDS : PASSKEY_WORDS}
        </p>
      ) : null}
      {taken === null ? (
        <RequestButtons says={notice === null ? null : <AnswerNotice words={notice} />}>
          <ActionRow
            secondary={
              <Button
                busy={sending === 'no'}
                busyLabel="Sending…"
                data-sign-in-grant-no=""
                disabled={sending === 'yes'}
                onClick={() => void answer(false)}
                type="button"
              >
                {GRANT_NO}
              </Button>
            }
            primary={
              <Button
                busy={sending === 'yes'}
                busyLabel={passkey ? 'Confirming…' : 'Sending…'}
                data-sign-in-grant-yes=""
                disabled={cannotAsk || sending === 'no'}
                onClick={() => void answer(true)}
                type="button"
                variant="primary"
              >
                {GRANT_YES}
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

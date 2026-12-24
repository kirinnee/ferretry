/**
 * ONE ASK AND HOW TO ANSWER IT: the question in the ferret's words, then the control its kind calls for — each option of
 * a choice, Approve or Deny for a permission, a box for a reply. An answer is sent as the owner pressed it, and the
 * daemon's own sentence is shown when it refuses one. A kind this view does not answer says where it is answered.
 *
 * It holds no copy of the ask: the list above re-reads after an answer and the card goes with it.
 */
import { Button, LIMITED_DEVICE_LINE, Textarea } from '@ferretry/app/ui';
import { type ReactNode, useId, useState } from 'react';
import type { AgendaResponse } from '../../../contract/index.ts';
import { hasOpenTaskAsk } from '../../../contract/index.ts';
import { reasonOf } from './asks-api.ts';
import {
  type WaitingAsk,
  choiceResponse,
  controlOf,
  headingOf,
  headlineOf,
  permissionResponse,
  replyResponse,
  sinceLabel,
} from './asks-model.ts';

export interface AskCardProps {
  readonly ask: WaitingAsk;
  readonly answer: (ask: WaitingAsk, response: AgendaResponse | undefined) => Promise<void>;
  /** Draws the ferret's name above the question (the list across ferrets); a ferret's own chat leaves it off. */
  readonly ferretLink?: ReactNode;
  /** A limited device reads and chats and answers nothing: no answer control, the one line stands in its place. */
  readonly limited?: boolean;
}

/** Whether a line only repeats words already on the card. */
const sameWords = (line: string, shown: readonly string[]): boolean => shown.some(each => each.trim() === line.trim());

/** The full date, for hover. */
const fullDateOf = (instant: string): string => {
  const at = new Date(instant);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString([], { dateStyle: 'full', timeStyle: 'short' });
};

export function AskCard({ ask, answer, ferretLink, limited = false }: AskCardProps) {
  const { item } = ask;
  const control = controlOf(item);
  const refused = limited && control.kind !== 'answered' && control.kind !== 'elsewhere';
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [text, setText] = useState('');
  const headingId = useId();
  const title = headingOf(item);
  const since = sinceLabel(item.waitingSince, new Date());

  const send = (key: string, response: AgendaResponse | undefined): void => {
    setBusy(key);
    setFailure(null);
    answer(ask, response).then(
      () => setBusy(null),
      (error: unknown) => {
        setBusy(null);
        setFailure(reasonOf(error));
      },
    );
  };

  const reply = replyResponse(text);
  return (
    <article
      aria-labelledby={headingId}
      className="kt-panel flex min-w-0 flex-col gap-3 p-panel"
      data-ask={`${ask.ferret.id}/${item.id}`}
      data-ask-kind={control.kind}
    >
      <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-cell text-muted">
        {ferretLink}
        <span className="min-w-0">
          <span className="font-semibold text-fg-soft">{headlineOf(control)}</span>
          {since === '' ? null : (
            <>
              <span aria-hidden="true"> · </span>
              <time dateTime={item.waitingSince} title={fullDateOf(item.waitingSince)}>
                {since}
              </time>
            </>
          )}
        </span>
      </header>
      <h3 className="m-0 min-w-0 break-words text-base font-semibold leading-base text-fg" id={headingId}>
        {title}
      </h3>
      {item.subject.trim() === title ? null : (
        <p className="m-0 min-w-0 whitespace-pre-wrap break-words text-cell leading-base text-fg-soft">
          {item.subject}
        </p>
      )}
      {sameWords(item.why, [title, item.subject]) ? null : (
        <p className="m-0 min-w-0 whitespace-pre-wrap break-words text-cell leading-base text-muted">{item.why}</p>
      )}
      {refused ? (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted" data-ask-limited="" role="status">
          {LIMITED_DEVICE_LINE}
        </p>
      ) : null}
      {!refused && control.kind === 'choice' ? (
        <ul className="m-0 flex min-w-0 list-none flex-col gap-2 p-0" aria-label="Your options">
          {control.options.map(option => (
            <li className="min-w-0" key={option.label}>
              <Button
                busy={busy === option.label}
                className="min-h-[44px] w-full justify-start text-left"
                disabled={busy !== null}
                onClick={() => send(option.label, choiceResponse(option))}
                type="button"
                variant="outline"
              >
                {option.label}
              </Button>
              {option.description === undefined ? null : (
                <p className="m-0 mt-1 min-w-0 break-words text-cell leading-base text-muted">{option.description}</p>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {!refused && control.kind === 'permission' ? (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button
            busy={busy === 'approve'}
            className="min-h-[44px] min-w-0 flex-1"
            disabled={busy !== null}
            onClick={() => send('approve', permissionResponse('approve'))}
            type="button"
            variant="primary"
          >
            Approve
          </Button>
          <Button
            busy={busy === 'reject'}
            className="min-h-[44px] min-w-0 flex-1"
            disabled={busy !== null}
            onClick={() => send('reject', permissionResponse('reject'))}
            type="button"
            variant="outline"
          >
            Deny
          </Button>
        </div>
      ) : null}
      {!refused && control.kind === 'reply' ? (
        <form
          className="flex min-w-0 flex-col gap-2"
          onSubmit={event => {
            event.preventDefault();
            if (reply !== undefined) send('reply', reply);
          }}
        >
          <Textarea
            aria-label={`Your answer to ${title}`}
            className="min-h-[88px] w-full"
            disabled={busy !== null}
            onChange={event => setText(event.target.value)}
            placeholder="Type your answer"
            value={text}
          />
          <Button
            busy={busy === 'reply'}
            className="min-h-[44px] w-full"
            disabled={reply === undefined || busy !== null}
            type="submit"
            variant="primary"
          >
            Send answer
          </Button>
        </form>
      ) : null}
      {!refused && control.kind === 'cancel' ? (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button
            busy={busy === 'cancel'}
            className="min-h-[44px]"
            disabled={busy !== null}
            onClick={() => send('cancel', undefined)}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </div>
      ) : null}
      {control.kind === 'answered' ? (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted" data-ask-answered="">
          You answered this. Your answer is with the ferret.
          {hasOpenTaskAsk(item) ? ' A try-it on it still waits for you.' : null}
        </p>
      ) : null}
      {control.kind === 'elsewhere' ? (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">
          This kind of ask is not answered here. Answer it with{' '}
          <code>
            fy ask answer {ask.ferret.id}/{item.id}
          </code>
          .
        </p>
      ) : null}
      {failure === null ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" role="alert">
          {failure}
        </p>
      )}
    </article>
  );
}

/**
 * ONE ASK AND HOW TO ANSWER IT: the question in the ferret's words, then the control its kind calls for — each option of
 * a choice, Approve or Deny for a permission, a box for a reply. An answer is sent as the owner pressed it, and the
 * daemon's own sentence is shown when it refuses one. A kind this view does not answer says where it is answered.
 *
 * It holds no copy of the ask: the list above re-reads after an answer and the card goes with it.
 */
import { WorkProse } from '@ferretry/app';
import { Button, Textarea } from '@ferretry/app/ui';
import { plainWords } from '@ferretry/std';
import { type ReactNode, useId, useState } from 'react';
import type { AgendaResponse } from '../../../contract/index.ts';
import { hasOpenTaskAsk } from '../../../contract/index.ts';
import { AskParts, type ReadParts, useAskParts, waitsForParts } from './ask-parts.tsx';
import { answerReasonOf } from './asks-api.ts';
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
  /** Reads what a question of the program lets through; left out, the card holds only its own words. */
  readonly readParts?: ReadParts;
}

/** Whether a line only repeats words already on the card. */
const sameWords = (line: string, shown: readonly string[]): boolean => shown.some(each => each.trim() === line.trim());

/** The full date, for hover. */
const fullDateOf = (instant: string): string => {
  const at = new Date(instant);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString([], { dateStyle: 'full', timeStyle: 'short' });
};

export function AskCard({ ask, answer, ferretLink, readParts }: AskCardProps) {
  const { item } = ask;
  const { parts, again } = useAskParts(ask, readParts);
  const control = controlOf(item);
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
        setFailure(answerReasonOf(error));
      },
    );
  };

  const reply = replyResponse(text);
  /** What somebody says yes to stands letter by letter: it may hold a branch, a path or a command. */
  const asWritten = control.kind === 'permission';
  const pressOf = `${ask.ferret.id}/${item.id}`;
  const version = item.askVersion ?? 1;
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
        {asWritten ? title : plainWords(title)}
      </h3>
      {item.subject.trim() === title ? null : asWritten ? (
        <p className="m-0 min-w-0 whitespace-pre-wrap break-words text-cell leading-base text-fg-soft">
          {item.subject}
        </p>
      ) : (
        <WorkProse className="text-cell text-fg-soft" text={item.subject} />
      )}
      {sameWords(item.why, [title, item.subject]) ? null : asWritten ? (
        <p className="m-0 min-w-0 whitespace-pre-wrap break-words text-cell leading-base text-muted">{item.why}</p>
      ) : (
        <WorkProse className="text-cell text-muted" text={item.why} />
      )}
      <AskParts again={again} parts={parts} />
      {control.kind === 'choice' ? (
        <ul
          aria-label="Your options"
          className="m-0 flex min-w-0 list-none flex-col gap-2 p-0"
          data-press-of={pressOf}
          data-press-version={version}
        >
          {control.options.map(option => (
            <li className="min-w-0" key={option.label}>
              <Button
                busy={busy === option.label}
                className="min-h-[44px] w-full justify-start text-left"
                disabled={busy !== null || waitsForParts(parts, option.label)}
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
      {control.kind === 'permission' ? (
        <div className="flex min-w-0 flex-wrap gap-2" data-press-of={pressOf} data-press-version={version}>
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
            data-press-at-once=""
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
      {control.kind === 'reply' ? (
        <form
          className="flex min-w-0 flex-col gap-2"
          data-press-of={pressOf}
          data-press-version={version}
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
            // Words typed into THIS card: its Send may be pressed the moment they stand there.
            data-press-at-once=""
            className="min-h-[44px] w-full"
            disabled={reply === undefined || busy !== null}
            type="submit"
            variant="primary"
          >
            Send answer
          </Button>
        </form>
      ) : null}
      {control.kind === 'cancel' ? (
        <div className="flex min-w-0 flex-wrap gap-2" data-press-of={pressOf} data-press-version={version}>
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
      {control.kind === 'elsewhere' && item.input !== undefined ? (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">
          Type it in the box that opens on this page. It goes straight to where it is asked for.
        </p>
      ) : null}
      {control.kind === 'elsewhere' && item.input === undefined ? (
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

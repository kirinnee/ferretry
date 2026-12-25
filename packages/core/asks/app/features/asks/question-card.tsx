/**
 * ONE QUESTION THAT IS AN AGENDA OBJECT, AND HOW TO ANSWER IT, drawn by the core while Agenda is off: the yes to a plan, a result to read. The
 * reason it is asked and what a yes brings (it can spend money, it changes stored data) stand open, the rest (a whole plan) is folded; a result to
 * read is never folded. A choice takes the owner's words with it, and a risky yes counts only with
 * its word typed. It holds no copy: the list reads again after an answer and the card goes with it.
 */
import { WorkProse } from '@ferretry/app';
import { Button, Textarea } from '@ferretry/app/ui';
import { useId, useState } from 'react';
import type { OpenQuestion } from '../../../contract/v2/index.ts';
import { reasonOf } from './asks-api.ts';
import { sinceLabel } from './asks-model.ts';
import type { QuestionReply } from './use-questions.ts';

export interface QuestionCardProps {
  readonly question: OpenQuestion;
  readonly answer: (question: OpenQuestion, reply: QuestionReply) => Promise<void>;
  /** The view is the task's own page: the card does not name the task again. */
  readonly onTask?: boolean;
}

const LINE = 'm-0 min-w-0 break-words text-cell leading-base text-muted';

/** The most lines of context that stand open: a short one holds what counts for the answer (it is about money, the commit). */
const OPEN_LINES = 5;
const isShort = (text: string): boolean => text.split('\n').filter(line => line.trim() !== '').length <= OPEN_LINES;

export function QuestionCard({ question, answer, onTask = false }: QuestionCardProps) {
  const { agenda, action, id, request, answering } = question.read;
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const [typed, setTyped] = useState('');
  const headingId = useId();
  const since = sinceLabel(question.at, new Date());
  const { whereWeAre } = agenda;
  const now = whereWeAre.trim() === agenda.premise.trim() ? '' : whereWeAre.trim();
  const rest = agenda.context.trim();
  const isToRead = action.type === 'got-it';

  const send = (key: string, reply: QuestionReply): void => {
    setBusy(key);
    setFailure(null);
    answer(question, reply).then(
      () => setBusy(null),
      (error: unknown) => {
        setBusy(null);
        setFailure(reasonOf(error));
      },
    );
  };
  const match = request?.match;
  const pick = (choice: string): void => {
    const text = words.trim();
    send(choice, {
      type: 'choice',
      choice,
      ...(text === '' ? {} : { text }),
      ...(match?.yes === choice ? { match: typed } : {}),
    });
  };

  return (
    <article
      aria-labelledby={headingId}
      className="kt-panel flex min-w-0 flex-col gap-3 p-panel"
      data-question={id}
      data-question-kind={action.type}
    >
      <header className="min-w-0 text-cell text-muted">
        <span className="font-semibold text-fg-soft">{isToRead ? 'For you to read' : 'Question for you'}</span>
        {since === '' ? null : <time dateTime={question.at}> · {since}</time>}
      </header>
      <h3 className="m-0 min-w-0 break-words text-base font-semibold leading-base text-fg" id={headingId}>
        {agenda.title}
      </h3>
      <WorkProse docKey={`question:${id}:why`} text={agenda.premise} />
      {now === '' ? null : <WorkProse docKey={`question:${id}:now`} text={now} />}
      {question.howTo === undefined ? null : (
        <WorkProse docKey={`question:${id}:how`} text={`What to do: ${question.howTo}`} />
      )}
      {onTask || agenda.links.tasks.length === 0 ? null : (
        <WorkProse
          docKey={`question:${id}:tasks`}
          text={`About ${agenda.links.tasks.map(task => `&${task}`).join(', ')}`}
        />
      )}
      {rest === '' ? null : isToRead || isShort(rest) ? (
        <WorkProse docKey={`question:${id}:rest`} text={rest} />
      ) : (
        <details className="min-w-0">
          <summary className="min-h-[44px] cursor-pointer content-center text-cell font-semibold text-fg-soft">
            Read all of it
          </summary>
          <WorkProse docKey={`question:${id}:rest`} text={rest} />
        </details>
      )}
      {answering === true ? (
        <p className={LINE}>Your answer is being put in place.</p>
      ) : action.type === 'choice' ? (
        <>
          {match === undefined ? null : (
            <label htmlFor={`${headingId}-word`} className="flex min-w-0 flex-col gap-1 text-cell text-fg-soft">
              Type “{match.text}” to say yes
              <input
                className="kt-input"
                id={`${headingId}-word`}
                disabled={busy !== null}
                onChange={event => setTyped(event.target.value)}
                value={typed}
              />
            </label>
          )}
          <ul aria-label="Your options" className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
            {action.options.map(option => (
              <li className="min-w-0" key={option.id}>
                <Button
                  busy={busy === option.id}
                  className="min-h-[44px] w-full justify-start text-left"
                  disabled={busy !== null || (match?.yes === option.id && typed.trim() !== match.text)}
                  onClick={() => pick(option.id)}
                  type="button"
                  variant={option.id === action.recommended ? 'primary' : 'outline'}
                >
                  {option.label}
                </Button>
                {option.detail === undefined ? null : <p className={`${LINE} mt-1`}>{option.detail}</p>}
              </li>
            ))}
          </ul>
          <Textarea
            aria-label={`Words that go with your answer to ${agenda.title}`}
            className="w-full"
            disabled={busy !== null}
            maxLength={2048}
            onChange={event => setWords(event.target.value)}
            placeholder="Words to go with your answer (you may leave this empty)"
            rows={2}
            value={words}
          />
        </>
      ) : action.type === 'form' ? (
        <p className={LINE}>
          This one has several fields. Turn the Agenda on to fill it in, or tell its ferret in the chat.
        </p>
      ) : (
        <Button
          busy={busy === 'got-it'}
          className="min-h-[44px] w-full"
          disabled={busy !== null}
          onClick={() => send('got-it', action.type === 'later' ? { type: 'later' } : { type: 'got-it' })}
          type="button"
          variant="primary"
        >
          {action.type === 'later' ? 'Later' : 'Got it'}
        </Button>
      )}
      {failure === null ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" role="alert">
          {failure}
        </p>
      )}
    </article>
  );
}

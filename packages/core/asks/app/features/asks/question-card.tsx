/**
 * ONE QUESTION THAT IS AN AGENDA OBJECT, AND HOW TO ANSWER IT, drawn by the core while Agenda is off: the yes to a plan, a result to read. The
 * reason it is asked and what a yes brings (it can spend money, it changes stored data) stand open, the rest is folded; a result to
 * read is never folded, and neither is the text a yes is FOR: where the owner decides about a task (the Board's yes to a plan) the whole text stands
 * open, and in the chat's small scrolling view, where it cannot be seen whole beside the answers, the yes is not offered: the way to the task is. A choice takes the owner's words with it, and a risky yes counts only with
 * its word typed. It holds no copy: the list reads again after an answer and the card goes with it.
 */
import { AddressesStay, ShownWhole, WorkProse } from '@ferretry/app';
import { Button, Textarea } from '@ferretry/app/ui';
import { useId, useState } from 'react';
import { ferretSaysOf, type OpenQuestion } from '../../../contract/v2/index.ts';
import { answerReasonOf } from './asks-api.ts';
import { sinceLabel } from './asks-model.ts';
import type { QuestionReply } from './use-questions.ts';

export interface QuestionCardProps {
  readonly question: OpenQuestion;
  readonly answer: (question: OpenQuestion, reply: QuestionReply) => Promise<void>;
  /** The view is the task's own page: the card does not name the task again. */
  readonly onTask?: boolean;
  /**
   * The view scrolls inside a small height (the chat, above the composer): the answers stay at its lower edge and only the text scrolls, with
   * what a yes costs beside them, so nobody says yes to a line that is out of sight.
   */
  readonly pinned?: boolean;
}

/** `-bottom-4`: as deep as the view's own lower padding (`ferret-asks-panel.tsx`), so no line of the text scrolls by under the buttons. */
const FOOT = 'sticky -bottom-4 z-10 flex min-w-0 flex-col gap-2 border-t border-border bg-surface py-2';
const LINE = 'm-0 min-w-0 break-words text-cell leading-base text-muted';

/** The most lines of context that stand open: a short one holds what counts for the answer (it is about money, the commit). */
const OPEN_LINES = 5;
const isShort = (text: string): boolean => text.split('\n').filter(line => line.trim() !== '').length <= OPEN_LINES;

/** How a plan's words name what its yes costs (Board, `plan-item.ts`). Words without it lose nothing: the line then stays in the text. */
const COST = '**Before you say yes:**';
/**
 * The words where the work is, parted into the text and the sentence of what a yes costs. A list that belongs to the sentence stays in the text.
 * Only a paragraph that STARTS with the words is the sentence: what a ferret wrote stands behind a list mark or inside a paragraph, so a plan that
 * holds the same words never puts its own beside the buttons.
 */
const partedOf = (now: string): { readonly text: string; readonly cost: string } => {
  const paragraphs = now.split('\n\n');
  const at = paragraphs.findLastIndex(each => each.startsWith(COST));
  const cost = paragraphs[at];
  if (cost === undefined) return { text: now, cost: '' };
  return at === paragraphs.length - 1
    ? { text: paragraphs.slice(0, at).join('\n\n').trim(), cost }
    : { text: now, cost: cost.replace(/:$/u, ': read above.') };
};

export function QuestionCard({ question, answer, onTask = false, pinned = false }: QuestionCardProps) {
  const { agenda, action, id, request, answering, etag } = question.read;
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const [typed, setTyped] = useState('');
  const headingId = useId();
  const since = sinceLabel(question.at, new Date());
  const { whereWeAre } = agenda;
  const where = whereWeAre.trim() === agenda.premise.trim() ? '' : whereWeAre.trim();
  const { text: now, cost } = pinned ? partedOf(where) : { text: where, cost: '' };
  const rest = agenda.context.trim();
  const isToRead = action.type === 'got-it';
  // The owner DECIDES about a task (a choice about a task, from no ferret): the text of the plan is what the yes is for, so it stands open.
  const decides = action.type === 'choice' && agenda.links.tasks.length > 0 && question.read.lead === undefined;
  // ONE RULE: where the text a yes is for does not stand whole beside the answers, the card offers NO press (the core cannot tell which press is the yes): only the sentence and the way.
  const elsewhere = decides && question.textElsewhere === true;
  const tooLong = decides && pinned && !isShort(rest);
  const held = elsewhere || tooLong;
  // Every text of the card is looked at once it stands there (`ShownWhole`): a press waits for all of them, and a link that hides its address is shown as code.
  const [looked, setLooked] = useState<Readonly<Record<string, boolean>>>({});
  const looks = (key: string) => (whole: boolean) =>
    setLooked(before => (before[key] === whole ? before : { ...before, [key]: whole }));
  const prose = (key: string, text: string) => {
    const drawn = <WorkProse docKey={`question:${id}:${key}`} text={text} />;
    return decides ? (
      <ShownWhole onShown={looks(key)} written={text}>
        {drawn}
      </ShownWhole>
    ) : (
      drawn
    );
  };
  // What a ferret said of its task's result is what the owner must read BEFORE a press: never behind "Read all of it".
  const isResultOfTask = agenda.links.tasks.length > 0 && ferretSaysOf(rest) !== undefined;
  // By NAME: a text that has gone (the item was read again) never stands in for one that is still being drawn.
  const names = ['why', ...(now === '' ? [] : ['now']), ...(rest === '' || isResultOfTask ? [] : ['rest'])];
  const reading = decides && names.some(name => looked[name] !== true);

  const send = (key: string, reply: QuestionReply): void => {
    setBusy(key);
    setFailure(null);
    answer(question, reply).then(
      () => setBusy(null),
      (error: unknown) => {
        setBusy(null);
        setFailure(answerReasonOf(error));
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

  const wordsBox = (
    <Textarea
      aria-label={`Words that go with your answer to ${agenda.title}`}
      className="w-full"
      disabled={busy !== null}
      maxLength={2048}
      onChange={event => setWords(event.target.value)}
      placeholder="Words with your answer (optional)"
      rows={pinned ? 1 : 2}
      value={words}
    />
  );

  return (
    <article
      aria-labelledby={headingId}
      className="kt-panel flex min-w-0 flex-col gap-3 p-panel"
      data-question={id}
      data-question-kind={action.type}
    >
      {/* What a person says yes to names every link by its address: a title is written by whoever opened the page behind it. */}
      <AddressesStay when={decides}>
        <header className="min-w-0 text-cell text-muted">
          <span className="font-semibold text-fg-soft">{isToRead ? 'For you to read' : 'Question for you'}</span>
          {since === '' ? null : <time dateTime={question.at}> · {since}</time>}
        </header>
        <h3 className="m-0 min-w-0 break-words text-base font-semibold leading-base text-fg" id={headingId}>
          {agenda.title}
        </h3>
        {/* A result: what the ferret said stands FIRST under the title, before the sentences about it: the buttons stick to the lower edge of a phone. */}
        {isResultOfTask ? <WorkProse docKey={`question:${id}:rest`} text={rest} /> : null}
        {prose('why', agenda.premise)}
        {now === '' ? null : prose('now', now)}
        {question.howTo === undefined ? null : (
          <WorkProse docKey={`question:${id}:how`} text={`What to do: ${question.howTo}`} />
        )}
        {onTask || agenda.links.tasks.length === 0 ? null : (
          <WorkProse
            docKey={`question:${id}:tasks`}
            text={`About ${agenda.links.tasks.map(task => `&${task}`).join(', ')}`}
          />
        )}
        {rest === '' || isResultOfTask ? null : decides ? (
          prose('rest', rest)
        ) : isToRead || isShort(rest) ? (
          <WorkProse docKey={`question:${id}:rest`} text={rest} />
        ) : (
          <details className="min-w-0">
            <summary className="min-h-[44px] cursor-pointer content-center text-cell font-semibold text-fg-soft">
              Read all of it
            </summary>
            <WorkProse docKey={`question:${id}:rest`} text={rest} />
          </details>
        )}
        {!held ? null : (
          <p className={LINE} data-question-no-yes="">
            {elsewhere
              ? 'The text of this one is read on the task’s page (a design’s pages in its Design tab), not here, so there is no yes here. ' +
                (onTask
                  ? 'Open its Design tab to read it and say yes there.'
                  : 'Open the task to read it and say yes there.')
              : 'This text is too long to read whole in this small view, so there is no yes here. Open the task to read it and say yes there.'}
          </p>
        )}
        {pinned && !held && action.type === 'choice'
          ? action.options.map(option =>
              option.detail === undefined ? null : (
                <p className={LINE} key={option.id}>
                  {option.label}: {option.detail}
                </p>
              ),
            )
          : null}
        <div
          className={pinned ? FOOT : 'contents'}
          data-press-calm={decides || match !== undefined ? undefined : ''}
          data-press-of={id}
          data-press-version={etag}
          data-question-foot={pinned ? '' : undefined}
        >
          {cost === '' ? null : <WorkProse docKey={`question:${id}:cost`} text={cost} />}
          {answering === true ? (
            <p className={LINE}>Your answer is being put in place.</p>
          ) : held ? null : action.type === 'choice' ? (
            <>
              {match === undefined ? null : (
                <label htmlFor={`${headingId}-word`} className="flex min-w-0 flex-col gap-1 text-cell text-fg-soft">
                  Type “{match.text}” to say yes
                  <input
                    className="kt-input"
                    data-warn-confirm=""
                    id={`${headingId}-word`}
                    disabled={busy !== null}
                    onChange={event => setTyped(event.target.value)}
                    value={typed}
                  />
                </label>
              )}
              {pinned ? wordsBox : null}
              <ul
                aria-label="Your options"
                className={`m-0 flex min-w-0 list-none gap-2 p-0 ${pinned ? 'flex-wrap' : 'flex-col'}`}
              >
                {action.options.map(option => (
                  <li className="min-w-0" key={option.id}>
                    <Button
                      busy={busy === option.id}
                      className={pinned ? 'min-h-[44px]' : 'min-h-[44px] w-full justify-start text-left'}
                      data-warn-confirm={match?.yes === option.id ? '' : undefined}
                      disabled={busy !== null || reading || (match?.yes === option.id && typed.trim() !== match.text)}
                      onClick={() => pick(option.id)}
                      type="button"
                      variant={option.id === action.recommended ? 'primary' : 'outline'}
                    >
                      {option.label}
                    </Button>
                    {pinned || option.detail === undefined ? null : <p className={`${LINE} mt-1`}>{option.detail}</p>}
                  </li>
                ))}
              </ul>
              {pinned ? null : wordsBox}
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
        </div>
      </AddressesStay>
    </article>
  );
}

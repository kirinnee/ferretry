import { Check, CircleHelp } from 'lucide-react';
import { formLabelFor } from './question-pick-model.ts';
import { useQuestionPick } from './question-pick.tsx';
import { useStoodStill } from './use-stood-still.ts';
import './questions.css';

/**
 * One question a question tool asked, as the transcript card shows it (the chat's `readAskedQuestions` reads these out
 * of a tool call and its result; that reader is the transcript's).
 */
interface AskedQuestion {
  readonly header?: string;
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  readonly multiSelect: boolean;
  /** The owner's answer, when the result names it; `undefined` while open or unreadable. */
  readonly answer?: string;
}

export interface QuestionCardProps {
  readonly questions: readonly AskedQuestion[];
  /** The tool call's own id: the only thing that ties this card to the question the ferret is pending on. */
  readonly toolUseId?: string;
}

/**
 * A question the agent asked, in the transcript. Open until its result arrives; answered after,
 * from the transcript alone, so a reload shows the same thing. Answering happens in the form above
 * the composer, never here: a choice is a button only while this card IS the pending question and this device may
 * answer it, and a press only PICKS that choice in the form (nothing is sent). Anywhere else it is a plain list.
 */
export function QuestionCard({ questions, toolUseId }: QuestionCardProps) {
  const open = questions.some(item => item.answer === undefined);
  const lent = useQuestionPick();
  /** A card that came in under a finger takes no answering press: its choice only picks until the card has stood still for half a second. */
  const stood = useStoodStill();
  // This card IS the pending question when the page names its call id (a pane question is matched there, not here).
  const isPending = open && toolUseId !== undefined && lent?.cardId === toolUseId;
  const formLabel = (index: number, item: AskedQuestion, label: string): string | undefined =>
    isPending && lent !== undefined && item.answer === undefined
      ? formLabelFor(lent.question, index, item.question, label)
      : undefined;
  const stuck =
    isPending &&
    lent?.answerBelow === true &&
    questions.some(
      (item, index) =>
        item.answer === undefined &&
        (item.options.length === 0 || item.options.some(option => formLabel(index, item, option.label) === undefined)),
    );
  return (
    <section
      aria-label={open ? 'Question awaiting your answer' : 'Answered question'}
      className="fy-question-card"
      data-state={open ? 'open' : 'answered'}
    >
      <p className="fy-eyebrow">
        {open ? <CircleHelp aria-hidden="true" size={12} /> : <Check aria-hidden="true" size={12} />}{' '}
        {open ? 'Waiting for your answer' : 'Answered'}
      </p>
      {questions.map((item, index) => (
        <div className="fy-question-card-item" key={item.question}>
          {item.header ? <strong>{item.header}</strong> : null}
          <p>{item.question}</p>
          <ul aria-label="Options">
            {item.options.map(option => {
              const body = (
                <>
                  <span>{option.label}</span>
                  {option.description ? <small>{option.description}</small> : null}
                </>
              );
              const formsOwn = formLabel(index, item, option.label);
              return (
                <li data-chosen={item.answer?.includes(option.label) ? '' : undefined} key={option.label}>
                  {formsOwn !== undefined ? (
                    <button
                      aria-label={`Pick ${option.label}${option.description ? `: ${option.description}` : ''}. ${
                        lent?.answersAtOnce === true ? 'Sends your answer now.' : 'Opens Answer; nothing is sent yet.'
                      }`}
                      className="fy-question-card-choice"
                      onClick={() => lent?.pick(index, formsOwn, lent.answersAtOnce && stood())}
                      type="button"
                    >
                      {body}
                    </button>
                  ) : (
                    body
                  )}
                </li>
              );
            })}
          </ul>
          {item.multiSelect ? <small>Pick one or more</small> : null}
          {item.answer === undefined ? null : (
            <p className="fy-question-card-answer">
              <span>Your answer</span> {item.answer}
            </p>
          )}
        </div>
      ))}
      {stuck ? <p className="fy-question-card-hint">Use Answer below.</p> : null}
    </section>
  );
}

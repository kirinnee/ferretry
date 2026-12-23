import { Check, CircleHelp } from 'lucide-react';
import { pickableChoice, useQuestionPick } from './question-pick.tsx';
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
  const isPending = open && toolUseId !== undefined && lent?.question.toolUseId === toolUseId;
  const stuck =
    isPending &&
    lent?.answerBelow === true &&
    questions.some(
      (item, index) =>
        item.answer === undefined &&
        (item.options.length === 0 ||
          item.options.some(option => !pickableChoice(lent, toolUseId, index, item.question, option.label))),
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
              const pressable =
                item.answer === undefined && pickableChoice(lent, toolUseId, index, item.question, option.label);
              return (
                <li data-chosen={item.answer?.includes(option.label) ? '' : undefined} key={option.label}>
                  {pressable ? (
                    <button
                      aria-label={`Pick ${option.label}${option.description ? `: ${option.description}` : ''}. Opens Answer; nothing is sent yet.`}
                      className="fy-question-card-choice"
                      onClick={() => (toolUseId === undefined ? undefined : lent?.pick(toolUseId, index, option.label))}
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
      {stuck ? <p className="fy-question-card-hint">Waiting for your answer. Use Answer below.</p> : null}
    </section>
  );
}

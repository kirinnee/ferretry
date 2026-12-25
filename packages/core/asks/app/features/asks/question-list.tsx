/** The questions a view read, as cards; nothing at all while there are none. A read that failed is said, never drawn as none. */
import { ConfirmToSee } from '@ferretry/app/ui';
import { useEffect } from 'react';
import { QuestionCard } from './question-card.tsx';
import type { QuestionsView } from './use-questions.ts';

export interface QuestionListProps {
  readonly view: QuestionsView;
  readonly onTask?: boolean;
  /** Another list on the same page asks for the passkey (`true`) or got it (`false`): this one then asks for none, and reads again. */
  readonly asksToo?: boolean;
}

export function QuestionList({ view, onTask, asksToo }: QuestionListProps) {
  const { read, refresh } = view;
  const waits = read.status === 'confirm' && asksToo === false;
  useEffect(() => {
    if (waits) refresh(false);
  }, [waits, refresh]);
  if (read.status === 'loading') return null;
  if (read.status === 'confirm')
    return asksToo === undefined ? (
      <ConfirmToSee
        line="This machine asks for your passkey before it shows what is waiting on you."
        onConfirm={() => refresh(true)}
      />
    ) : null;
  if (read.status === 'failed')
    return (
      <p className="m-0 min-w-0 break-words text-cell leading-base text-err" role="alert">
        Could not read the questions for you: {read.message}
      </p>
    );
  if (read.questions.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-questions="">
      {read.questions.map(question => (
        <QuestionCard
          answer={view.answer}
          key={question.read.id}
          question={question}
          {...(onTask === undefined ? {} : { onTask })}
        />
      ))}
      {read.more ? (
        <p className="m-0 text-cell leading-base text-muted">Older ones wait too. They show when these are answered.</p>
      ) : null}
    </div>
  );
}

/** The questions a view read, as cards; nothing at all while there are none. A read that failed is said, never drawn as none. */
import { SurePresses } from '@ferretry/app';
import { ConfirmToSee } from '@ferretry/app/ui';
import { useEffect, useState } from 'react';
import { QuestionCard } from './question-card.tsx';
import type { QuestionsRead, QuestionsView } from './use-questions.ts';

export interface QuestionListProps {
  readonly view: QuestionsView;
  readonly onTask?: boolean;
  /** The view scrolls inside a small height: each card keeps its answers in sight. */
  readonly pinned?: boolean;
  /**
   * Another list on the same page asks for the passkey, or may yet (`true`): this one then asks for none. Once that list was read (`false`)
   * this one reads again, and asks itself only when it is refused still.
   */
  readonly asksToo?: boolean;
}

export function QuestionList({ view, onTask, pinned = false, asksToo }: QuestionListProps) {
  const { read, refresh } = view;
  // The refusal this list answered by reading again: a later one is its own to ask about.
  const [retried, setRetried] = useState<QuestionsRead | null>(null);
  useEffect(() => {
    if (asksToo === true) return setRetried(null);
    if (asksToo === undefined || read.status !== 'confirm' || retried !== null) return;
    setRetried(read);
    refresh(false);
  }, [asksToo, read, retried, refresh]);
  if (read.status === 'loading') return null;
  if (read.status === 'confirm')
    return asksToo === undefined || (asksToo === false && retried !== null && retried !== read) ? (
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
    <SurePresses className="flex flex-col gap-3" data-questions="">
      {read.questions.map(question => (
        <QuestionCard
          answer={view.answer}
          key={question.read.id}
          pinned={pinned}
          question={question}
          {...(onTask === undefined ? {} : { onTask })}
        />
      ))}
      {read.more ? (
        <p className="m-0 text-cell leading-base text-muted">Older ones wait too. They show when these are answered.</p>
      ) : null}
    </SurePresses>
  );
}

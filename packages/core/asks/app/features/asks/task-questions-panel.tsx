/** WHAT A TASK ASKS THE OWNER, on the task's own page (the slot `card.detail`): only while Agenda is off, and nothing while nothing is asked. */
import { useAppHook } from '@ferretry/app';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from './agenda-on.ts';
import type { AsksClient } from './asks-api.ts';
import { QuestionList } from './question-list.tsx';
import { useQuestions } from './use-questions.ts';

export function TaskQuestionsPanel({
  client,
  daemon,
  task,
}: {
  readonly client: AsksClient;
  readonly daemon: string | undefined;
  readonly task: string;
}) {
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  const view = useQuestions(client, agendaOn ? undefined : { task });
  if (agendaOn || view.read.status === 'loading') return null;
  if (view.read.status === 'ready' && view.read.questions.length === 0) return null;
  return (
    <section aria-label="Waiting on you" className="min-w-0" data-task-questions={task}>
      <QuestionList onTask view={view} />
    </section>
  );
}

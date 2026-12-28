/**
 * THE PLANS, THE DISCOVERY AND THE RESULT OF A TASK, each drawn whole by the one document view (`detail/work-document.tsx`) from what the task
 * holds (`lib/task-documents.ts`). A result ends with how to try it: the task's own steps, with a box each to tick while reading.
 */
import type { ReactNode } from 'react';
import type { TaskView } from '../../contract/index.ts';
import { useTaskFamily } from '../hooks/use-task-family.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import {
  type ChildOf,
  discoveryText,
  DOCUMENT_NAMES,
  plansText,
  resultText,
  type TaskDocumentKind,
} from '../lib/task-documents.ts';
import { DetailSection, HowToTest } from './detail/board-detail-sections.tsx';
import { WorkDocument } from './detail/work-document.tsx';
import { termedProse } from './prose.tsx';
import { MACHINE } from './surface-hooks.ts';

type Written = Exclude<TaskDocumentKind, 'spec'>;

/** The text of one of the three; `null` when the task has nothing of it. */
export const documentText = (kind: Written, task: TaskView, children: readonly ChildOf[]): string | null =>
  kind === 'plans' ? plansText(task, children) : kind === 'discovery' ? discoveryText(task) : resultText(task);

/** One of the three, from its text. Plans and what was found stand letter for letter, with nothing live in them: the next step is decided on them. */
export function WrittenDocument({
  kind,
  task,
  text,
}: {
  readonly kind: Written;
  readonly task: TaskView;
  readonly text: string;
}): ReactNode {
  const steps = kind === 'result' ? task.howToTest.trim() : '';
  return (
    <WorkDocument
      pages={[{ id: kind, title: DOCUMENT_NAMES[kind], markdown: text, approved: kind !== 'result' }]}
      state={null}
      task={task.id}
      terms={task.terms}
      version={null}
    >
      {steps === '' ? null : (
        <DetailSection id="how-to-test" title="How to test">
          <HowToTest key={steps} renderProse={termedProse(task.terms)} text={steps} />
        </DetailSection>
      )}
    </WorkDocument>
  );
}

/** One of the three for a host that has only the task: the plans name the tasks under it, which are read here. */
export function TaskDocument({
  kind,
  store,
  task,
  none,
}: {
  readonly kind: Written;
  readonly store: DaemonBoardStore;
  readonly task: TaskView;
  /** Drawn when the task has no such document. */
  readonly none: ReactNode;
}): ReactNode {
  const { children } = useTaskFamily(store, MACHINE, task.id);
  const text = documentText(kind, task, children);
  return text === null ? none : <WrittenDocument kind={kind} task={task} text={text} />;
}

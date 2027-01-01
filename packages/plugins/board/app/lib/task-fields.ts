/**
 * ALL THE FIELDS OF A TASK as labelled facts, in the order a person looks for them: what the head and the other tabs do not say in full. A field
 * the task has nothing in is left out. Pure.
 */
import { absoluteTime } from '@ferretry/app';
import { formatTaskRef, isNonCardOpen, kindWord, type TaskView, UNREAD_KIND } from '../../contract/index.ts';
import { kindLabel, laneNameOf } from './board-detail.ts';
import type { FerretNames } from './board-present.ts';
import { WORK_KIND_HINT } from './board-work-lanes.ts';
import { laneWords } from './discovery-links.ts';
import type { FactRow } from './work-detail.ts';

export const taskFields = (
  task: TaskView,
  names: FerretNames,
  projectName: (projectId: string) => string,
): readonly FactRow[] => {
  const { work } = task;
  const waits = (task.worldBlocks ?? []).filter(block => isNonCardOpen(block) && block.kind !== UNREAD_KIND);
  const rows: readonly (readonly [string, string | null | undefined])[] = [
    ['Number', formatTaskRef({ id: task.id })],
    ['Project', projectName(task.projectId)],
    ['Type', kindLabel(task.kind)],
    ['Work', `${kindWord(work.kind)}: ${WORK_KIND_HINT[work.kind].toLowerCase()}`],
    // A helper triages nothing: its task was triaged with the one it is a part of.
    ['Part of', work.origin?.kind === 'part' ? `${formatTaskRef({ id: work.origin.of })}, triaged there` : null],
    ['Stage', laneWords(task, laneNameOf(task.lane))],
    // Why it stands, else where its loop is: the same line its card says.
    ['Now', task.loopNow],
    ['Priority', work.priority],
    ['Deadline', work.deadline === undefined ? null : absoluteTime(work.deadline)],
    ['Emergency', work.emergency === true ? 'yes' : null],
    ['Worked on by', names(task.assignee ?? task.owner)],
    ['Answers for it', names(task.owner)],
    ['Asked by', task.askedBy === undefined ? null : task.askedBy === 'person' ? 'you' : 'a ferret'],
    [
      'On the board',
      task.visibility === undefined ? null : task.visibility === 'public' ? 'shown' : 'hidden: a ferret’s own task',
    ],
    ['Waits for', task.blocked === null ? null : task.blocked.reason],
    ['Other waits', waits.length === 0 ? null : String(waits.length)],
    ['Went back', task.wentBack],
    ['Files it touches', task.files.length === 0 ? null : task.files.join(', ')],
    ['Made', absoluteTime(task.createdAt)],
    ['Last change', task.lastTouchedAt === null ? null : absoluteTime(task.lastTouchedAt)],
  ];
  return rows.flatMap(([label, value]) =>
    value === null || value === undefined || value === '' ? [] : [{ label, value }],
  );
};

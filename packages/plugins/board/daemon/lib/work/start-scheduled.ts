/**
 * THE START THE SCHEDULER MAKES (Work wiring E6): what a ferret the scheduler starts on a task is told, and the name its start
 * goes by. The owner's own "start a ferret on it" is `start-on-task.ts` (owner only, refuses any other caller); this is the
 * daemon's, and it lives apart so that file keeps its one caller.
 *
 * Pure: the task arrives whole, the start itself is the caller's port.
 */
import { type Task, formatTaskRef, writtenProgressParts } from '../../../contract/index.ts';
import type { WorkTask } from './to-scheduler.ts';

/** The name of one start of one task: the same name twice is ONE ferret (the F0 crash-safe start), the next hand-over is a new one. */
export const startKeyOf = (
  task: Pick<Task, 'id'> & { readonly work?: { readonly starts?: number | undefined } },
): string => `work:${task.id}:${task.work?.starts ?? 0}`;

const section = (heading: string, text: string): readonly string[] =>
  text.trim() === '' ? [] : ['', `${heading}:`, text.trim()];

/**
 * The first turn of a helper the scheduler starts: the task as its lead wrote it, who the lead is, and what is expected of it.
 * The ferret never picks its own task: it is handed this one.
 */
export const scheduledBrief = (task: WorkTask, lead: string, bin: string): string => {
  const ref = formatTaskRef({ id: task.id });
  const spec = task.work.spec?.markdown;
  return [
    `The scheduler gave you task ${ref} (${task.work.kind}): ${task.title}.`,
    `Your lead is ${lead}; report to it, and ask it before you widen what you were given.`,
    ...section(`The ask, verbatim (${task.ask.source})`, task.ask.text),
    ...section('Summary', task.summary),
    ...section(
      'Progress so far',
      writtenProgressParts(task.progress)
        .map(part => `${part.label}:\n${part.text.trim()}`)
        .join('\n\n'),
    ),
    ...section('Why it exists', task.premise),
    ...section('Context', task.context),
    ...(spec === undefined ? [] : section('The approved spec', spec)),
    ...section('How to test', task.howToTest),
    '',
    `The daemon assigned ${ref} to you. \`${bin} task note\` adds progress, and \`${bin} signal done\` ends it.`,
  ].join('\n');
};

/** What a lead is told when the scheduler hands it a parent task (the message of its resume, or of a note to a live lead). */
export const leadHandOver = (task: WorkTask): string =>
  `The scheduler gave you task ${formatTaskRef({ id: task.id })}: ${task.title}. It is yours to run through its children; read it and carry on.`;

/** What a lead is told when a task of its own is paused for an emergency: the session itself is never stopped. */
export const leadPauseNote = (task: WorkTask, emergency: string): string =>
  `Task ${formatTaskRef({ id: task.id })} is paused for the emergency ${formatTaskRef({ id: emergency })}: set it down until the scheduler gives it back. Your session is not stopped.`;

/** What a lead is told when a task of its own failed on its deadline. */
export const leadFailedNote = (task: WorkTask): string =>
  `Task ${formatTaskRef({ id: task.id })} failed: its deadline passed. Stop working it; the board shows why.`;

/** What a paused helper is told when it is resumed. */
export const resumeNote = (task: WorkTask): string =>
  `A slot is free again: carry on with ${formatTaskRef({ id: task.id })} where you stopped.`;

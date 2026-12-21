/**
 * THE START THE SCHEDULER MAKES (Work wiring E6): what a ferret the scheduler starts on a task is told, and the name its start
 * goes by. The owner's own "start a ferret on it" is `start-on-task.ts` (owner only, refuses any other caller); this is the
 * daemon's, and it lives apart so that file keeps its one caller.
 *
 * Pure: the task arrives whole, the start itself is the caller's port.
 */
import { type Task, formatTaskRef } from '../../../contract/index.ts';
import { type HandBack, MAX_REPLACEMENTS } from './holder-action.ts';
import type { WorkTask } from './to-scheduler.ts';

/** The name of one start of one task: the same name twice is ONE ferret (the F0 crash-safe start), the next hand-over is a new one. */
export const startKeyOf = (
  task: Pick<Task, 'id'> & {
    readonly work?: { readonly starts?: number | undefined; readonly startGeneration?: number | undefined };
  },
): string => `work:${task.id}:${task.work?.startGeneration ?? task.work?.starts ?? 0}`;

/**
 * The first turn of a helper the scheduler starts. STABLE for a start key: the task's id and how to read it, and nothing that
 * changes with the task (its title, summary, progress, spec or lead), because Ferrets binds a start key to a digest of the whole
 * request. A start replayed after a crash, when the task was edited in between, must be byte-identical or Ferrets refuses the
 * key for ever and the first ferret runs unrecorded. The ferret reads the task itself, so what it reads is always current.
 */
export const scheduledBrief = (task: Pick<Task, 'id'>, bin: string): string => {
  const ref = formatTaskRef({ id: task.id });
  return [
    `The scheduler gave you task ${ref}.`,
    `Read it first: \`${bin} task show ${task.id}\` prints its ask, spec, progress and how to test it.`,
    'Your lead is the ferret that started you (your parent): report to it, and ask it before you widen what you were given.',
    `The daemon assigned ${ref} to you. \`${bin} task note\` adds progress, and \`${bin} signal done\` ends it.`,
  ].join('\n');
};

/**
 * Whether a refused start is TERMINAL for its key: Ferrets says the request id already started a ferret that is gone, or one whose launch never
 * ran, and that "a new request id" is needed. Matched on that sentence (Ferrets' own wording), so a transient refusal keeps its key.
 */
export const isTerminalStart = (error: string): boolean => /use a new request id/u.test(error);

/** The ferret's title for a start: the task's ref, never its title (which can change before a replay). */
export const scheduledTitle = (task: Pick<Task, 'id'>): string => `Work ${formatTaskRef({ id: task.id })}`;

/** What a lead is told when the scheduler hands it a parent task (the message of its resume, or of a note to a live lead). */
export const leadHandOver = (task: WorkTask): string =>
  `The scheduler gave you task ${formatTaskRef({ id: task.id })}: ${task.title}. It is yours to run through its children; read it and carry on.`;

/** What a unit's agent is told when the scheduler hands it the next step of its unit (the same agent builds a unit's steps in order). */
export const unitNextStep = (task: WorkTask): string =>
  `The scheduler gave you the next step of your unit: task ${formatTaskRef({ id: task.id })}: ${task.title}. Read it with \`task show\` and carry on, on the same branch.`;

/** What a lead is told when a task of its own failed on its deadline. */
export const leadFailedNote = (task: WorkTask): string =>
  `Task ${formatTaskRef({ id: task.id })} failed: its deadline passed. Stop working it; the board shows why.`;

/** The words for why a task went back to its lead (the note on the task, and the start of the lead's message). */
export const handBackWords = (why: HandBack, helper: string | null, starts: number): string => {
  const who = helper ?? 'its helper';
  if (why === 'finished') return `${who} finished its work (\`signal done\`) but the task is still at work`;
  if (why === 'stopped') return `${who} was stopped by the owner`;
  return `its helper failed ${String(starts)} times (the scheduler replaces a crashed helper ${String(MAX_REPLACEMENTS)} times at most)`;
};

/** What a lead is told, once, when a task goes back to it. */
export const leadHandBackNote = (task: WorkTask, words: string): string =>
  `Task ${formatTaskRef({ id: task.id })}: ${words}. The scheduler starts nothing more on it: it is parked and nobody holds it. Assign a helper to restart its rounds, or move it back to work and the scheduler starts a new helper.`;

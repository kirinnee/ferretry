/**
 * TASK ASKS — the pure facts both ends read off `AgendaItem.cardAsks` (docs/agenda.md § Task asks): which asks are
 * open, which one an older app is shown, which task an agenda carries, the stage an ask puts it in, and the
 * reference of the agenda the daemon opens for a task nobody's agenda carries yet. Total.
 */
import type { AgendaTaskAsk, AgendaItem } from './agenda.ts';

/** The prefix of the `sourceRef` of the agenda the daemon opens for a task: `card-agenda:<task>`. */
const TASK_AGENDA_REFERENCE_PREFIX = 'card-agenda:';
const TASK_ID = /^[BFIC][1-9][0-9]{0,8}$/u;

/** The `sourceRef` of the one agenda the daemon opens, on the task's ferret's behalf, for a task nobody's agenda carries. */
export const taskAgendaReference = (taskId: string): string => `${TASK_AGENDA_REFERENCE_PREFIX}${taskId}`;

/** The task a `card-agenda:` reference names, or `undefined` for any other reference. */
export const parseTaskAgendaReference = (sourceRef: string | null | undefined): string | undefined => {
  if (typeof sourceRef !== 'string' || !sourceRef.startsWith(TASK_AGENDA_REFERENCE_PREFIX)) return undefined;
  const taskId = sourceRef.slice(TASK_AGENDA_REFERENCE_PREFIX.length);
  return TASK_ID.test(taskId) ? taskId : undefined;
};

/**
 * Whether this is the task agenda the daemon opened with its ask still the one it generated: raised by the daemon under
 * a `card-agenda:` reference, an open question with no questions, fields or steps, and its subject still exactly the
 * one the daemon last wrote (`generatedSubject`): every task agenda is born with it. Only then is the item's whole ask
 * its task asks; once a ferret or the owner rewrites the subject, the item asks the owner something of its own. Never read
 * from the revision tail, which keeps only the newest few. The ONE test the daemon's state machine and the app share.
 */
export const isGeneratedTaskAgendaAsk = (
  item: Pick<
    AgendaItem,
    'raisedBy' | 'sourceRef' | 'questions' | 'fields' | 'steps' | 'ask' | 'subject' | 'generatedSubject'
  > & {
    readonly cardAsks?: readonly Pick<AgendaTaskAsk, 'gate' | 'howToTest'>[] | undefined;
  },
): boolean => {
  if (item.raisedBy !== 'daemon' || parseTaskAgendaReference(item.sourceRef) === undefined) return false;
  if ((item.questions?.length ?? 0) > 0 || (item.fields?.length ?? 0) > 0 || (item.steps?.length ?? 0) > 0) {
    return false;
  }
  if (item.ask?.kind !== 'open-question') return false;
  return item.generatedSubject !== undefined && item.subject === item.generatedSubject;
};

/** Whether the owner has yet to answer this ask. */
export const isOpenTaskAsk = (ask: Pick<AgendaTaskAsk, 'answer'>): boolean => ask.answer === undefined;

/** An agenda's open task asks, oldest first. */
export const openTaskAsks = (item: { readonly cardAsks?: readonly AgendaTaskAsk[] | undefined }): AgendaTaskAsk[] =>
  (item.cardAsks ?? []).filter(isOpenTaskAsk);

/** Whether an agenda carries a task ask the owner has yet to answer: that makes it a blocker of its task. */
export const hasOpenTaskAsk = (item: { readonly cardAsks?: readonly Pick<AgendaTaskAsk, 'answer'>[] | undefined }) =>
  (item.cardAsks ?? []).some(isOpenTaskAsk);

/**
 * Whether the owner's answer to the item's OWN ask is still with the ferret (the first answer wins): the item rests on
 * it (`parked: replied`), or a separate task ask still waiting for the owner keeps the item in Needs you while the answer
 * stands — until the ferret has said something since, or a failed delivery reopened it. The one fact both the daemon's
 * refusal of a second answer and the owner's asks view read, so neither can disagree about when an ask is answered.
 */
export const ownAnswerIsWithFerret = (
  item: Pick<AgendaItem, 'ownerAnswer' | 'parked' | 'cardAsks' | 'conversation' | 'undelivered'>,
): boolean => {
  const answer = item.ownerAnswer;
  if (answer === undefined) return false;
  if (item.parked?.reason === 'replied') return true;
  const taskAskWaiting = openTaskAsks(item).some(ask => ask.notYet === undefined);
  const ferretSpoke = (item.conversation ?? []).some(
    entry => entry.by === 'ferret' && Date.parse(entry.at) > Date.parse(answer.at),
  );
  return taskAskWaiting && item.undelivered === undefined && !ferretSpoke;
};

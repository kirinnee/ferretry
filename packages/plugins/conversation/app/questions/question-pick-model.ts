import type { PendingQuestion } from './question-form.tsx';

/**
 * The daemon's own word for a question it read off Claude's screen (`PANE_ID`, daemon/questions/lib/watch.ts): Claude writes
 * its tool call only once the form is answered, so such a question is stored as `pane:<hash>:<time>` and keeps that id when
 * the call lands in the transcript (`paneQuestionUpgrade`). The app may not import the daemon, so the word is said here once.
 */
const PANE_ID = 'pane:';

/** Whitespace collapsed: the rule the daemon matches a pane question with its call by. */
export const collapsed = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** One question call of the transcript, as far as naming its card needs. */
export interface AskedCall {
  /** The call's own id (`toolu_…`), when the transcript names one. */
  readonly callId: string | undefined;
  /** The first question's words. */
  readonly firstQuestion: string;
  /** The call has its result: it was answered or dismissed. */
  readonly resolved: boolean;
}

/**
 * WHICH CARD is the pending question's: the one whose call id the card carries. A question the daemon knows by its tool-use
 * id is that card. A PANE question is not: its id is not the call's, so it is the NEWEST question call of the transcript,
 * and only while that call has no result and its first question's words are the pending one's first. Another newest call,
 * or an answered one, names no card at all (an older card with the same words is never it).
 */
export const pendingCardId = (pending: PendingQuestion, calls: readonly AskedCall[]): string | undefined => {
  if (!pending.toolUseId.startsWith(PANE_ID)) return pending.toolUseId;
  const newest = calls.at(-1);
  if (newest === undefined || newest.resolved) return undefined;
  const first = pending.questions[0]?.question ?? '';
  return collapsed(newest.firstQuestion) === collapsed(first) ? newest.callId : undefined;
};

/**
 * The FORM's own label for the choice a card shows at `index` with these words, or `undefined` when the pending form does
 * not hold that question or that label (screen text cut or wrapped differently is another label: the card then stays a list).
 */
export const formLabelFor = (
  pending: PendingQuestion,
  index: number,
  questionText: string,
  label: string,
): string | undefined => {
  const held = pending.questions[index];
  if (held === undefined || collapsed(held.question) !== collapsed(questionText)) return undefined;
  return (held.options ?? []).find(option => collapsed(option.label) === collapsed(label))?.label;
};

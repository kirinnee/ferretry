/**
 * WHOSE TURN AN ITEM IS AFTER ITS FERRET WROTE ON IT (the owner, 2026-12-25: an item they replied to "should stay slepted … until a new
 * requirement from me comes up"). ONE rule for every write: an item the owner answered comes back only when the round now standing on it ASKS
 * something of them. A result, an update or a Got it is written, and the item goes on sleeping: open, waiting on its ferret, which every list
 * already shows apart from what needs the owner.
 *
 * A Got it waits for a PRESS, and what waits for a press counts (the owner, the same evening: "anything that requires user action (including
 * ack), should be (1)"). After a reply of theirs, pressed or typed, it waits for none: what came of it is read, never pressed away. Only when its
 * ferret says that they must see it (`ack`: "it could not be done") does it come back.
 *
 * A LIST OF STEPS comes back with a step that is new or reworded. Those they left open when they sent it are no news, whatever else was written.
 */
import type { AgendaAction, AgendaRound, AnswerInput, ItemPage } from '../../../contract/v2/index.ts';
import type { AskDb } from '../store/rows.ts';
import type { Plan } from '../store/queries.ts';

/**
 * Whether the round asks something: a choice, a form or a later always; a to-do while a step is open; a Got it never.
 * Its SQL twin is `TOLD_SQL` (`daemon/find/plans.ts`, told = not asking); change the one and the table row in open-task-links.test.ts says so.
 */
export const asksTheOwner = (
  action: Pick<AgendaAction, 'type'>,
  page?: Pick<ItemPage, 'type' | 'steps' | 'ticks'>,
): boolean =>
  page?.type === 'todo'
    ? (page.steps ?? []).some(step => !Object.hasOwn(page.ticks.done, step.id))
    : action.type !== 'got-it';

/** Whether the owner answered with their own words (typed, not pressed): an answer that filled no field and picked no option. */
export const inOwnWords = (answer: Pick<AnswerInput, 'effect'> | undefined): boolean => answer?.effect === 'clarify';

/** Whether what is written after a reply of theirs waits for the owner again: it asks something, or its ferret says that they must see it. */
export const waitsForThem = (asks: boolean, ack: boolean | undefined): boolean => asks || ack === true;

type Steps = Pick<ItemPage, 'type' | 'steps' | 'ticks'>;
const oneSpace = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

/** Whether what is written now asks something they have not replied to: {@link asksTheOwner}, and of a list only a step that was not there as it reads now. */
export const asksAnew = (action: Pick<AgendaAction, 'type'>, page: Steps, before: Steps | undefined): boolean => {
  if (page.type !== 'todo' || before?.type !== 'todo') return asksTheOwner(action, page);
  const read = new Map((before.steps ?? []).map(step => [step.id as string, oneSpace(step.text)]));
  return (page.steps ?? []).some(
    step => !Object.hasOwn(page.ticks.done, step.id) && read.get(step.id) !== oneSpace(step.text),
  );
};

/** Whether the owner answered it and its ferret wrote since, asking nothing: it sleeps with new words on it. */
export const sleepsWithWords = (row: Pick<AskDb, 'state' | 'waiting'>): boolean =>
  row.state === 'open' && row.waiting === 'ferret';

/** Whose turn it is once the round is written, or `undefined`: the owner has not answered it, so nothing moves. */
export const turnAfter = (row: Pick<AskDb, 'state' | 'waiting'>, waits: boolean): 'owner' | 'ferret' | undefined =>
  row.state === 'answered' || sleepsWithWords(row) ? (waits ? 'owner' : 'ferret') : undefined;

/** How many rounds stood when the owner last answered (0: never): the round their answer is filed on is that one. */
export const lastAnswered = (rounds: readonly AgendaRound[]): number =>
  rounds.findLastIndex(round => round.reply !== undefined) + 1;

/**
 * What a round asks, in words, for "is this the question they already answered?". A choice is its title and its need ("Paint the door?", then
 * "Paint the window?", with the same Yes / No: two questions). A form is its fields alone, so it has none; but one answered in the owner's own
 * words left every field empty, and may be put again once its ferret says something new in `now` (their words may have asked back).
 */
export const questionOf = (
  type: AgendaAction['type'],
  words: { readonly title: string; readonly where: string; readonly need: string | undefined },
  answer: Pick<AnswerInput, 'effect'> | undefined,
): string | undefined => {
  if (type === 'choice') return `${words.title}\n${words.need ?? ''}`;
  return type === 'form' && inOwnWords(answer) ? `${words.where}\n${words.need ?? ''}` : undefined;
};

/** The newest stored words of an item while it had `rounds` rounds: what the owner read when they answered the last of them. */
export const planWordsAtRound = (id: number, rounds: number): Plan => ({
  sql: "SELECT content_json FROM ask_versions WHERE ask_id = ? AND json_array_length(content_json, '$.document.rounds') = ? ORDER BY v DESC LIMIT 1",
  params: [id, rounds],
});

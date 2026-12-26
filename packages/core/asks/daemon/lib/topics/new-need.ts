/**
 * WHOSE TURN AN ITEM IS AFTER ITS FERRET WROTE ON IT (the owner, 2026-12-25: an item they replied to "should stay slepted … until a new
 * requirement from me comes up"). ONE rule for every write: an item the owner answered comes back only when the round now standing on it ASKS
 * something of them. A result, an update or a Got it is written, and the item goes on sleeping: open, waiting on its ferret, which every list
 * already shows apart from what needs the owner. What decides is the stored type of the round, never what the ferret calls its write.
 */
import type { AgendaAction, AgendaRound, ItemPage } from '../../../contract/v2/index.ts';
import type { AskDb } from '../store/rows.ts';
import type { Plan } from '../store/queries.ts';

/** Whether the round asks something: a choice, a form or a later always; a to-do while a step is open; a Got it never. */
export const asksTheOwner = (
  action: Pick<AgendaAction, 'type'>,
  page?: Pick<ItemPage, 'type' | 'steps' | 'ticks'>,
): boolean =>
  page?.type === 'todo'
    ? (page.steps ?? []).some(step => !Object.hasOwn(page.ticks.done, step.id))
    : action.type !== 'got-it';

/** Whether the owner answered it and its ferret wrote since, asking nothing: it sleeps with new words on it. */
export const sleepsWithWords = (row: Pick<AskDb, 'state' | 'waiting'>): boolean =>
  row.state === 'open' && row.waiting === 'ferret';

/** Whose turn it is once the round is written, or `undefined`: the owner has not answered it, so nothing moves. */
export const turnAfter = (row: Pick<AskDb, 'state' | 'waiting'>, asks: boolean): 'owner' | 'ferret' | undefined =>
  row.state === 'answered' || sleepsWithWords(row) ? (asks ? 'owner' : 'ferret') : undefined;

/** How many rounds stood when the owner last answered (0: never): the round their answer is filed on is that one. */
export const lastAnswered = (rounds: readonly AgendaRound[]): number =>
  rounds.findLastIndex(round => round.reply !== undefined) + 1;

/** The newest stored words of an item while it had `rounds` rounds: what the owner read when they answered the last of them. */
export const planWordsAtRound = (id: number, rounds: number): Plan => ({
  sql: "SELECT content_json FROM ask_versions WHERE ask_id = ? AND json_array_length(content_json, '$.document.rounds') = ? ORDER BY v DESC LIMIT 1",
  params: [id, rounds],
});

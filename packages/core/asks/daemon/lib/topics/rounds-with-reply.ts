import type { AgendaRound } from '../../../contract/v2/index.ts';
import type { AskDb } from '../store/rows.ts';
import { type StoredAgenda, closedAsOf } from './service-parts.ts';

/**
 * The rounds as a reader sees them: the owner's reply is stamped on the round it answered, and stays there once the agenda is archived. Only a real
 * answer is a reply (a dismissal is not, and a dismissed agenda is read as one: `closedAs`).
 */
export const roundsWithReply = (row: AskDb, stored: Pick<StoredAgenda, 'rounds'>): readonly AgendaRound[] =>
  stored.rounds.map(
    (round, index): AgendaRound =>
      index === stored.rounds.length - 1 && closedAsOf(row) === 'answered' && round.reply === undefined
        ? {
            ...round,
            reply: {
              at: row.closed_at as never,
              by: row.answered_by ?? 'owner',
              answer: JSON.parse(row.answer_json as string) as never,
            },
          }
        : round,
  );

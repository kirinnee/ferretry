/**
 * THE FERRETS THAT WAIT ON THE OWNER, from the rows that wait on the owner (`in: 'me'`): one row per ferret, with how many,
 * what the oldest asks and when the newest was raised. A machine's own asks (raised by no ferret) belong to no ferret's row.
 * Pure: the panel, the badge and `ferrets.needs-you` all read the same rows through it.
 */

import type { AskRow } from '../../contract/index.ts';
import { groupOf } from './group-asks.ts';

export interface NeedsYouFerret {
  readonly ferret: string;
  /** How many asks of this ferret wait on the owner. */
  readonly count: number;
  /** The oldest question's title, or the oldest notice's when nothing is asked: the one a tap opens. */
  readonly ask: string;
  /** Its id. */
  readonly first: string;
  /** Only notices wait: there is something to read and a Got it to press, no question. */
  readonly onlyTells: boolean;
  /** When the newest was raised. */
  readonly latestAt: string;
}

/** Every ferret with an ask on the owner's turn, newest `latestAt` first. */
export const needsYouFerrets = (rows: readonly AskRow[]): readonly NeedsYouFerret[] => {
  const byFerret = new Map<string, AskRow[]>();
  for (const row of rows) {
    if (row.from === undefined || row.state !== 'open' || groupOf(row) !== 'needs-you') continue;
    byFerret.set(row.from, [...(byFerret.get(row.from) ?? []), row]);
  }
  return [...byFerret]
    .map(([ferret, asks]) => {
      const questions = asks.filter(row => row.type !== 'notice');
      const oldest = (questions.length > 0 ? questions : asks).reduce((a, b) => (b.at < a.at ? b : a));
      const latestAt = asks.reduce((latest, row) => (row.at > latest ? row.at : latest), oldest.at);
      return {
        ferret,
        count: asks.length,
        ask: oldest.title,
        first: oldest.id,
        onlyTells: questions.length === 0,
        latestAt,
      };
    })
    .sort((a, b) => b.latestAt.localeCompare(a.latestAt));
};

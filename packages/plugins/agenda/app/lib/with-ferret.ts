/**
 * AFTER A REPLY THE ITEM IS WITH ITS FERRET (docs/agenda.md "After a reply"): which items are, its states in words, and which words on an item reach a ferret at all.
 * The machine says it on the row (`reply`); until it has the reply, this device says it from its own outbox (`ask-answers.ts`).
 *
 * NOTHING OF IT STANDS IN THE INBOX, in no list and no number (but for Done, while its ferret stands stopped): it is named on the item's own page, in the list of its ferret and by the search.
 */

import { isHarnessPromptKey } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../contract/index.ts';

/** "Awaiting Mira", then "Mira is working on it"; on one that is open still, "Mira was stopped before it finished". */
export const repliedWords = (reply: Pick<NonNullable<AskRow['reply']>, 'state'>, name: string | undefined): string =>
  reply.state === 'working'
    ? `${name ?? 'Your ferret'} is working on it`
    : reply.state === 'stopped'
      ? `${name ?? 'Your ferret'} was stopped before it finished`
      : `Awaiting ${name ?? 'your ferret'}`;

/** What a person reads of an item to know whether its ferret can read words. */
type Asked = Partial<Pick<AskRow, 'type' | 'harnessPrompt' | 'raisedBy' | 'raiser'>> & {
  readonly raiseKey?: string | null | undefined;
};

/** The ferret stands in a dialog of its own program (a tool permission, a question only the terminal answers): words would lie in its queue until the press. */
export const inDialog = ({ harnessPrompt, raiseKey }: Asked): boolean =>
  harnessPrompt === true || isHarnessPromptKey(raiseKey);

/** What a sign-in, a code and a password are raised by: nobody types words into them. */
const NO_READER: ReadonlySet<string | undefined> = new Set(['logins', 'accounts', 'vault']);

/** Whether the ferret can read words on this item NOW, as the machine judges it at the door. Where it can not, the item goes on waiting for the owner. */
export const ferretReads = (item: Asked): boolean =>
  item.type !== 'input' &&
  item.type !== 'topic' &&
  !inDialog(item) &&
  !(item.raisedBy === 'daemon' && NO_READER.has(item.raiser));

/** Why an item stays although the owner wrote on it, where a dialog is the reason. */
export const staysWords = (name: string | undefined): string =>
  `Your words are in the chat. This stays: ${name ?? 'the ferret'} stands still in a dialog and reads nothing before your press.`;

/** An item this device replied to, as it stands from the press on. */
export interface GivenReply {
  readonly row: AskRow;
  /** When the machine took it (epoch ms); nothing while it is on its way. */
  readonly landed: number | undefined;
}

/**
 * What is with a ferret as it stands now, the last reply first: the machine's rows, and what this device has sent and the machine's list does not hold yet. Once the
 * machine has taken a reply its own list decides, from the first read after that on.
 */
export const withRows = (
  rows: readonly AskRow[],
  readAt: number | undefined,
  mine: readonly GivenReply[],
): readonly AskRow[] => {
  const known = new Set(rows.map(row => row.id));
  const early = mine.filter(
    ({ row, landed }) => !known.has(row.id) && (landed === undefined || readAt === undefined || readAt <= landed),
  );
  const replied = (row: AskRow): number => Date.parse(row.reply?.at ?? row.at);
  return [...early.map(({ row }) => row), ...rows].sort((a, b) => replied(b) - replied(a));
};

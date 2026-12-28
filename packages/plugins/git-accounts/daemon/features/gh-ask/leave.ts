/**
 * "ALLOW IT FOR A WHILE" (docs/secrets.md): a yes that also lets a ferret's LATER commands of one row through, in one repository, for an hour
 * or until midnight. The leave is the person's answer itself, read from the agenda at every command: what is on disk only says which question
 * to look at, so a file somebody writes opens nothing.
 */
import {
  dayEndMark,
  GH_FOR_HOUR,
  GH_FOR_TODAY,
  GH_HOUR_MS,
  GH_LEAVE_QUESTION_KEY,
  GH_QUESTION_KEY,
  MAX_OPTION_DETAIL,
} from '@ferretry/core-asks/contract/v2';
import { ASKING_ROWS, GH_ROWS, type GhLeave, type GhRow } from '../../../contract/index.ts';
import { hashOf } from './book.ts';
import { Reader, type ReadRepository, take } from './reader.ts';

/** Its words and its length are the agenda's too: the page says the end on the button. */
export const FOR_HOUR = GH_FOR_HOUR;
export const FOR_TODAY = GH_FOR_TODAY;

/**
 * THE CLOSED LIST. A command that is not here is asked every time, so a new one is closed until somebody adds it; with one of the flags
 * behind it, it is asked every time too: a review that approves or asks for changes counts as the person's own, a deleted branch is gone, another base is another change.
 */
const LEAVABLE: Readonly<Record<string, readonly string[]>> = {
  'pr create': [],
  'pr edit': ['--base'],
  'pr comment': [],
  'pr review': ['--approve', '--request-changes'],
  'pr close': ['--delete-branch'],
  'pr reopen': [],
  'pr ready': [],
  'pr lock': [],
  'pr unlock': [],
  'issue create': [],
  'issue edit': [],
  'issue comment': [],
  'issue close': [],
  'issue reopen': [],
  'issue lock': [],
  'issue unlock': [],
  'issue pin': [],
  'issue unpin': [],
  'run cancel': [],
  'label create': [],
  'label edit': [],
  // `gh pr update-branch`, as the daemon rewrote it.
  'api -X': [],
};
/** What is asked each time all the same: the WHOLE list, for it stands under the button, and nobody may think that the rest is allowed. */
const EVERY_TIME: Readonly<Partial<Record<GhRow, string>>> = {
  work: ' Never approving, asking for changes, another base, deleting a branch or running again.',
};

/** What a long yes to this command would open; `undefined`: it is asked every time. Who can see the repository is read now. */
export async function leaveFor(
  command: Omit<GhLeave, 'row' | 'seenBy' | 'account'> & {
    readonly account: { readonly id: GhLeave['account'] };
    readonly argv: readonly string[];
    readonly rows: readonly GhRow[];
  },
  get: ReadRepository,
): Promise<GhLeave | undefined> {
  const row = ASKING_ROWS.find(each => each === command.rows[0]);
  const name = `${command.argv[0]} ${command.argv[1]}`;
  if (row === undefined || command.rows.length > 1 || !Object.hasOwn(LEAVABLE, name)) return undefined;
  const taken = take(command.argv);
  if (LEAVABLE[name]?.some(flag => taken.value(flag) !== undefined) === true) return undefined;
  const { seenBy } = await new Reader(get).repository();
  return { project: command.project, account: command.account.id, repo: command.repo, seenBy, row };
}

/** What a question that can give this leave has right after `gh-ask:`. The agenda keeps it with the question, where no ferret writes. */
const leaveMark = (ferret: string, { project, account, repo, seenBy, row }: GhLeave): string =>
  `${GH_LEAVE_QUESTION_KEY.slice(GH_QUESTION_KEY.length)}${hashOf(['gh-leave', ferret, project, account, repo, seenBy, row])}:`;
export const leaveKey = (ferret: string, leave: GhLeave): string => `${GH_QUESTION_KEY}${leaveMark(ferret, leave)}`;

/** What such a question carries in its raise key: the leave, then when this computer's day ends. */
export const askedMark = (ferret: string, leave: GhLeave, midnight: number): string =>
  `${leaveMark(ferret, leave)}${dayEndMark(midnight)}`;

/** The next midnight on this computer's clock. */
export const midnightAfter = (ms: number): number => new Date(ms).setHours(24, 0, 0, 0);

/** When a yes given at `at` with this button ends; `undefined`: it is no long yes. */
export const endOf = (choice: string | undefined, at: number, midnight: (ms: number) => number): number | undefined =>
  choice === FOR_HOUR ? at + GH_HOUR_MS : choice === FOR_TODAY ? midnight(at) : undefined;

/** The long buttons. In the last hour of the day "today" would be the shorter one, so it is not offered. */
export const longButtons = (now: number, midnight: (ms: number) => number): readonly string[] =>
  midnight(now) - now > GH_HOUR_MS ? [FOR_HOUR, FOR_TODAY] : [FOR_HOUR];

const READ_BY_ALL = ' Everybody can read what it writes at once, before you do.';

/** How far a long yes goes, whole, under the button itself. A repository too long to stand here stands right above, in what is sent. */
export function leaveScope({ row, seenBy }: GhLeave, repo: string): string {
  const said = (where: string): string =>
    `Also what comes later in ${GH_ROWS[row].name} in ${where}.${EVERY_TIME[row] ?? ''}${seenBy === 'everybody' ? READ_BY_ALL : ''}`;
  const whole = said(repo);
  return whole.length <= MAX_OPTION_DETAIL ? whole : said('this repository');
}

/** What the long buttons open, for who wants to read more. */
export const leaveLines = ({ row }: GhLeave, buttons: readonly string[], repo: string): readonly string[] => [
  `- **${buttons.join('** or **')}** also lets through what this ferret does later in “${GH_ROWS[row].name}” in ${repo}, without asking.${EVERY_TIME[row] ?? ''}`,
  ...(buttons.includes(FOR_TODAY) ? ['- **For today** ends at the next midnight of the ferret’s computer.'] : []),
  '- You can take it back at any time: Settings, GitHub.',
];

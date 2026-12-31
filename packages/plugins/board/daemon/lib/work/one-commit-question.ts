/**
 * ONE FERRET HAS ONE "COMMIT IT OR LEAVE IT" (docs/board.md "A job's result reaches the owner"). Git answers for the whole folder, so a second small change there would ask the
 * same thing once more. The question stays on the item that asked it first and names what it is for too; the later item says where it is asked. One in the ferret's own
 * words is never changed: there the ferret is told to name the other change itself. Pure: the words and how they are read back. The service is `commit-question-service.ts`.
 */
import { type AgendaRound, paragraphs } from '@ferretry/core-asks/contract/v2';
import { COMMIT_IT, COMMIT_NEED, NOT_COMMITTED, offersCommit } from './not-committed.ts';

/** An open item as he reads it now, as far as this question goes. */
export interface ShownItem {
  readonly id: string;
  /** The ferret that raised it. */
  readonly by: string;
  readonly title: string;
  /** Where it stands: the program's line is the first paragraph, its question the last one. */
  readonly now: string;
  readonly action: AgendaRound['action'] | undefined;
  readonly tasks: readonly string[];
}

const ALSO = `${COMMIT_NEED} Your answer also covers: `;
/** A longer question is cut where its ferret reads it beside the press, and no longer read in one look: the next change is asked about on its own item. */
export const MAX_NEED = 300;
const NAME = 60;

/** What a change is called in the question of another item: that item's title, on one line and without what separates two names. */
export const nameOfChange = (title: string): string => {
  const line = title
    .replace(/\s+/gu, ' ')
    .replaceAll(';', ',')
    .trim()
    .replace(/[.…]+$/u, '');
  return line.length <= NAME ? line : `${line.slice(0, NAME - 1).trimEnd()}…`;
};

export const needCovering = (names: readonly string[]): string =>
  names.length === 0 ? COMMIT_NEED : `${ALSO}${names.join('; ')}.`;

/** The program's own question on this item and what else it covers; `undefined`: it asks something else, or in the ferret's own words, which are the ferret's. */
export const questionOn = (
  item: Pick<ShownItem, 'now' | 'action'>,
): { readonly need: string; readonly names: readonly string[] } | undefined => {
  const need = paragraphs(item.now).at(-1);
  if (need === undefined || item.action?.type !== 'choice') return undefined;
  if (!item.action.options.some(option => option.id === COMMIT_IT)) return undefined;
  if (need === COMMIT_NEED) return { need, names: [] };
  return need.startsWith(ALSO) && need.endsWith('.')
    ? { need, names: need.slice(ALSO.length, -1).split('; ') }
    : undefined;
};

/** Whether an item asks about a commit, in the program's words or in its ferret's own. */
export const asksCommit = (item: Pick<ShownItem, 'action'>): boolean =>
  item.action?.type === 'choice' && offersCommit(item.action.options.map(option => option.label));

/** What a ferret reads beside a message while such a question waits: where another change goes. */
export const anotherChangeWord = (item: ShownItem): string =>
  `^${item.id} asks the owner whether to commit. Another change they want now goes on an item of its own, as a Got it: ${
    questionOn(item) === undefined
      ? `name it on ^${item.id} too, so one answer counts for all of them.`
      : `^${item.id} then asks for that one too.`
  }`;

/** The line on the later item. */
export const askedOnLine = (item: string): string =>
  `${NOT_COMMITTED.slice(0, -1)}: ^${item} asks whether to commit it.`;

const ASKED_ON = /^The change lies in the folder, not committed: \^(A\d+) asks whether to commit it\.$/u;

/** Which item asks for this one too, and the line that says so. */
export const askedOn = (item: Pick<ShownItem, 'now'>): { readonly line: string; readonly item: string } | undefined => {
  const line = paragraphs(item.now)[0];
  const id = line === undefined ? undefined : ASKED_ON.exec(line)?.[1];
  return line === undefined || id === undefined ? undefined : { line, item: id };
};

/** What a ferret is told about WHERE the owner sees a question for a yes (docs/board.md "The question for the yes is SEEN"). Pure. */
import { formatTaskRef, type TaskId } from '../../../contract/index.ts';

/** The open item the question stands on with its button, or that nobody sees it. `alsoAsks`: the item has a "Build it" of its own beside it. */
export type SeenNow = { readonly item: string; readonly alsoAsks?: string } | 'nowhere';

/** The one thing to do about a question no item shows, with its commands. */
export const putItUp = (id: TaskId): string =>
  `Put \`links: {tasks: [${id}]}\` into the item it belongs to (fy agenda show <id> --yaml > f, edit f, fy agenda put <id> --file f), or into a new one (fy agenda add --file f). The whole text and Approve then stand on that item by themselves: write no yes or no of your own for it.`;

export const yesCommand = (of: 'spec' | 'design', id: TaskId): string =>
  `fy task approve ${id}${of === 'design' ? ' --design' : ''}`;

/**
 * What a ferret is told about a yes that is its own to give (docs/board.md "Who says yes to a plan"): the three ways, with their commands. `helper`: it was
 * started by another ferret, and that one decides.
 */
export const yoursToSay = (
  of: 'spec' | 'design',
  id: TaskId,
  seen: SeenNow | undefined,
  helper = false,
): string => {
  if (helper) return `Your lead decides who says yes: tell it that the ${of} is ready, and say none yourself.`;
  const yes = yesCommand(of, id);
  const own = `say yes yourself (${yes}), or let another ferret read it first and then say it (${yes} --note "<who read it, and why it is right>")`;
  if (seen !== undefined && seen !== 'nowhere') {
    const shown =
      seen.alsoAsks === undefined
        ? `The owner sees it, with Approve, on the item ^${seen.item}: wait for their press.`
        : seenSentence(id, seen);
    return `${shown} If the choice is not really theirs, ${own}.`;
  }
  return `You decide who says yes: ${own}.${seen === undefined ? '' : ` Is the choice really the owner's? Then show it to them: ${putItUp(id)}`}`;
};

/** What the answer of the command that wrote a plan or a design says. `undefined`: the question stands alone, or nobody could look. */
export const seenSentence = (id: TaskId, seen: SeenNow | undefined): string => {
  if (seen === undefined) return 'Raise no second question about it.';
  if (seen !== 'nowhere' && seen.alsoAsks !== undefined)
    return `The owner sees it now, with Approve, on the item ^${seen.item}, and that item asks "${seen.alsoAsks}" of its own beside it. If it is the same question, write the item again as \`type: got-it\`, without options: Approve is its button. If it asks for anything else, say in its answers what.`;
  return seen === 'nowhere'
    ? `The owner does NOT see it yet: no open item of yours names ${formatTaskRef({ id })}. ${putItUp(id)}`
    : `The owner sees it now, with Approve, on the item ^${seen.item}: raise no second question about it.`;
};

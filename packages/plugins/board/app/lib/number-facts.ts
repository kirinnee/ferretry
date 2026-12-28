import type { ItemNumberFacts } from '@ferretry/app/ui';

/**
 * WHAT THE SMALL CARD ON A TASK'S NUMBER SAYS: where it stands (the lane the page already names, when it names one), whether it needs the
 * owner (the board's own `needs-you` badge: a task always says, so this is never left out), and that a private task shows its number only.
 */
export const taskNumberFacts = (
  task: { readonly badges?: readonly string[] | undefined; readonly visibility?: string | undefined },
  lane?: string,
): ItemNumberFacts => ({
  ...(lane === undefined || lane === '' ? {} : { stands: lane }),
  needsYou: task.badges?.includes('needs-you') === true,
  ...(task.visibility === 'private' ? { isPrivate: true } : {}),
});

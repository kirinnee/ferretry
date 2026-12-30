import type { AgendaRead, AskRef, OwnerDecision } from '../../../contract/v2/index.ts';

interface DecisionReads {
  readAgenda(ref: AskRef): Promise<AgendaRead | undefined>;
  /** The ferrets of a task: who holds it, then who works on it. */
  ferretsOf(task: string): Promise<readonly string[]>;
}

/**
 * WORK THAT STANDS STILL UNTIL THE OWNER DECIDES: an open item on the owner's turn that offers a choice (or a form) and is about a task. A plugin
 * stores such an item from no ferret (it is about one, or about the machine), so the task stands only in its links. A result that only wants a Got it is none,
 * and neither is a ferret's own item (it has a lead). Nor is a question that is seen on an item of its ferret only: until one shows it a tap would open
 * nothing, and from then on it is that item that calls the owner, as every item of a ferret does.
 */
export async function decisionOf(reads: DecisionReads, ref: AskRef): Promise<OwnerDecision | undefined> {
  const read = await reads.readAgenda(ref);
  if (read === undefined || read.state !== 'open' || read.waiting !== 'owner' || read.lead !== undefined)
    return undefined;
  if (read.onItemOnly === true) return undefined;
  if (read.action.type !== 'choice' && read.action.type !== 'form') return undefined;
  const [task] = read.agenda.links.tasks;
  if (task === undefined) return undefined;
  // Who works on it, else who holds it. A board that cannot say it never keeps the decision from the owner.
  const ferret = (await reads.ferretsOf(task).catch(() => [])).at(-1);
  return ferret === undefined ? {} : { ferret };
}

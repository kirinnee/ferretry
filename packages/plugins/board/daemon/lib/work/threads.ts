/**
 * The thread a new task is made to carry out (`fy task new --thread <ask>`): the rule moved out of the board service (Work wiring E7b) so
 * the service only calls it.
 *
 * "One thread, one task" holds for an ordinary thread: an open item on the caller's own agenda, raised by the caller, neither a gate nor a
 * notice, linked to no task yet, and it becomes the new task's own. A TOPIC is one thread of MANY top-level tasks and nothing is linked on
 * it: the new task carries the topic itself (`task.topic`), and its Work block is put on it at triage.
 */
import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import { type AskRef, type TaskRef, formatTaskRef } from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardThreads } from '../board/ports.ts';

/** The thread a create names, once it is judged: whose ask it is. */
export interface ThreadClaim {
  readonly ref: AskRef;
  /** The topic the thread's agenda is on: the new task is put on it. */
  readonly topic?: AskRef;
}

/** The thread a new task is made to carry out, when it names one. Throws the refusal. */
export const requireThread = async (
  threads: BoardThreads | undefined,
  caller: BoardCaller,
  named: string | undefined,
): Promise<ThreadClaim | undefined> => {
  if (named === undefined) return undefined;
  const ref = `${ASK_REFERENCE_SIGIL}${named}`;
  if (caller.kind !== 'ferret') {
    throw new BoardError('invalid', `--thread names a thread on a ferret's own asks; ${ref} is not yours to name`);
  }
  const item = await threads?.open(caller.ferret, named).catch(() => undefined);
  if (item === undefined) throw new BoardError('invalid', `${ref} is not an open ask of yours`);
  if (item.raisedBy !== 'ferret' || item.raisedByFerret !== caller.ferret) {
    throw new BoardError('invalid', `${ref} is not an ask you raised`);
  }
  if (item.gate || item.notice) {
    throw new BoardError('invalid', `${ref} is not a thread: a gate ask or a notice carries no task`);
  }
  const claimed: AskRef = { ferret: caller.ferret, id: named };
  if (item.topic === true) return { ref: claimed, topic: claimed };
  if (item.card !== null) {
    throw new BoardError('invalid', `${ref} is already linked to ${formatTaskRef(item.card)}: one thread, one task`);
  }
  return {
    ref: claimed,
    ...(item.topicId === undefined ? {} : { topic: { ferret: caller.ferret, id: item.topicId } }),
  };
};

/**
 * The thread becomes the new task's own: linked, nothing else (the task stays as external as any other).
 */
export const linkThread = async (
  threads: BoardThreads | undefined,
  claim: ThreadClaim | undefined,
  task: TaskRef,
): Promise<void> => {
  if (claim === undefined || threads === undefined) return;
  const { ref } = claim;
  const why = await threads.link(ref.ferret, ref.id, task).then(
    linked => (linked.ok ? undefined : linked.message),
    () => 'its asks could not be read',
  );
  if (why === undefined) return;
  throw new BoardError(
    'invalid',
    `${ASK_REFERENCE_SIGIL}${ref.id} was not linked to the new task, which was created without it: ${why}`,
  );
};

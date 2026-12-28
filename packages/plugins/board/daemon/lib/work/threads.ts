/**
 * The thread a new task is made to carry out (`fy task new --thread <ask>`): the rule moved out of the board service (Work wiring E7b) so
 * the service only calls it.
 *
 * "One thread, one task" holds for an ordinary thread: an open item on the caller's own agenda, raised by the caller, neither a gate nor a
 * notice, linked to no task yet, and it becomes the new task's own. A TOPIC is one thread of MANY top-level tasks and nothing is linked on
 * it: the new task carries the topic itself (`task.topic`), and its Work block is put on it at triage.
 */
import { ASK_REFERENCE_SIGIL, topicReference } from '@ferretry/core-asks/contract/v2';
import { type AskRef, type Task, type TaskRef, factsOf, formatTaskRef } from '../../../contract/index.ts';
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
  flag = '--thread',
): Promise<ThreadClaim | undefined> => {
  if (named === undefined) return undefined;
  const ref = `${ASK_REFERENCE_SIGIL}${named}`;
  if (caller.kind !== 'ferret') {
    throw new BoardError('invalid', `${flag} names a thread on a ferret's own asks; ${ref} is not yours to name`);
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
 * From when on what the owner said on the task's topic is about this task too, when it was put there at its triage or by a move. What he said there before was about
 * something else, so only an item that NAMES the task counts from before. `undefined`: it was made on its topic. A fact of the task, never read off its story.
 */
export const putOnTopicAt = (task: Pick<Task, 'facts'>): string | undefined => factsOf(task).topicAt;

/**
 * Whether the owner named the topic of this TOP task and has said yes to no plan of it yet. What he said on that topic (its "keep going on its own", an idea he
 * pinned) was said to the ferret that raised it and about its work, so until his first yes here every plan of this task comes to him.
 */
export const waitsForHisFirstYes = (top: Pick<Task, 'facts' | 'work' | 'history'>): boolean =>
  factsOf(top).topicNamed === true &&
  top.work.spec?.approved?.via !== 'owner' &&
  !top.history.some(event => event.type === 'spec-approved' && event.via === 'owner');

/** Why such a plan comes to the owner although the topic itself says to go on: the topic's own word is not the reason, and is not given as one. */
export const NO_FIRST_YES = 'the owner has not said yes to a plan of this task yet';

/** Whether the task stands on a topic its ferret did not raise: there only an item that NAMES the task is about it. */
export const isOnNamedTopic = (task: Pick<Task, 'facts'>): boolean => factsOf(task).topicNamed === true;

/** Whether the owner's own message names an open topic a ferret did not raise. */
export interface NamedTopics {
  /** The topic as a task keeps it, when it is the one that is named; else why not, in words the ferret reads. Throws when it cannot be read. */
  named(ferret: string, task: Task, topic: string): Promise<{ readonly ref: AskRef } | { readonly why: string }>;
}

/** The topic of a triage, and whether it is one the owner named. */
export interface TriageTopic {
  readonly ref: AskRef;
  readonly named: boolean;
}

/** Why `task` can be put on no topic (`fy task triage --topic`), or nothing: it stands on none and is under no other task. */
export const topicTaken = (task: Task, wanted: string): string | undefined => {
  if (task.parent !== null)
    return `${formatTaskRef(task)} is on the topic of ${formatTaskRef(task.parent)}, the task above it: leave --topic out`;
  const stands = (task.work.topic ?? task.topic)?.id;
  if (stands === undefined || stands === wanted) return undefined;
  return `${formatTaskRef(task)} is on ${topicReference(stands)} already: leave --topic out (\`fy topic move ${topicReference(stands).replace(/^#/u, '')} ${task.id} --to ${topicReference(wanted).replace(/^#/u, '')}\` moves it)`;
};

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The topic a triage puts the task on: an open one the ferret raised itself, as `--thread` takes it, or one that is there already and that the owner's own message
 * names. Throws the refusal, which says the way on: the whole triage is refused with it.
 */
export const requireTopic = async (
  threads: BoardThreads | undefined,
  caller: BoardCaller,
  task: Task,
  named: string | undefined,
  older?: NamedTopics,
): Promise<TriageTopic | undefined> => {
  if (named === undefined) return undefined;
  const taken = topicTaken(task, named);
  if (taken !== undefined) throw new BoardError('invalid', taken);
  if ((task.work.topic ?? task.topic)?.id === named) return undefined;
  if (caller.kind === 'ferret') {
    // Not read is not "there is none": the same command may be right in a moment.
    const notRead = (error: unknown): never => {
      throw new BoardError(
        'blocked-by',
        `whether ${formatTaskRef(task)} belongs on ${topicReference(named)} cannot be read right now (${said(error)}): run the same command again in a moment, or triage without --topic and ask in your item`,
      );
    };
    const item = await threads?.open(caller.ferret, named).catch(notRead);
    if (item === undefined || item.raisedBy !== 'ferret' || item.raisedByFerret !== caller.ferret) {
      const found = item?.topic === true ? await older?.named(caller.ferret, task, named).catch(notRead) : undefined;
      if (found !== undefined && 'ref' in found) return { ref: found.ref, named: true };
      throw new BoardError(
        'invalid',
        `${found?.why ?? `${topicReference(named)} is not an open topic you raised`}: triage without --topic, and ask in your item whether ${formatTaskRef(task)} belongs there`,
      );
    }
  }
  const claim = await requireThread(threads, caller, named, '--topic');
  if (claim?.topic?.id !== named)
    throw new BoardError('invalid', `${ASK_REFERENCE_SIGIL}${named} is no topic (see \`fy topic ls\`)`);
  return { ref: claim.topic, named: false };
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

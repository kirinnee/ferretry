/**
 * When a split may move tasks (Work wiring E7b). Pure: the caller hands over what Asks and the board say, and gets back the refusal
 * sentence or `null`.
 *
 * A ferret that judges a topic too big SUGGESTS a split: it raises ONE agenda on the topic ("Split <x> into <new title>?", the tasks that
 * would move, Split / Not now). Only the owner's yes lets the ferret move them; the owner may move tasks without an agenda, because the
 * yes is theirs to give. The new topic is made for the tasks it receives (a split makes a topic, it does not merge into one that has
 * work of its own), so a topic that already holds a task the split does not name is refused.
 */
import { askReference as ask, isOwner, type AgendaRead, type TopicRead } from '@ferretry/core-asks/contract/v2';
import { type Task, type TaskId, SPLIT_YES, formatTaskRef, splitAgendaTitle } from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';

export interface SplitRefusal {
  readonly code: 'forbidden' | 'invalid';
  readonly message: string;
}

const refuse = (code: SplitRefusal['code'], message: string): SplitRefusal => ({ code, message });

type TopicFacts = {
  readonly id: string;
  readonly state: TopicRead['state'];
  readonly lead?: string | undefined;
  readonly title: string;
};

export interface SplitFacts {
  readonly caller: BoardCaller;
  /** The topic the tasks leave, and the one they join (as Asks reads them). */
  readonly from: TopicFacts;
  readonly to: TopicFacts;
  /** The tasks named, as the board holds them, and the ask id of the topic each is on. */
  readonly named: readonly {
    readonly id: TaskId;
    readonly parent: Task['parent'];
    readonly topicAsk: string | undefined;
  }[];
  /** The top tasks that are on the target topic now. */
  readonly onTo: readonly TaskId[];
  /** The agenda the request names, as Asks reads it; `undefined` when none was named. */
  readonly agenda: AgendaRead | undefined;
}

/** The owner's yes in an agenda: its current round was answered by the owner with the option `split`. */
const ownerSaidSplit = (agenda: AgendaRead): boolean => {
  const reply = agenda.agenda.rounds.at(-1)?.reply;
  return (
    agenda.closedAs === 'answered' &&
    reply !== undefined &&
    isOwner(reply.by) &&
    reply.answer.effect === 'choose' &&
    reply.answer.choice === SPLIT_YES
  );
};

/** The version an etag names (`A5.v3` is 3), or `undefined` for one that names none. */
const versionOf = (etag: string): number | undefined => {
  const digits = /\.v(\d+)$/u.exec(etag)?.[1];
  return digits === undefined ? undefined : Number(digits);
};

/**
 * Whether the agenda is still as it was when the owner answered it. The reply carries the version it was given at; the answer is the
 * ONE write after it (and archiving the answered agenda, when retention did, one more). Any other write since moved the words, the
 * links or the rounds the yes was about, so it is no yes to them. An answer that names no version, or an etag that names none, is
 * no proof either.
 */
const unchangedSinceReply = (agenda: AgendaRead): boolean => {
  const answer = agenda.agenda.rounds.at(-1)?.reply?.answer;
  const given = answer?.version;
  const now = versionOf(agenda.etag);
  if (given === undefined || now === undefined) return false;
  return now === given + 1 + (agenda.state === 'archived' ? 1 : 0);
};

/** Why this split may not run, or `null` when it may. */
export const splitRefusal = (facts: SplitFacts): SplitRefusal | null => {
  const { caller, from, to, named, onTo, agenda } = facts;
  if (from.id === to.id) return refuse('invalid', `a split moves tasks to ANOTHER topic: ${ask(from.id)} is both`);
  if (to.state !== 'open') return refuse('invalid', `${ask(to.id)} is archived: a split joins an open topic`);
  for (const task of named) {
    if (task.parent !== null)
      return refuse(
        'invalid',
        `${formatTaskRef(task)} is inside another task: a split moves top tasks, and their children follow`,
      );
    if (task.topicAsk !== from.id && task.topicAsk !== to.id)
      return refuse('invalid', `${formatTaskRef(task)} is not on ${ask(from.id)}`);
  }
  const asked = new Set(named.map(task => task.id));
  const stray = onTo.find(id => !asked.has(id));
  if (stray !== undefined)
    return refuse(
      'invalid',
      `${ask(to.id)} already holds ${formatTaskRef({ id: stray })}, which this split does not name: a split makes a new topic for the tasks it moves`,
    );
  if (caller.kind === 'owner') return null;
  if (caller.kind !== 'ferret' || from.lead !== caller.ferret || to.lead !== caller.ferret)
    return refuse(
      'forbidden',
      `only the owner, or the lead of ${ask(from.id)} and ${ask(to.id)} with the owner’s yes, moves a topic’s tasks`,
    );
  if (agenda === undefined)
    return refuse(
      'forbidden',
      `moving tasks needs the owner’s yes: name the agenda that asked “${splitAgendaTitle(from.title, to.title)}”`,
    );
  if (agenda.topic !== from.id)
    return refuse('forbidden', `${ask(agenda.id)} was asked on ${ask(agenda.topic)}, not on ${ask(from.id)}`);
  if (agenda.agenda.title !== splitAgendaTitle(from.title, to.title))
    return refuse(
      'forbidden',
      `${ask(agenda.id)} did not ask to split ${ask(from.id)} into “${to.title}”: it asked “${agenda.agenda.title}”`,
    );
  if (!ownerSaidSplit(agenda))
    return refuse('forbidden', `the owner has not said yes to ${ask(agenda.id)} (it must be answered “Split”)`);
  if (!unchangedSinceReply(agenda))
    return refuse(
      'forbidden',
      `${ask(agenda.id)} was changed after the owner said yes to it: the yes covers the agenda as it was answered, so ask again`,
    );
  const shown = new Set(agenda.agenda.links.tasks);
  const unasked = named.find(task => !shown.has(task.id));
  return unasked === undefined
    ? null
    : refuse('forbidden', `${formatTaskRef(unasked)} was not among the tasks ${ask(agenda.id)} showed the owner`);
};

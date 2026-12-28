/**
 * THE ANSWER OF A DISCOVERY, as pure rules (docs/board.md "The end of a Discovery"): what it stores, and which next tasks are new. A Discovery is finished with
 * its answer: by `fy task answer`, or by a plain "done" whose words are the answer then, so nobody is stuck and nobody reads "done" with nothing found.
 */
import {
  MAX_ANSWER_LENGTH,
  type NextTask,
  type Task,
  type WorkAnswer,
  type WorkBlock,
} from '../../../contract/index.ts';
import { isQuick } from './quick-path.ts';

/** The most answers kept beside the one a person's yes ended the Discovery with. */
const LATER_KEPT = 5;

/** The words of a done or a move as an answer; nothing when there are none. */
export const answerOf = (words: string | null | undefined, now: string, by: string): WorkAnswer | undefined => {
  const text = (words ?? '').trim().slice(0, MAX_ANSWER_LENGTH);
  return text === '' ? undefined : ({ text, at: now, by } as WorkAnswer);
};

/** The block of a Discovery that ends, with `words` as its answer when it has none. `by`: the ferret, or the owner. */
export const withAnswer = (work: WorkBlock, words: string | null | undefined, now: string, by = 'owner'): WorkBlock => {
  if (work.kind !== 'find-out' || work.answer !== undefined) return work;
  const answer = answerOf(words, now, by);
  return answer === undefined ? work : { ...work, answer };
};

/** Whether a person ended it (they said yes to its design, or moved it themselves): the text they read then stands. */
export const endedByPerson = (task: Pick<Task, 'work' | 'history'>): boolean =>
  task.work.stage === 'done' &&
  task.history.findLast(event => event.type === 'staged' && event.to === 'done')?.actor.kind === 'owner';

/** The answer after another one is written: it takes the place of the old one, or stands dated beside the one a person said yes to. */
export const nextAnswer = (task: Pick<Task, 'work' | 'history'>, fresh: WorkAnswer): WorkAnswer => {
  const before = task.work.answer;
  if (before === undefined || !endedByPerson(task)) return fresh;
  const { later: _later, ...one } = fresh;
  return { ...before, later: [...(before.later ?? []), one].slice(-LATER_KEPT) };
};

const named = (title: string): string => title.trim().replace(/\s+/gu, ' ').toLowerCase();

/** What the asked next tasks come to: the new ones, and what to say of each that is there already. The same command again makes nothing twice. */
export const freshNext = (
  asked: readonly NextTask[],
  there: readonly Task[],
): { readonly fresh: readonly NextTask[]; readonly said: readonly string[] } => {
  const fresh: NextTask[] = [];
  const said: string[] = [];
  for (const next of asked) {
    const twin = there.find(task => named(task.title) === named(next.title));
    if (twin === undefined) {
      if (!fresh.some(each => named(each.title) === named(next.title))) fresh.push(next);
      continue;
    }
    if (twin.dropped !== null)
      said.push(`"${next.title}" is &${twin.id}, and it was dropped: give the new one another title`);
    else if (twin.work.origin?.change !== undefined && twin.work.origin.change !== next.change)
      said.push(`"${next.title}" is &${twin.id} already, and its first line stands: "${twin.work.origin.change}"`);
  }
  return { fresh, said };
};

/** A Discovery that a plain "done" ends: its words are the answer. Without words it is not over, for nobody would know what was found. */
export const doneWithWords = (task: Task, words: string | undefined, now: string, ferret: string): Task =>
  isQuick(task) && task.work.kind === 'find-out' && task.work.stage === 'work'
    ? { ...task, work: withAnswer(task.work, words, now, ferret) }
    : task;

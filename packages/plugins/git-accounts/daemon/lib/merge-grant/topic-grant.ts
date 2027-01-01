/**
 * THE OWNER'S MERGE GRANT, PER TOPIC (D18, his words: "its pre-agenda/topic, let the LLM in charge decide the nuance"). "Keep
 * experimenting, running specs and merging on its own" on a topic (`autonomy: own`) IS the grant; inside it the lead decides
 * when to merge. Who may ask at all (a lead, in a project that does not say never) is the caller's rule and comes first, and
 * is no part of this consent. The judge's pass on the head is not asked for at all.
 *
 * It covers a pull request only when ALL of this holds, else the owner is asked as for any other merge:
 * - every task on this machine can be read, and at least one open task links the pull request;
 * - EVERY open task linking it is on a topic the owner let run on its own (one ungranted task is enough to ask: linking a pull
 *   request to a task of a granted topic does not carry another topic's work in with it);
 * - the lead holds each of those tasks, or the task above it.
 */
import type { MergeGrantFacts } from './port.ts';
import { type GrantRequest, linkedTasks, UNREAD } from './review-proof.ts';

export type TopicGrant =
  | { readonly granted: true; readonly tasks: readonly string[]; readonly topics: readonly string[] }
  | { readonly granted: false; readonly why: string };

const no = (why: string): TopicGrant => ({ granted: false, why });

async function judge(facts: MergeGrantFacts, request: GrantRequest): Promise<TopicGrant> {
  // Topics off for the ferret that wants to merge does here what Topics off on the computer does: its stored "own" grants nothing (and stays stored).
  if (!(await facts.topicsOn(request.ferret))) return no('Topics is off for you: the topic grant does not hold');
  const linked = await linkedTasks(facts, request);
  if (linked.tasks === undefined) return no(linked.why);
  const topics = new Set<string>();
  for (const task of linked.tasks) {
    if (task.topic === undefined) return no(`${task.id} is on no topic`);
    if ((await facts.autonomy(task.topic)) !== 'own')
      return no(`the owner has not let ${task.id}’s topic run on its own`);
    topics.add(task.topic);
    const above = task.parent === undefined ? undefined : await facts.task(task.parent);
    if (!task.holders.includes(request.ferret) && above?.holders.includes(request.ferret) !== true)
      return no(`you hold neither ${task.id} nor the task above it`);
  }
  return { granted: true, tasks: linked.tasks.map(task => task.id), topics: [...topics] };
}

/**
 * Whether the owner SAID "Ask me first" on the topic of a task that links the pull request, or something that might say so cannot be read:
 * the sentence for the lead then, else `undefined` (nothing written, so the lead decides). A topic with no word, no topic, no task and no
 * board are nothing written. Never rejects: a read that fails asks.
 */
export const topicAsks = async (facts: MergeGrantFacts, request: GrantRequest): Promise<string | undefined> => {
  try {
    if (!(await facts.topicsOn(request.ferret))) return undefined;
    const linked = await linkedTasks(facts, request);
    if (linked.tasks === undefined) return linked.nobody === true ? undefined : linked.why;
    for (const task of linked.tasks)
      if (task.topic !== undefined && (await facts.autonomy(task.topic)) === 'ask')
        return `the owner said "Ask me first" on ${task.id}’s topic`;
    return undefined;
  } catch {
    return UNREAD;
  }
};

/** Whether the owner's topic grant covers this merge now. Never rejects: a read that fails is no grant. */
export const topicGrant = async (facts: MergeGrantFacts, request: GrantRequest): Promise<TopicGrant> =>
  await judge(facts, request).catch(() => no(UNREAD));

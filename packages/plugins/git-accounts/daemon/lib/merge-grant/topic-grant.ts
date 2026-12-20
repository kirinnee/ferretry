/**
 * THE OWNER'S MERGE GRANT, PER TOPIC (D18, his words: "its pre-agenda/topic, let the LLM in charge decide the nuance"). "Keep
 * experimenting, running specs and merging on its own" on a topic (`autonomy: own`) IS the grant; inside it the lead decides
 * when to merge. Who may ask at all (a lead, in a project that does not say never) is the caller's rule and comes first.
 *
 * It covers a pull request only when ALL of this holds, else the owner is asked as for any other merge:
 * - every task on this machine can be read, and at least one open task links the pull request;
 * - EVERY open task linking it is on a topic the owner let run on its own (one ungranted task is enough to ask: linking a pull
 *   request to a task of a granted topic does not carry another topic's work in with it);
 * - the lead holds each of those tasks, or the task above it;
 * - the judge passed each of those tasks on exactly the head being merged.
 */
import { prUrlParts } from '@ferretry/plugin-board/contract';
import type { GrantTask, MergeGrantFacts } from './port.ts';

export interface GrantRequest {
  readonly ferret: string;
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly headSha: string;
}

export type TopicGrant =
  | { readonly granted: true; readonly tasks: readonly string[]; readonly topics: readonly string[] }
  | { readonly granted: false; readonly why: string };

const no = (why: string): TopicGrant => ({ granted: false, why });
const UNREAD = 'the board, the topic or the judge could not be read';

export const prUrlOf = (repo: string, number: number): string => `https://github.com/${repo}/pull/${String(number)}`;

const links = (task: GrantTask, request: GrantRequest): boolean =>
  task.prs.some(url => {
    const pr = prUrlParts(url);
    return pr !== null && pr.number === request.number && pr.repo.toLowerCase() === request.repo.toLowerCase();
  });

async function judge(facts: MergeGrantFacts, request: GrantRequest): Promise<TopicGrant> {
  const gate = await facts.gate(prUrlOf(request.repo, request.number));
  if (gate === undefined) return no('there is no board here to say which task this pull request belongs to');
  if (gate.unreadable) return no('a task on the board cannot be read, and it may link this pull request');
  const linking: GrantTask[] = [];
  for (const id of gate.unit) {
    const task = await facts.task(id);
    if (task === undefined) return no(`${id} cannot be read`);
    if (links(task, request)) linking.push(task);
  }
  if (linking.length === 0) return no('no open task on the board links this pull request');
  const topics = new Set<string>();
  for (const task of linking) {
    if (task.topic === undefined) return no(`${task.id} is on no topic`);
    if ((await facts.autonomy(task.topic)) !== 'own')
      return no(`the owner has not let ${task.id}’s topic run on its own`);
    topics.add(task.topic);
    const above = task.parent === undefined ? undefined : await facts.task(task.parent);
    if (!task.holders.includes(request.ferret) && above?.holders.includes(request.ferret) !== true)
      return no(`you hold neither ${task.id} nor the task above it`);
    if (!(await facts.judgePassed(task.id, request.headSha)))
      return no(`the rounds have not passed ${task.id} on this commit`);
  }
  return { granted: true, tasks: linking.map(task => task.id), topics: [...topics] };
}

/** Whether the owner's topic grant covers this merge now. Never rejects: a read that fails is no grant. */
export const topicGrant = async (facts: MergeGrantFacts, request: GrantRequest): Promise<TopicGrant> =>
  await judge(facts, request).catch(() => no(UNREAD));

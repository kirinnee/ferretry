/**
 * DID THE JUDGE PASS WHAT IS BEING MERGED (D18: "the judge's pass on the current head still gates every merge"). This is
 * PROOF, not consent: it is asked of every ferret merge, whoever says yes, and no yes replaces it. It holds only when:
 * - every task on this machine can be read, and at least one open task links the pull request (under the spec that stands);
 * - the judge passed EVERY one of those tasks on exactly the head being merged, and GitHub's checks on it have passed.
 */
import { prUrlParts } from '@ferretry/plugin-board/contract';
import type { GrantTask, MergeGrantFacts } from './port.ts';

export interface GrantRequest {
  readonly ferret: string;
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly headSha: string;
  /** The branch it goes into, as GitHub names it now. Unknown: no proof. */
  readonly base?: string | undefined;
}

export type ReviewProof =
  | { readonly passed: true }
  /** `loopsOff`: no check of a commit exists on this machine, so the refusal names none. */
  | { readonly passed: false; readonly why: string; readonly loopsOff?: true };

/** The open tasks that link the pull request, or the sentence saying why that cannot be told. */
type Linked =
  | { readonly tasks: readonly GrantTask[]; readonly why?: undefined }
  | { readonly why: string; readonly tasks?: undefined };

export const UNREAD = 'the board, the topic or the judge could not be read';

export const prUrlOf = (repo: string, number: number): string => `https://github.com/${repo}/pull/${String(number)}`;

const links = (task: GrantTask, request: GrantRequest): boolean =>
  task.prs.some(url => {
    const pr = prUrlParts(url);
    return pr !== null && pr.number === request.number && pr.repo.toLowerCase() === request.repo.toLowerCase();
  });

export async function linkedTasks(facts: MergeGrantFacts, request: GrantRequest): Promise<Linked> {
  const gate = await facts.gate(prUrlOf(request.repo, request.number));
  if (gate === undefined) return { why: 'there is no board here to say which task this pull request belongs to' };
  if (gate.unreadable) return { why: 'a task on the board cannot be read, and it may link this pull request' };
  const linking: GrantTask[] = [];
  // Only the OPEN tasks that link the pull request: a closed child of the unit is finished work and never blocks a reviewed PR.
  for (const id of gate.linking) {
    const task = await facts.task(id);
    if (task === undefined) return { why: `${id} cannot be read` };
    if (links(task, request)) linking.push(task);
  }
  if (linking.length === 0) return { why: 'no open task on the board links this pull request' };
  return { tasks: linking };
}

async function prove(facts: MergeGrantFacts, request: GrantRequest): Promise<ReviewProof> {
  const off = facts.loopsOff?.() === true ? { loopsOff: true as const } : {};
  const linked = await linkedTasks(facts, request);
  if (linked.tasks === undefined) return { passed: false, why: linked.why, ...off };
  for (const task of linked.tasks)
    if (!(await facts.judgePassed(task.id, request.headSha, { repo: request.repo, base: request.base })))
      return {
        passed: false,
        why:
          off.loopsOff === true
            ? 'only the owner merges on this machine'
            : `the rounds have not passed ${task.id} on this commit, or the GitHub checks that its plan names or the branch requires (at least one) have not all passed on it`,
        ...off,
      };
  return { passed: true };
}

/** Whether the judge's pass covers this merge now. Never rejects: a read that fails is no proof. */
export const reviewProof = async (facts: MergeGrantFacts, request: GrantRequest): Promise<ReviewProof> =>
  await prove(facts, request).catch(
    (): ReviewProof =>
      facts.loopsOff?.() === true
        ? { passed: false, why: 'the board or the topic could not be read', loopsOff: true }
        : { passed: false, why: UNREAD },
  );

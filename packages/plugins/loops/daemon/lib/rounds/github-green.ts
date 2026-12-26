/**
 * ARE GITHUB'S OWN CHECKS GREEN ON THE COMMIT ABOUT TO BE MERGED. The loop pushes nothing, so when it passes a commit GitHub has not seen
 * it: the pass speaks for the review and for the commands run here, and for nothing GitHub runs. A ferret's merge needs both, so the
 * proof for a merge asks GitHub at that moment (`judged.ts`). Yes only when each check the plan names or the target branch requires has
 * passed on the commit, and nothing reported there has failed. SILENCE IS NEVER GREEN: seconds after a push GitHub reports nothing, and
 * a job that waits for another is not listed before its turn. So where neither the plan nor the branch names a check there is nothing to
 * wait for, and the answer is no: the owner merges. Whatever cannot be read is no.
 */
import type { JudgedPull } from '../../../contract/index.ts';
import type { RoundCi } from './ports.ts';

const REPO = /^([^/\s]+)\/([^/\s]+)$/u;

export const greenOnGitHub = async (
  ci: RoundCi,
  asked: {
    readonly project: string;
    readonly head: string;
    /** Where the merge goes. Absent: nobody can say which repository's checks count, so the answer is no. */
    readonly pull: JudgedPull | undefined;
    /** The GitHub checks the approved plan names. */
    readonly named: readonly string[];
  },
): Promise<boolean> => {
  const [, owner, name] = REPO.exec(asked.pull?.repo ?? '') ?? [];
  const base = asked.pull?.base;
  if (owner === undefined || name === undefined || base === undefined) return false;
  const repo = { owner, name };
  const required = await ci.required(asked.project, repo, base);
  if (required.kind === 'unknown') return false;
  const read = await ci.checksOn(asked.project, repo, asked.head);
  if (read.kind !== 'read') return false;
  const here = read.checks.filter(each => each.sha === asked.head);
  const green = new Set(here.filter(each => each.status === 'pass').map(each => each.name));
  const wanted = [...asked.named, ...(required.kind === 'required' ? required.names : [])];
  return wanted.length > 0 && wanted.every(each => green.has(each)) && !here.some(each => each.status === 'fail');
};

/**
 * ARE GITHUB'S OWN CHECKS GREEN ON THE COMMIT ABOUT TO BE MERGED. The loop pushes nothing, so when it passes a commit GitHub has not seen
 * it: the pass speaks for the review and for the commands run here, and for nothing GitHub runs. A ferret's merge needs both, so the
 * proof for a merge asks GitHub at that moment (`judged.ts`). Yes only when all of this was read: every check reported on the commit
 * is green, and each one the plan names or the target branch requires is among them. Whatever cannot be read is no.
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
  if (!read.checks.every(each => each.sha === asked.head && each.status === 'pass')) return false;
  const green = new Set(read.checks.map(each => each.name));
  return [...asked.named, ...(required.kind === 'required' ? required.names : [])].every(each => green.has(each));
};

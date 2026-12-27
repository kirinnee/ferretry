/** `fy project status` as words. Pure: an answer in, lines out. */
import type { FerretProject, FerretRepoStatus } from '../contract/index.ts';

const nameOf = ({ repo }: FerretRepoStatus): string => `${repo.owner}/${repo.name}`;
const plural = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? '' : 's'}`;
/** The minute, in this computer's own time, as every other time a terminal here shows. */
const minute = (instant: string): string =>
  new Date(instant).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function pullsOf(pulls: NonNullable<FerretRepoStatus['pulls']>): string {
  if (pulls.open === 0) return 'no open PR';
  const count = pulls.more === true ? `${String(pulls.open)}+ open PRs` : plural(pulls.open, 'open PR');
  if (pulls.failing === 0) return count;
  const more = pulls.failing - pulls.numbers.length;
  const named = pulls.numbers.map(number => `#${String(number)}`).join(', ');
  return `${count}, CI fails on ${named}${more > 0 ? ` and ${String(more)} more` : ''}`;
}

/** The default branch in one line: its word, its commit, and since when it could not be read. */
export function mainLine(status: FerretRepoStatus): string {
  const where = status.sha === undefined ? '' : ` (${status.sha.slice(0, 7)})`;
  const since =
    status.notReadSince !== undefined && status.lookedAt !== undefined
      ? `, not read since ${minute(status.notReadSince)}`
      : status.lookedAt === undefined
        ? ''
        : `, looked at ${minute(status.lookedAt)}`;
  return `${status.branch ?? 'default branch'}: ${status.word}${where}${since}`;
}

/** A branch name goes into a command only when a shell reads it as one plain word: git allows `$(…)`, `;` and `&` in a name. */
export const plainBranch = (name: string): string | undefined =>
  /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/u.test(name) ? name : undefined;

const branchFlag = (name = 'main'): string => (plainBranch(name) === undefined ? '' : ` --branch ${name}`);

/** What to run when the default branch is red. */
export const redMainCommands = (status: FerretRepoStatus): readonly string[] =>
  status.ci === 'failing'
    ? [
        `next: gh run list${branchFlag(status.branch)} -R ${nameOf(status)}   (the red run's id)`,
        `      gh run view <id> --log-failed -R ${nameOf(status)}`,
      ]
    : [];

export function projectLines(answer: FerretProject): readonly string[] {
  if (answer.outcome === 'unavailable') return [answer.message];
  const lines = [
    `${answer.name}: ${plural(answer.repos.length, 'GitHub repository').replace('repositorys', 'repositories')}`,
  ];
  for (const status of answer.repos) {
    lines.push('', `${nameOf(status)}${status.folder === undefined ? '' : `   in ${status.folder}`}`);
    if (status.needsAccount === true) {
      lines.push('  no connected GitHub account reads it: the person links one on the project page');
      continue;
    }
    lines.push(`  ${mainLine(status)}`);
    if (status.pulls !== undefined) lines.push(`  ${pullsOf(status.pulls)}`);
    lines.push(...redMainCommands(status).map(line => `  ${line}`));
  }
  if (answer.elsewhere.length > 0) lines.push('', `not on GitHub: ${answer.elsewhere.join(', ')}`);
  if (!answer.watch) lines.push('', 'Ferretry does not look at this project by itself: this is from the last look.');
  return lines;
}

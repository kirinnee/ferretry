/**
 * "Update a branch" (`gh pr update-branch`, `PUT …/pulls/N/update-branch`): GitHub merges the base into the pull request's own branch, so it
 * WRITES that branch. It goes by itself, with two exceptions looked at right before: a branch that lives in another repository (a fork) is
 * that repository's, and one that IS its repository's default branch is a push to main, which only the person lets through.
 */
import type { GitApiAnswer } from '../../../contract/index.ts';
import { repositoryPath } from '../../../contract/repository.ts';
import { branchPull, pullOf } from '../merge-consent/target.ts';
import { positionals } from '../push-check/gh-flags.ts';

export interface BranchUpdatePorts {
  readonly read: (path: string) => Promise<Pick<GitApiAnswer, 'status' | 'body'>>;
  /** The project's fence, for the repository the branch is in. */
  readonly refusal: (repository: string) => string | undefined;
}

const BY_NUMBER = 'Name one pull request, by its number or its address: `gh pr update-branch 12`.';
const UNREAD = 'GitHub could not say what that pull request is just now, so its branch was not updated. Try again.';
const isDefault = (branch: string): string =>
  `Refused: ${branch} is the default branch of its repository, so updating it is a push to it. Merge the other branch into it with git and push: the person is then asked.`;

const API = /^(?:https:\/\/api\.github\.com\/|\/)?repos\/([^/]+\/[^/]+)\/pulls\/([0-9]+)\/update-branch$/u;

/** The one command that may run now, naming the pull request by its number, or the sentence that says why not. */
export async function updateBranch(
  argv: readonly string[],
  fallback: string | undefined,
  ports: BranchUpdatePorts,
): Promise<{ readonly argv: readonly string[] } | { readonly refused: string }> {
  let repo = fallback;
  let number: number | undefined;
  let run = argv;
  try {
    if (argv[0] === 'api') {
      const named = argv.map(arg => API.exec(arg)).find(match => match !== null);
      repo = named?.[1];
      number = named === undefined ? undefined : Number(named[2]);
    } else {
      const [selector, ...more] = positionals(argv) ?? [];
      const at = argv.findIndex(arg => arg === '-R' || arg === '--repo');
      const flagged = at < 0 ? argv.find(arg => arg.startsWith('--repo='))?.slice(7) : argv[at + 1];
      repo = (flagged === undefined ? undefined : repositoryPath(flagged.replace(/^github\.com\//iu, ''))) ?? repo;
      if (selector === undefined || more.length > 0 || repo === undefined) return { refused: BY_NUMBER };
      const named = pullOf(selector);
      if ('number' in named) {
        number = named.number;
        repo = named.repo ?? repo;
      } else if (/^[A-Za-z0-9._/-]{1,200}$/u.test(named.branch)) {
        const found = await ports.read(`/repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:${named.branch}`);
        number = found.status === 200 ? branchPull(found.body) : undefined;
      }
      run = ['pr', 'update-branch', String(number), '-R', repo, ...(argv.includes('--rebase') ? ['--rebase'] : [])];
    }
    if (repo === undefined || number === undefined) return { refused: BY_NUMBER };
    const pull = await ports.read(`/repos/${repo}/pulls/${String(number)}`);
    const head = (pull.body as { head?: { ref?: unknown; repo?: { full_name?: unknown; default_branch?: unknown } | null } })
      ?.head;
    const { full_name: home, default_branch: main } = head?.repo ?? {};
    if (pull.status !== 200 || typeof head?.ref !== 'string' || typeof home !== 'string' || typeof main !== 'string')
      return { refused: UNREAD };
    if (head.ref === main) return { refused: isDefault(main) };
    const refused = ports.refusal(repositoryPath(home) ?? home);
    return refused === undefined ? { argv: run } : { refused };
  } catch {
    return { refused: UNREAD };
  }
}

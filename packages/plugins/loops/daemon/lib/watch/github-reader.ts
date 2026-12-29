/**
 * THE GITHUB PROBE: "how are the checks of this pull request" (point 176, second part). A READ of the project's own repository through Ferretry's linked
 * account, by Pulls (`ciRuns`): one rate budget, no new poller, no `gh`, no key in the watch. The target is `owner/repo#12`.
 *
 *  - ONLY THE PROJECT'S OWN REPOSITORY: Pulls resolves the repository through the lead's project and answers `unknown` for any other, so a pull request of another
 *    repository is never read here (and a start that cannot read it asks the owner).
 *  - WHAT THE PERSON CHOSE, READ EACH TIME: the "Read repositories" row of the GitHub table (`Pulls.lookSetting`): `on` reads, anything else does not.
 *  - "DONE" ONLY ON WHOLE EVIDENCE: `unknown` is an error and never a change; an EMPTY list is "not yet"; the head's short sha stands in the text, so a new push
 *    is another head and an old head's green is not the answer.
 *  - WORDS OF STRANGERS: the names of checks come from whoever opened the pull request and never go into the text: only OUR words and counts do.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { GithubReader } from './probes.ts';

/** What Pulls says when the project, repository or account of a read cannot be resolved (its `ciRuns` words): the repository is not the project's. */
const CANNOT_RESOLVE = 'cannot be resolved';
const TARGET = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})#([1-9][0-9]{0,8})$/u;

export const parseGithubTarget = (
  target: string,
): { readonly owner: string; readonly name: string; readonly pr: number } | undefined => {
  const found = TARGET.exec(target);
  return found === null ? undefined : { owner: found[1] as string, name: found[2] as string, pr: Number(found[3]) };
};

export interface GithubReaderDeps {
  readonly pulls: () => Pick<PullsApi, 'ciRuns' | 'lookSetting'> | undefined;
  readonly board: () => Pick<BoardApi, 'projectOf'> | undefined;
}

/** The text of one read: our words and numbers only. */
export const checksText = (
  target: string,
  sha: string,
  checks: readonly { readonly status: string }[],
): { readonly text: string; readonly state: 'not yet' | 'pending' | 'failed' | 'passed' } => {
  const count = (...statuses: string[]): number => checks.filter(check => statuses.includes(check.status)).length;
  const failed = count('failed', 'cancelled');
  const pending = count('queued', 'running');
  const passed = count('passed', 'skipped');
  const state = checks.length === 0 ? 'not yet' : failed > 0 ? 'failed' : pending > 0 ? 'pending' : 'passed';
  return {
    state,
    text: `checks of ${target} on head ${sha.slice(0, 7)} (those seen so far; later ones may still start): ${String(passed)} passed, ${String(failed)} failed, ${String(pending)} not done\nstate: ${state}`,
  };
};

export const githubReader = (deps: GithubReaderDeps): GithubReader => {
  const project = async (lead: FerretId): Promise<string | undefined> => {
    try {
      const id = await deps.board()?.projectOf?.(lead);
      return id === undefined || id === 'unfiled' ? undefined : id;
    } catch {
      return undefined;
    }
  };
  const read = async (
    target: string,
    lead: FerretId,
    asOwner: boolean,
  ): Promise<Result<{ readonly text: string; readonly state: string }, string>> => {
    const parsed = parseGithubTarget(target);
    if (parsed === undefined) return err('a github target is owner/repo#12 (a pull request)');
    const pulls = deps.pulls();
    if (pulls === undefined) return err('Pulls is not running');
    // What the person chose, read now and never remembered. A watch the ferret started alone reads only on "on"; one a PERSON said yes to reads on "ask" too
    // (that yes is the answer to the question); "off" and what cannot be read never read.
    const setting = await pulls.lookSetting?.();
    if (setting !== 'on' && !(setting === 'ask' && asOwner))
      return err('the GitHub settings do not let a ferret read it now');
    const id = await project(lead);
    if (id === undefined) return err('the lead has no project to read through');
    const runs = await pulls.ciRuns(id, { owner: parsed.owner, name: parsed.name }, { pr: parsed.pr });
    if (runs.kind !== 'read') return err('the checks could not be read as a whole');
    return ok(checksText(target, runs.sha, runs.checks));
  };
  return {
    read: async (target, _signal, lead, asOwner = false) => {
      const answer = await read(target, lead, asOwner);
      return answer.ok ? ok({ text: answer.value.text }) : err(answer.error);
    },
    // Whether this start may begin at once: the setting says `on` and the repository is the project's own (a whole read of it answers).
    own: async (target, lead) => (await read(target, lead, false)).ok,
    // What can NEVER be read is refused at the start in one sentence, and nobody is asked: a yes to it would never work.
    refusal: async (target, lead) => {
      if (parseGithubTarget(target) === undefined)
        return 'a github target is owner/repo#12 (a pull request of this project)';
      const parsed = parseGithubTarget(target) as NonNullable<ReturnType<typeof parseGithubTarget>>;
      // The setting comes first: with reading OFF no read goes out at all, and nobody is asked about a look that can never happen.
      const setting = await deps.pulls()?.lookSetting?.();
      if (setting === 'off') return 'reading GitHub is off in the settings';
      // The Board alone answers this one (no word to GitHub), so nobody is asked about a watch that can never read.
      const id = await project(lead);
      if (id === undefined)
        return 'this ferret has no project, so there is no repository to read: start the watch from a ferret that works in a project';
      // With ASK (or a setting that cannot be read) nothing is read before the person's yes either: the repository is checked when the read is.
      if (setting !== 'on') return undefined;
      const runs = await deps.pulls()?.ciRuns(id, { owner: parsed.owner, name: parsed.name }, { pr: parsed.pr });
      return runs?.kind === 'unknown' && runs.why.includes(CANNOT_RESOLVE)
        ? `only the project's own repository can be watched, and ${parsed.owner}/${parsed.name} is not one of this ferret's project`
        : undefined;
    },
  };
};

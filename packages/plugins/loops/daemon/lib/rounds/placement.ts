/**
 * WHERE A PASSED TASK'S WORK LIVES. The lead is told which commit passed, and the lead tells the owner where it is. With nothing said,
 * the lead looked with `git log` in its own folder and guessed ("on the local main branch, nothing pushed" while the work lay pushed on
 * its branch). So the words name the branch the builder gave the task (`fy task link <task> --branch <name>`; git only checks), say whether
 * a remote holds the commit, and say when the main branch does not have it yet. Whatever git cannot answer is left out, never guessed.
 */
import type { Placement } from './lead-words.ts';
import type { RoundBoard, RoundGit } from './ports.ts';
import type { RunStore } from './run-store.ts';

export interface PlacementDeps {
  readonly runs: Pick<RunStore, 'get'>;
  readonly board: Pick<RoundBoard, 'facts'>;
  readonly git: RoundGit;
}

/**
 * The branch, whether it is pushed and whether main has it, for `sha` of `task`; `undefined` when nothing at all is known. Never throws.
 *
 * `atPass: true` is the moment the rounds pass: the commit itself is what main has not got yet, and the lead must be told so. Later
 * (`fy round show`) "main does not have it" would be said for ever after a squash or rebase merge, where the commit itself never gets
 * into main: once a pull request of the task is merged (the Board knows it) the main sentence that says "not yet" is left out.
 */
export const readPlacement = async (
  deps: PlacementDeps,
  task: string,
  sha: string,
  atPass = true,
): Promise<Placement | undefined> => {
  try {
    const run = await deps.runs.get(task);
    if (run === undefined) return undefined;
    // The task's own link first; the branch the run was started with is the same branch when the builder linked nothing.
    const facts = await deps.board.facts(task).catch(() => undefined);
    // The run's own branch is the name it was given to read branch protection with: a ferret may well have written "main" there, and "On
    // branch main (pushed). Main does not have it yet." contradicts itself. Only a branch that is not the main one is told.
    const started = run.config.branch === 'main' || run.config.branch === 'master' ? undefined : run.config.branch;
    const branch = facts?.branch ?? started;
    const read = (await deps.git.placed?.(run.lead, run.config.folder, sha).catch(() => undefined)) ?? {};
    const merged = facts?.prs.some(pr => pr.state === 'merged') === true;
    const mainHas = !atPass && merged && read.mainHas === false ? undefined : read.mainHas;
    const placement: Placement = {
      ...(branch === undefined ? {} : { branch }),
      ...(read.pushed === undefined ? {} : { pushed: read.pushed }),
      ...(mainHas === undefined ? {} : { mainHas }),
    };
    return Object.keys(placement).length === 0 ? undefined : placement;
  } catch {
    return undefined;
  }
};

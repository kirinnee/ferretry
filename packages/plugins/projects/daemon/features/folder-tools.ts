import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { type ProjectInfo, projectOwningFolder } from '../../contract/index.ts';

/** The one launch instruction this adds; its name is what the launch record keeps. */
export const FOLDER_TOOLS_PART_ID = 'projects-folder-tools';

const FOOT = '"command not found" (exit 127) means the tools were not loaded.';

/** A project folder that is no repository itself: nothing loads the tools of the repositories inside it. */
export const PROJECT_FOLDER_WORDS = `This folder is a project, not a repository, so no repository's tools are loaded here. Go into a repository's folder before you run its commands. ${FOOT}`;

/** The same, on a machine that has direnv: the commands that have an .envrc can be run from here. */
export const PROJECT_FOLDER_DIRENV_WORDS = `This folder is a project, not a repository, so no repository's tools are loaded here. Run a repository's commands with its tools: direnv exec <repository folder> <command>, if it has an .envrc; otherwise go into the repository's folder first. If direnv says the folder is blocked, do not allow it yourself: ask the person. ${FOOT}`;

/** A linked worktree is a new folder: direnv has to be told once that it may be loaded. Said only where direnv is. */
export const WORKTREE_DIRENV_WORDS = `A worktree is a new folder: if it has an .envrc, direnv needs a yes once for it. If a command says the .envrc is blocked, run direnv allow there: it passes when the file is the one the person allowed in the main checkout. If that is refused, ask the person. ${FOOT}`;

/** What the instruction says, from three facts. `undefined` = nothing to say (a repository alone, or a folder no project holds). */
function folderToolsWords(facts: {
  readonly place: 'project-folder' | 'worktree' | 'other';
  readonly direnv: boolean;
}): string | undefined {
  if (facts.place === 'project-folder') return facts.direnv ? PROJECT_FOLDER_DIRENV_WORDS : PROJECT_FOLDER_WORDS;
  // Without direnv there is nothing the person could be asked for here, so a worktree has no sentence.
  if (facts.place === 'worktree' && facts.direnv) return WORKTREE_DIRENV_WORDS;
  return undefined;
}

export interface FolderToolsDeps {
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  /** The folder's Git common directory; `undefined` outside a repository or when Git cannot say. */
  readonly commonDirectoryOf: (folder: string) => Promise<string | undefined>;
  /** Whether the folder is a linked worktree (Git's own directory for it is not the common one). */
  readonly linkedWorktree: (folder: string) => Promise<boolean>;
  readonly home?: () => Promise<string>;
  /** Whether `direnv` is on this computer, asked at every launch (one installed later is found). */
  readonly direnvPresent: () => Promise<boolean>;
}

/**
 * `launch.parts`: ONE instruction for a ferret that starts in a project folder with no repository of its own, or in a
 * linked worktree. A ferret in a repository alone, or in a folder no project holds, is given nothing. Never required: a
 * failure here leaves the launch as it was. Nothing is run and no `.envrc` is read; this only says what the folder is.
 */
export const folderToolsParts = (deps: FolderToolsDeps): LaunchPartSource => ({
  async parts(spec): Promise<readonly LaunchPart[]> {
    const folder = spec.folder;
    const common = await deps.commonDirectoryOf(folder).catch(() => undefined);
    const place =
      common === undefined ? await inProject(deps, folder) : (await deps.linkedWorktree(folder)) ? 'worktree' : 'other';
    if (place === 'other') return [];
    const words = folderToolsWords({ place, direnv: await deps.direnvPresent().catch(() => false) });
    return words === undefined ? [] : [{ kind: 'instruction', id: FOLDER_TOOLS_PART_ID, text: words }];
  },
});

async function inProject(deps: FolderToolsDeps, folder: string): Promise<'project-folder' | 'other'> {
  const at = await deps.home?.().catch(() => undefined);
  const owner = projectOwningFolder(await deps.projects(), folder, undefined, at);
  // A project that holds a repository of its own is no "project, not a repository", even when Git could not answer here (missing, or a folder of another owner).
  return owner === undefined || owner.git !== undefined ? 'other' : 'project-folder';
}

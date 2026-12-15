import { isAbsolute, resolve } from 'node:path';
import type {
  ProjectInfo,
  ProjectList,
  ProjectRemovalPreview,
  RegisterProjectRequest,
  RemovalWorktree,
  RemoveProjectAnswer,
  RemoveProjectRequest,
} from '../../contract/index.ts';

/** A refusal the user caused: a missing path, a name nobody has. The verb prints it and exits 1. */
export class ProjectInputError extends Error {
  override readonly name = 'ProjectInputError';
}

const refuse = (message: string): never => {
  throw new ProjectInputError(message);
};

/**
 * The project registry routes `fy project` needs, declared here so the decision layer never sees a route key.
 * `register` is the daemon's own dedupe: a folder already registered (by path, or by the git repository it belongs to)
 * answers with the record that is already there.
 */
export interface ProjectGateway {
  projects(): Promise<ProjectList>;
  register(request: RegisterProjectRequest): Promise<ProjectInfo>;
  removalPreview(id: string): Promise<ProjectRemovalPreview>;
  remove(id: string, request: RemoveProjectRequest): Promise<RemoveProjectAnswer>;
}

export interface ProjectOutput {
  success(message: string): void;
}

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** One project on one line: what a person types to name it, its id, and where it lives. */
const renderProject = (project: ProjectInfo): string => `${project.name}  ${project.id}  ${project.path}`;

export const renderProjects = (projects: ProjectList, binary: string): string =>
  projects.length === 0
    ? `no projects yet; register one with: ${binary} project add <path>`
    : [...projects]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(renderProject)
        .join('\n');

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** What one worktree would lose, in a few plain words ("2 unpushed commits; uncommitted: unstaged, untracked"). */
const losses = (worktree: RemovalWorktree): string => {
  const parts: string[] = [];
  if (worktree.unpushed.state === 'some')
    parts.push(
      worktree.unpushed.commits === undefined
        ? 'unpushed commits'
        : plural(worktree.unpushed.commits, 'unpushed commit'),
    );
  if (worktree.unpushed.state === 'unknown') parts.push('unpushed work could not be checked');
  if (worktree.dirty.length > 0) parts.push(`uncommitted: ${worktree.dirty.join(', ')}`);
  return parts.length === 0 ? 'nothing to lose' : parts.join('; ');
};

/**
 * What deleting a project would do to its worktrees, answer first: how many go, which of them lose work, who is working in
 * them, and what stays. The folder the project was registered at is always said to stay.
 */
const renderRemovalPreview = (preview: ProjectRemovalPreview): string => {
  const going = preview.worktrees.filter(worktree => worktree.fate === 'remove');
  const staying = preview.worktrees.filter(worktree => worktree.fate === 'leave');
  const lines = [
    going.length === 0
      ? `${preview.project.name} has no worktrees to delete.`
      : `${plural(going.length, 'worktree')} will be deleted from ${preview.project.name}:`,
  ];
  for (const worktree of going) {
    const branch = worktree.branch === undefined ? '' : `, branch ${worktree.branch}`;
    lines.push(`  ${worktree.id}  (${worktree.repo}${branch}) — ${losses(worktree)}`);
    for (const ferret of worktree.ferrets) lines.push(`    stop ${ferret.name} first: it is working here`);
    for (const reason of worktree.stoppedBy) lines.push(`    cannot be removed: ${reason}`);
  }
  for (const worktree of staying) lines.push(`stays: ${worktree.id} — ${worktree.reason ?? 'left where it is'}`);
  for (const repo of preview.unreadable) lines.push(`could not read the worktrees of ${repo}`);
  if (preview.truncated) lines.push('there may be more worktrees than listed');
  lines.push(`the project folder stays: ${preview.folder}`);
  return lines.join('\n');
};

export interface ProjectRemoveOptions {
  readonly json?: boolean | undefined;
  /** Delete the project's worktrees with it. */
  readonly removeWorktrees?: boolean | undefined;
  /** Forget the project and leave its worktrees where they are. */
  readonly keepWorktrees?: boolean | undefined;
  /** Worktree ids (their folders) whose unpushed commits the person agrees to lose. */
  readonly acceptUnpushed?: readonly string[] | undefined;
  /** Worktree ids whose uncommitted files the person agrees to lose. */
  readonly acceptDirty?: readonly string[] | undefined;
}

export interface ProjectAddOptions {
  readonly name?: string | undefined;
  readonly json?: boolean | undefined;
}

/**
 * `fy project add|list|remove`: the registry a board belongs to. `add` sends an absolute path, because a relative one
 * would resolve against the daemon's directory rather than the caller's.
 */
export class ProjectController {
  constructor(
    private readonly gateway: ProjectGateway,
    private readonly output: ProjectOutput,
    private readonly cwd: string,
    private readonly binary: string,
  ) {}

  async add(path: string, options: ProjectAddOptions): Promise<void> {
    const folder = path.trim();
    if (folder === '') refuse(`say which folder: ${this.binary} project add <path>`);
    const name = options.name?.trim();
    if (options.name !== undefined && name === '') refuse('--name must not be blank');
    const absolute = isAbsolute(folder) ? folder : resolve(this.cwd, folder);
    const before = new Set((await this.gateway.projects()).map(project => project.id));
    const project = await this.gateway.register({
      kind: 'existing-folder',
      path: absolute,
      ...(name === undefined ? {} : { name }),
    } as RegisterProjectRequest);
    const existed = before.has(project.id);
    if (options.json === true) return this.output.success(asJson({ project, created: !existed }));
    this.output.success(`${existed ? 'already registered' : 'registered'}: ${renderProject(project)}`);
  }

  async list(options: { readonly json?: boolean | undefined }): Promise<void> {
    const projects = await this.gateway.projects();
    this.output.success(options.json === true ? asJson(projects) : renderProjects(projects, this.binary));
  }

  /**
   * `fy project remove <project>`: forget a registered project by its id, its name or its folder; the folder stays. A project
   * with worktrees needs a choice, with no prompt: `--remove-worktrees` (plus `--accept-unpushed <folder>` and
   * `--accept-dirty <folder>` for each one that would lose work) or `--keep-worktrees`.
   */
  async remove(typed: string, options: ProjectRemoveOptions): Promise<void> {
    const wanted = typed.trim();
    if (wanted === '') refuse(`say which project: ${this.binary} project remove <name|id|path>`);
    const projects = await this.gateway.projects();
    const folded = wanted.toLowerCase();
    const absolute = isAbsolute(wanted) ? wanted : resolve(this.cwd, wanted);
    const named = projects.filter(project => project.name.toLowerCase() === folded);
    const byId = projects.find(project => project.id === wanted);
    // Two projects whose names differ only in case are never guessed between: removing is not undone.
    if (byId === undefined && named.length > 1) {
      refuse(
        `more than one project is called "${wanted}" (${named.map(project => project.id).join(', ')}); say which by its id or folder`,
      );
      return;
    }
    const found = byId ?? named[0] ?? projects.find(project => project.path === absolute);
    if (found === undefined) {
      refuse(`no project "${wanted}"; see \`${this.binary} project list\``);
      return;
    }
    if (options.removeWorktrees === true && options.keepWorktrees === true)
      refuse('choose one: --remove-worktrees or --keep-worktrees');

    // Keeping reads nothing from Ferrets, so it works while Ferrets is away.
    const preview = options.keepWorktrees === true ? undefined : await this.gateway.removalPreview(found.id);
    const going = preview?.worktrees.filter(worktree => worktree.fate === 'remove') ?? [];
    if (preview !== undefined && going.length > 0 && options.removeWorktrees !== true) {
      this.output.success(renderRemovalPreview(preview));
      refuse(
        `nothing was removed. Add --remove-worktrees to delete those worktrees with the project (and --accept-unpushed <folder> or --accept-dirty <folder> for each that would lose work), or --keep-worktrees to forget the project and leave them.`,
      );
    }
    const removing = options.removeWorktrees === true;
    // A typed folder is read against where the person stands, like every other path argument.
    const folderOf = (typedFolder: string): string => resolve(this.cwd, typedFolder);
    const acceptUnpushed = (options.acceptUnpushed ?? []).map(folderOf);
    const acceptDirty = (options.acceptDirty ?? []).map(folderOf);
    if (removing && preview !== undefined) {
      if (options.json !== true) this.output.success(renderRemovalPreview(preview));
      const unaccepted = going.flatMap(worktree => [
        ...(worktree.unpushed.state !== 'none' && !acceptUnpushed.includes(worktree.id)
          ? [`--accept-unpushed ${worktree.id}`]
          : []),
        ...(worktree.dirty.length > 0 && !acceptDirty.includes(worktree.id) ? [`--accept-dirty ${worktree.id}`] : []),
      ]);
      if (unaccepted.length > 0)
        refuse(`nothing was removed. These would lose work; to agree to that, add: ${unaccepted.join(' ')}`);
    }
    const answer = await this.gateway.remove(found.id, {
      worktrees: removing ? 'remove' : 'keep',
      ...(removing ? { accept: { unpushed: [...acceptUnpushed], dirty: [...acceptDirty] } } : {}),
    });
    if (options.json === true) return this.output.success(asJson(answer));
    const worktrees = answer.removed.length === 0 ? '' : `; ${plural(answer.removed.length, 'worktree')} deleted`;
    this.output.success(`removed: ${renderProject(answer.project)}${worktrees} (the folder itself is left alone)`);
  }
}

import { isAbsolute, resolve } from 'node:path';
import {
  DIFFERENT_REPO_CODE,
  type MoveProjectAnswer,
  type MoveProjectRequest,
  TOMBSTONE_MATCH_CODE,
  TombstoneRefSchema,
  type ProjectInfo,
  type ProjectList,
  type ProjectRemovalPreview,
  type RegisterProjectRequest,
  type RemovalWorktree,
  type RemoveProjectAnswer,
  type RemoveProjectRequest,
} from '../../contract/index.ts';

/** The deleted project a refused registration names, or `undefined` when the refusal was anything else. */
const tombstoneOf = (cause: unknown) => {
  if (typeof cause !== 'object' || cause === null) return undefined;
  const { code, body } = cause as { code?: unknown; body?: unknown };
  if (code !== TOMBSTONE_MATCH_CODE || typeof body !== 'object' || body === null) return undefined;
  const parsed = TombstoneRefSchema.safeParse((body as { tombstone?: unknown }).tombstone);
  return parsed.success ? parsed.data : undefined;
};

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
  /** Points the project at the folder it was moved to; it keeps its id. Answers how its linked worktrees fared. */
  move(id: string, request: MoveProjectRequest): Promise<MoveProjectAnswer>;
  archive(id: string): Promise<ProjectInfo>;
  unarchive(id: string): Promise<ProjectInfo>;
  removalPreview(id: string): Promise<ProjectRemovalPreview>;
  remove(id: string, request: RemoveProjectRequest): Promise<RemoveProjectAnswer>;
}

export interface ProjectOutput {
  success(message: string): void;
}

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** One project on one line: its name, the handle a message points at it by (`+ferretry`), its id, and where it lives. */
const renderProject = (project: ProjectInfo): string =>
  `${project.name}  ${project.handle === undefined ? '' : `+${project.handle}  `}${project.id}  ${project.path}`;

export const renderProjects = (projects: ProjectList, binary: string): string =>
  projects.length === 0
    ? `no projects yet; register one with: ${binary} project add <path>`
    : [...projects]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(project =>
          project.archivedAt === undefined ? renderProject(project) : `${renderProject(project)}  (archived)`,
        )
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

export interface ProjectMoveOptions {
  readonly json?: boolean | undefined;
  /** Say yes to the whole home folder (or one above it) being the project. */
  readonly confirmHome?: boolean | undefined;
  /** Say yes to a folder whose repository is not the one the project was set up with. */
  readonly confirmDifferent?: boolean | undefined;
}

export interface ProjectAddOptions {
  readonly name?: string | undefined;
  readonly json?: boolean | undefined;
  /** The folder was a deleted project's: bring its board (and id) back. */
  readonly bringBack?: boolean | undefined;
  /** The folder was a deleted project's: start a new project instead. */
  readonly fresh?: boolean | undefined;
}

/**
 * `fy project add|list|move|remove`: the registry a board belongs to. `add` sends an absolute path, because a relative one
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
    if (options.bringBack === true && options.fresh === true) refuse('choose one: --bring-back or --fresh');
    const before = new Set((await this.gateway.projects()).map(project => project.id));
    const request = {
      kind: 'existing-folder',
      path: absolute,
      ...(name === undefined ? {} : { name }),
    } as RegisterProjectRequest;
    let project: ProjectInfo;
    try {
      project = await this.gateway.register(options.fresh === true ? { ...request, restore: 'fresh' } : request);
    } catch (cause) {
      const deleted = tombstoneOf(cause);
      if (deleted === undefined) throw cause;
      // The folder was a deleted project's: ask in words, then do exactly what the flag says.
      if (options.bringBack !== true)
        return refuse(
          `this is where ${deleted.name} was before it was deleted. Nothing was added. To get its board back: ${this.binary} project add ${folder} --bring-back. For a new project: ${this.binary} project add ${folder} --fresh`,
        );
      project = await this.gateway.register({ ...request, restore: deleted.id });
    }
    const existed = before.has(project.id);
    if (options.json === true) return this.output.success(asJson({ project, created: !existed }));
    this.output.success(`${existed ? 'already registered' : 'registered'}: ${renderProject(project)}`);
  }

  async list(options: { readonly json?: boolean | undefined }): Promise<void> {
    const projects = await this.gateway.projects();
    this.output.success(options.json === true ? asJson(projects) : renderProjects(projects, this.binary));
  }

  /**
   * The one project a typed `+handle`, id, name or folder names. A `+handle` (or an old alias of one) names exactly one project
   * and is how a ferret turns `+ferretry` from a message into a project. Two names that differ only in case are never guessed
   * between: a change to the wrong one is not undone.
   */
  private lookup(projects: ProjectList, wanted: string): ProjectInfo {
    if (wanted.startsWith('+')) {
      const handle = wanted.slice(1).toLowerCase();
      const marked =
        projects.find(project => project.handle === handle) ??
        projects.find(project => project.aliases?.includes(handle) === true);
      return marked ?? refuse(`no project ${wanted}; see \`${this.binary} project list\``);
    }
    const folded = wanted.toLowerCase();
    const absolute = isAbsolute(wanted) ? wanted : resolve(this.cwd, wanted);
    const named = projects.filter(project => project.name.toLowerCase() === folded);
    const byId = projects.find(project => project.id === wanted);
    if (byId === undefined && named.length > 1)
      return refuse(
        `more than one project is called "${wanted}" (${named.map(project => project.id).join(', ')}); say which by its id or folder`,
      );
    const found = byId ?? named[0] ?? projects.find(project => project.path === absolute);
    return found ?? refuse(`no project "${wanted}"; see \`${this.binary} project list\``);
  }

  /**
   * `fy project move <project> <folder>`: the project's folder was moved on disk; point it at the new one. The project keeps its
   * id, name, board and settings. The folder is read against where the person stands, and an old folder that is gone still names
   * the project (the registry holds its spelling).
   */
  async move(typed: string, folder: string, options: ProjectMoveOptions): Promise<void> {
    const wanted = typed.trim();
    const target = folder.trim();
    if (wanted === '' || target === '')
      refuse(`say which project and where it is now: ${this.binary} project move <name|id|old-path> <new-folder>`);
    const found = this.lookup(await this.gateway.projects(), wanted);
    let moved: MoveProjectAnswer;
    try {
      moved = await this.gateway.move(found.id, {
        folder: isAbsolute(target) ? target : resolve(this.cwd, target),
        ...(options.confirmHome === true ? { confirmHome: true } : {}),
        ...(options.confirmDifferent === true ? { confirmDifferent: true } : {}),
      });
    } catch (cause) {
      // The daemon's own sentence names both repositories and asks "Move anyway?": answer it with the flag that says yes.
      if (cause instanceof Error && (cause as { code?: unknown }).code === DIFFERENT_REPO_CODE)
        return refuse(
          `${cause.message} Nothing was moved. To move anyway: ${this.binary} project move ${wanted} ${folder} --confirm-different`,
        );
      throw cause;
    }
    if (options.json === true) return this.output.success(asJson(moved));
    this.output.success(`${moved.path === found.path ? 'already there' : 'moved'}: ${renderProject(moved)}`);
    for (const report of moved.worktrees?.reports ?? [])
      this.output.success(
        `Review linked worktrees (Git repair may change other links): ${report.path}: ${'command' in report ? report.command : report.reason}`,
      );
    if (moved.worktrees !== undefined && moved.worktrees.repaired + moved.worktrees.left > 0)
      this.output.success(
        `linked worktrees: ${moved.worktrees.repaired} repaired, ${moved.worktrees.left} left${moved.worktrees.left === 0 ? '' : moved.worktrees.reports === undefined ? ' (folder gone, or git could not fix it)' : ' (review the reported paths)'}`,
      );
  }

  /** The one project a typed `+handle`, name, id or folder names (the same rule every verb here reads it by). */
  async find(typed: string): Promise<ProjectInfo> {
    const wanted = typed.trim();
    if (wanted === '') refuse(`say which project: ${this.binary} project <verb> <+handle|name|id|path>`);
    return this.lookup(await this.gateway.projects(), wanted);
  }

  /** `fy project show <project>`: one project's name, handle, id and folder, so `+ferretry` in a message becomes a name and a folder. */
  async show(typed: string, options: { readonly json?: boolean | undefined }): Promise<void> {
    const wanted = typed.trim();
    if (wanted === '') refuse(`say which project: ${this.binary} project show <+handle|name|id|path>`);
    const found = this.lookup(await this.gateway.projects(), wanted);
    this.output.success(
      options.json === true
        ? asJson(found)
        : `${renderProject(found)}${found.archivedAt === undefined ? '' : '  (archived)'}`,
    );
  }

  /** `fy project archive|unarchive <project>`: hide a project (nothing is deleted) or put it back. */
  async archive(typed: string, archive: boolean, options: { readonly json?: boolean | undefined }): Promise<void> {
    const wanted = typed.trim();
    const verb = archive ? 'archive' : 'unarchive';
    if (wanted === '') refuse(`say which project: ${this.binary} project ${verb} <name|id|path>`);
    const found = this.lookup(await this.gateway.projects(), wanted);
    const answer = await (archive ? this.gateway.archive(found.id) : this.gateway.unarchive(found.id));
    if (options.json === true) return this.output.success(asJson(answer));
    const already = (found.archivedAt !== undefined) === archive;
    this.output.success(
      `${already ? (archive ? 'already archived' : 'not archived') : archive ? 'archived' : 'unarchived'}: ${renderProject(answer)}`,
    );
  }

  /**
   * `fy project remove <project>`: forget a registered project by its id, its name or its folder; the folder stays. A project
   * with worktrees needs a choice, with no prompt: `--remove-worktrees` (plus `--accept-unpushed <folder>` and
   * `--accept-dirty <folder>` for each one that would lose work) or `--keep-worktrees`.
   */
  async remove(typed: string, options: ProjectRemoveOptions): Promise<void> {
    const wanted = typed.trim();
    if (wanted === '') refuse(`say which project: ${this.binary} project remove <name|id|path>`);
    const found = this.lookup(await this.gateway.projects(), wanted);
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

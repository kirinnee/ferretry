import { basename, resolve } from 'node:path';
import { isAtOrUnder, isHomeOrAbove } from '../features/folders/fence.ts';
import { err, ok, type Result } from '@ferretry/std';
import {
  ExtraRepoMustBeAbsoluteMessage,
  ExtraRepoRequestSchema,
  HOME_FOLDER_CODE,
  HOME_FOLDER_WARNING,
  INSIDE_PROJECT_CODE,
  MAX_EXTRA_REPOS,
  REPO_CLASH_CODE,
  MAX_CONTAINED_PROJECTS,
  MAX_PROJECT_REPOS,
  MAX_TOMBSTONES,
  ProjectCloneUrlSchema,
  ProjectPathMustBeAbsoluteMessage,
  ProjectCloneUrlUnsupportedMessage,
  type ProjectId,
  type ProjectInfo,
  type ProjectsFile,
  type ProjectRef,
  type ProjectRegistration,
  type ProjectRepo,
  type ProjectTombstone,
  type TombstoneRef,
  ProjectPathSchema,
  type ProjectRefusal,
  renameHandles,
  repoCommonDirectories,
  type RegisterProjectRequest,
  takenHandles,
  withHandles,
} from '../../contract/index.ts';
import type { ReportProgress } from '../features/jobs/index.ts';
import { describeRemoteVia, parseGitRemote } from '../features/repos/remote.ts';
import { type HostOf, onceEach } from '../features/repos/ssh-alias.ts';
import type { ProjectFolders, RegistryClock, RegistryStore } from './ports.ts';

/** A repository address as one comparable key (`host/owner/name`, lower case), or the trimmed text when it is not one git names. */
export const addressKey = (address: string): string => {
  const parsed = parseGitRemote(address);
  return (parsed === null ? address.trim() : `${parsed.host}/${parsed.repo}`).toLowerCase();
};

/**
 * Whether two rows at one path are the SAME repository, which is what lets an account pin survive a rescan. A pin carries only on
 * POSITIVE identity evidence: the same normalized origin; or, when either row names no origin, the same Git common directory both
 * recorded (a local-only checkout, or a remote added later). Two different origins are two repositories, and no evidence at all
 * is no proof, so the pin is dropped and the project's default account applies until the owner picks again.
 */
const sameRepository = (
  before: Pick<ProjectRepo, 'remote' | 'commonDirectories'>,
  found: Pick<ProjectRepo, 'remote' | 'commonDirectories'>,
): boolean => {
  if (before.remote !== undefined && found.remote !== undefined)
    return addressKey(before.remote) === addressKey(found.remote);
  const directories = new Set(before.commonDirectories ?? []);
  return (found.commonDirectories ?? []).some(directory => directories.has(directory));
};

/** What is left of a deleted project: its id, name, folder and repository addresses, and when it went. */
const tombstoneOf = (project: ProjectInfo, deletedAt: ProjectTombstone['deletedAt']): ProjectTombstone => ({
  id: project.id,
  name: project.name,
  ...(project.handle === undefined ? {} : { handle: project.handle }),
  ...(project.aliases === undefined || project.aliases.length === 0 ? {} : { aliases: project.aliases }),
  folder: project.path,
  repos: (project.repos ?? []).flatMap(repo => (repo.remote === undefined ? [] : [repo.remote])),
  deletedAt,
});

/** A registration that did not become a record: the sentence is the daemon's own and goes back as a 422. */
class RegistrationRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistrationRefused';
  }
}

/**
 * The deepest registered project that holds `root` strictly inside its folder (not the same folder), if any. A project at the
 * home folder or above it holds nothing: it is a broad place, not a board, so a folder under it can still be added (an
 * older registry may carry one).
 */
const projectHolding = (projects: readonly ProjectInfo[], root: string, home: string): ProjectInfo | undefined =>
  projects
    .filter(project => project.path !== root && isAtOrUnder(root, project.path) && !isHomeOrAbove(project.path, home))
    .sort((a, b) => b.path.length - a.path.length)[0];

/** The registered projects that sit strictly inside `root`, as references (at most {@link MAX_CONTAINED_PROJECTS}). */
const projectsInside = (projects: readonly ProjectInfo[], root: string): ProjectRef[] =>
  projects
    .filter(project => project.path !== root && isAtOrUnder(project.path, root))
    .slice(0, MAX_CONTAINED_PROJECTS)
    .map(({ id, name }) => ({ id, name }));

const overlaps = (a: string, b: string): boolean => isAtOrUnder(a, b) || isAtOrUnder(b, a);

/**
 * The Git common directories a project is known to hold: its folder's, the repositories its scan found (every checkout it lists and
 * every directory the scan recorded, the one shared rule of `repoCommonDirectories`, not only the first checkout's own `.git`),
 * and the ones it was given from elsewhere. A repository has ONE owner however many checkouts it has (a main
 * checkout and its linked work trees share one common directory), so a clash is judged on these, not on checkout paths alone.
 * A project that is the home folder or above lists whatever its scan reaches, which owns nothing: its scan rows are left out.
 */
const commonDirectoriesOf = (project: ProjectInfo, home: string): string[] => [
  ...(project.git === undefined ? [] : [project.git.commonDirectory]),
  ...(isHomeOrAbove(project.path, home) ? [] : (project.repos ?? [])).flatMap(repo =>
    repoCommonDirectories(project.path, repo),
  ),
  ...(project.extraRepos ?? []).map(extra => extra.commonDirectory),
];

const clashRefusal = (message: string, owner: ProjectInfo): ProjectRefusal => ({
  code: REPO_CLASH_CODE,
  message,
  project: { id: owner.id, name: owner.name },
});

const insideRefusal = (root: string, holder: ProjectInfo): ProjectRefusal => ({
  code: INSIDE_PROJECT_CODE,
  message: `${basename(root)} is inside ${holder.name}, which is already a project.`,
  project: { id: holder.id, name: holder.name },
});

const homeRefusal = (root: string): ProjectRefusal => ({
  code: 'registration_failed',
  message: `${basename(root) || root} is your home folder or a folder above it, so it cannot be a project. Pick a folder inside your home.`,
});

/** The home folder (or one above it) asked for as a project WITHOUT a person's confirmation: the app shows two choices. */
const homeConfirmRefusal = (): ProjectRefusal => ({ code: HOME_FOLDER_CODE, message: HOME_FOLDER_WARNING });

/**
 * Why `project` may not be moved to `root` given every project there is, or `undefined` when it may: the folder is another
 * project's, is inside one, holds one, belongs to a repository another project owns, or overlaps a repository from elsewhere
 * `project` holds itself. `git` is the folder's own repository, if it is one.
 */
const moveClash = (
  projects: readonly ProjectInfo[],
  project: ProjectInfo,
  root: string,
  git: ProjectInfo['git'] | undefined,
  home: string,
): ProjectRefusal | undefined => {
  const others = projects.filter(each => each.id !== project.id);
  const name = basename(root) || root;
  const same = others.find(other => other.path === root);
  const holder = projectHolding(others, root, home);
  const holds = others.find(other => other.path !== root && isAtOrUnder(other.path, root));
  const shares = others.find(
    other =>
      (other.extraRepos ?? []).some(extra => overlaps(extra.path, root)) ||
      (git !== undefined && commonDirectoriesOf(other, home).includes(git.commonDirectory)),
  );
  if (same !== undefined) return clashRefusal(`${name} is already the folder of the project ${same.name}.`, same);
  if (holder !== undefined) return insideRefusal(root, holder);
  if (holds !== undefined)
    return clashRefusal(`${name} holds the project ${holds.name}, which is already a project.`, holds);
  if (shares !== undefined)
    return clashRefusal(`${name} already belongs to the project ${shares.name}. Remove it there first.`, shares);
  return (project.extraRepos ?? []).some(extra => overlaps(extra.path, root))
    ? failure(
        `${name} overlaps a repository from elsewhere that ${project.name} holds. Take that repository off the project first.`,
      )
    : undefined;
};

/** What a caller of `register` may add: only a person's route sets `confirmedHome`; the port other plugins use never does. */
export interface RegisterOptions {
  readonly confirmedHome?: boolean;
}

/** What a person's move may add: the home-folder yes, and a look at the folder before the project is pointed at it. */
export interface MoveOptions extends RegisterOptions {
  /**
   * Asked once the folder is known to be a usable folder and is not the project's own, before anything is written: the project as
   * it is now, the folder's resolved root and the Git attachment that will be written. A refusal it answers is the move's
   * answer; it may throw (the route's own errors).
   */
  readonly vet?: (
    project: ProjectInfo,
    root: string,
    git: ProjectInfo['git'],
    home: string,
  ) => Promise<ProjectRefusal | undefined>;
}

export interface RegistryDeps {
  readonly store: RegistryStore;
  readonly folders: ProjectFolders;
  readonly clock: RegistryClock;
  /** Where an SSH nickname in a remote really goes; without it a nickname stays as written. */
  readonly hostOf?: HostOf;
  readonly newId: () => string;
  /** Said after the write landed (§7.4). */
  readonly registered: (id: ProjectId) => void;
  /** Said after the record is gone; awaited, so what is kept about the project (its settings file) goes with it before `remove` answers. */
  readonly removed: (id: ProjectId) => void | Promise<void>;
  /**
   * Said when a registration answered a record that was already there. It is NOT a `registered` event (that stays one per
   * record, so an idempotent repeat announces nothing new); it only lets what is held about the folder know it was named again.
   */
  readonly reregistered?: (id: ProjectId) => void;
  /** Said after a project's linked accounts really changed (not for a write of the same list). */
  readonly accountsChanged?: (id: ProjectId) => void;
  /** Said after a project record was really rewritten (a rename, repositories, accounts). */
  readonly changed?: (id: ProjectId) => void;
  /**
   * Said after a project’s folder really changed, with the folder it left and the one it is in now (what is held about the
   * old folder is stale). Awaited, so what follows the folder is settled before `move` answers; a failure there never
   * undoes the move, so the caller catches its own.
   */
  readonly moved?: (id: ProjectId, from: string, to: string) => void | Promise<void>;
}

/**
 * The daemon's authoritative project registry (today's `FileProjectCatalog`). This deliberately has no scan method: a
 * folder observed in a ferret is a discovery, not a project, until the caller explicitly confirms it through
 * `register`.
 */
export class ProjectRegistry {
  constructor(private readonly deps: RegistryDeps) {}

  /**
   * Every project, each with its handle. A record written before handles has none: it is given one here, in the one serial
   * step, so the list a caller reads always has them and a second reader finds them already made.
   */
  async list(): Promise<readonly ProjectInfo[]> {
    const read = await this.deps.store.read();
    if (read.every(project => project.handle !== undefined)) return read;
    await this.deps.store.update(current => withHandles(current));
    return await this.deps.store.read();
  }

  async find(id: ProjectId): Promise<ProjectInfo | undefined> {
    return (await this.list()).find(project => project.id === id);
  }

  /**
   * Registers a folder. A folder (or git repository) already registered answers with the record that is already
   * there, so the call is idempotent. The read-dedupe-write is one serial step in the store, so two registrations at
   * once (an owner's `fy project add` and a ferret's first card in the same repository) make one record.
   *
   * A folder INSIDE a registered project is refused (`inside_project`, naming that project): the project's repos step lists
   * what is inside, and a second project there would split its board. A new or cloned folder is refused BEFORE it is made.
   * A folder that CONTAINS registered projects is registered, and the answer lists them in `contains`.
   */
  async register(
    request: RegisterProjectRequest,
    progress?: ReportProgress,
    options: RegisterOptions = {},
  ): Promise<Result<ProjectRegistration, ProjectRefusal>> {
    // Only an existing folder can be the home folder (a new folder or a clone is made, so it cannot already be there).
    const confirmedHome = options.confirmedHome === true && request.kind === 'existing-folder';
    const insideAlready = await this.refuseInside(request);
    if (insideAlready !== undefined) return err(insideAlready);
    const home = await this.deps.folders.home();
    // The named folder is judged before anything is made, and the resolved one after (a link into the home is the home).
    const named = ProjectPathSchema.safeParse(request.path);
    if (named.success && !confirmedHome && isHomeOrAbove(resolve(named.data), home)) return err(homeConfirmRefusal());
    let root: string;
    let git: ProjectInfo['git'] | undefined;
    try {
      root = await this.materialize(request, progress);
      const commonDirectory = await this.deps.folders.gitCommonDirectory(root);
      git = commonDirectory === undefined ? undefined : { commonDirectory };
      if (!confirmedHome && isHomeOrAbove(root, home)) return err(homeConfirmRefusal());
    } catch (error) {
      return err(refusal(error));
    }
    progress?.({ phase: 'registering' });
    let created: ProjectInfo | undefined;
    let answer: ProjectInfo | undefined;
    let refused: ProjectRefusal | undefined;
    let contains: ProjectRef[] = [];
    await this.deps.store.update(current => {
      contains = projectsInside(current.projects, root);
      const duplicate = current.projects.find(
        project => project.path === root || (git !== undefined && project.git?.commonDirectory === git.commonDirectory),
      );
      if (duplicate !== undefined) {
        answer = duplicate;
        return current;
      }
      // A folder that is, holds, or shares a repository with another project's repository from elsewhere would give two projects
      // one owner, so it is refused here, in the same serial step that would write it, naming the project that holds it.
      const holdsExtra = current.projects.find(project =>
        (project.extraRepos ?? []).some(
          extra => overlaps(extra.path, root) || (git !== undefined && extra.commonDirectory === git.commonDirectory),
        ),
      );
      if (holdsExtra !== undefined) {
        const name = basename(root) || root;
        refused = clashRefusal(
          `${name} holds a repository that already belongs to the project ${holdsExtra.name}. Remove it there first.`,
          holdsExtra,
        );
        return current;
      }
      const holder = projectHolding(current.projects, root, home);
      if (holder !== undefined) {
        refused = insideRefusal(root, holder);
        return current;
      }
      // A deleted project's board comes back by its id: the id, and the name it had, are reused and its tombstone is spent.
      const restored =
        request.restore === undefined || request.restore === 'fresh'
          ? undefined
          : (current.tombstones ?? []).find(tombstone => tombstone.id === request.restore);
      if (request.restore !== undefined && request.restore !== 'fresh' && restored === undefined) {
        refused = failure(NO_TOMBSTONE_MESSAGE);
        return current;
      }
      const record: ProjectInfo = {
        id: restored?.id ?? (this.deps.newId() as ProjectId),
        name: request.name ?? restored?.name ?? basename(root),
        path: root,
        source: request.kind,
        createdAt: this.deps.clock.now(),
        ...(git === undefined ? {} : { git }),
      };
      const { tombstones: before, ...rest } = current;
      const tombstones = (before ?? []).filter(tombstone => tombstone.id !== restored?.id);
      // A brought-back board keeps the handles it had (its tombstone held them, so nobody else was given them); a new project, or
      // an old record with none, is given its handle by `withHandles` in this same step.
      const kept: ProjectInfo =
        restored?.handle === undefined
          ? record
          : {
              ...record,
              ...renameHandles({
                name: record.name,
                handle: restored.handle,
                aliases: restored.aliases ?? [],
                taken: takenHandles({ projects: current.projects, tombstones: before ?? [] }),
              }),
            };
      const filled = withHandles({
        ...rest,
        projects: [...current.projects, kept],
        ...(tombstones.length === 0 ? {} : { tombstones }),
      });
      // The record as written, handle included.
      const written = filled.projects.find(project => project.id === kept.id) ?? kept;
      created = written;
      answer = written;
      return filled;
    });
    if (refused !== undefined) return err(refused);
    if (created !== undefined) this.deps.registered(created.id);
    else if (answer !== undefined) this.deps.reregistered?.(answer.id);
    return ok({ ...(answer as ProjectInfo), ...(contains.length === 0 ? {} : { contains }) });
  }

  /**
   * The `inside_project` refusal for a NEW folder or a CLONE whose named folder is inside a registered project, or
   * `undefined`. It reads only the registry (nothing is made), so a clone can be refused before its job starts.
   */
  async refuseInside(request: RegisterProjectRequest): Promise<ProjectRefusal | undefined> {
    if (request.kind !== 'new-folder' && request.kind !== 'clone') return undefined;
    const named = ProjectPathSchema.safeParse(request.path);
    if (!named.success) return undefined;
    const root = resolve(named.data);
    const holder = projectHolding(await this.list(), root, await this.deps.folders.home());
    return holder === undefined ? undefined : insideRefusal(root, holder);
  }

  /** Forgets a registered project; the folder itself is left alone. */
  async remove(id: ProjectId): Promise<Result<ProjectInfo, ProjectRefusal>> {
    let gone: ProjectInfo | undefined;
    await this.deps.store.update(current => {
      gone = current.projects.find(project => project.id === id);
      if (gone === undefined) return current;
      // The id is never reused: what is left of the project says "gone" for it, and recognises the same folder added again.
      const tombstones = [...(current.tombstones ?? []), tombstoneOf(gone, this.deps.clock.now())].slice(
        -MAX_TOMBSTONES,
      );
      return { ...current, projects: current.projects.filter(project => project.id !== id), tombstones };
    });
    if (gone === undefined) return err({ code: 'not_found', message: `no project ${id}` });
    await this.deps.removed(id);
    return ok(gone);
  }

  /** The deleted project with this id, or `undefined`: an id is gone when its tombstone is here. */
  async tombstone(id: ProjectId): Promise<ProjectTombstone | undefined> {
    return (await this.deps.store.tombstones()).find(tombstone => tombstone.id === id);
  }

  /**
   * The deleted project a registration would match, or `undefined`: the same folder, or the repository the folder holds or the
   * clone names. A folder that is already a project matches nothing (the registration answers that project). Reads only.
   */
  async restoreOffer(request: RegisterProjectRequest): Promise<TombstoneRef | undefined> {
    const tombstones = await this.deps.store.tombstones();
    const named = ProjectPathSchema.safeParse(request.path);
    if (tombstones.length === 0 || !named.success) return undefined;
    const folder = resolve(named.data);
    const { folders } = this.deps;
    if ((await this.list()).some(project => project.path === folder)) return undefined;
    const present =
      request.kind === 'new-folder' || request.kind === 'clone' ? false : await folders.isDirectory(folder);
    const places = new Set([folder, ...(present ? [await folders.canonical(folder).catch(() => folder)] : [])]);
    const remote =
      request.kind === 'clone'
        ? request.url
        : present
          ? await folders.gitRemote(folder).catch(() => undefined)
          : undefined;
    const key = remote === undefined ? undefined : addressKey(remote);
    const match = tombstones.findLast(
      tombstone =>
        places.has(tombstone.folder) || (key !== undefined && tombstone.repos.some(repo => addressKey(repo) === key)),
    );
    return match === undefined ? undefined : { id: match.id, name: match.name, deletedAt: match.deletedAt };
  }

  /** Archives a project: hidden from the main list, no new ferret in it. Nothing is deleted. Archived already answers it as it is. */
  async archive(id: ProjectId): Promise<Result<ProjectInfo, ProjectRefusal>> {
    return await this.change(id, project =>
      project.archivedAt === undefined ? { ...project, archivedAt: this.deps.clock.now() } : project,
    );
  }

  /** Puts an archived project back. A project that is not archived answers as it is. */
  async unarchive(id: ProjectId): Promise<Result<ProjectInfo, ProjectRefusal>> {
    return await this.change(id, project => {
      const { archivedAt: _before, ...rest } = project;
      return rest;
    });
  }

  /**
   * Renames a project (B5-19 S11): the name, and nothing else. The id, the folder, the board and the history are the
   * project's and stay. A name that is the same is not a write.
   */
  async rename(id: ProjectId, name: string): Promise<Result<ProjectInfo, ProjectRefusal>> {
    // A new name is a new handle; the old ones stay as aliases (`renameHandles`), and a handle or alias in use is never taken.
    return await this.change(id, (project, file) => {
      if (project.name === name) return project;
      const kept = renameHandles({
        name,
        handle: project.handle ?? '',
        aliases: project.aliases ?? [],
        taken: takenHandles(file),
      });
      return { ...project, name, handle: kept.handle, ...(kept.aliases.length === 0 ? {} : { aliases: kept.aliases }) };
    });
  }

  /**
   * Moves a project to another folder (Projects design, "Folder moved"): the person moved it on disk and says where it is now.
   * The id, name, accounts, repositories from elsewhere and everything else kept by id stay; the folder changes, and the git
   * attachment follows the new folder. The same folder answers the project as it is (no write). Refused, naming the project
   * where one is involved: a folder that does not exist or is Ferretry's own, the home folder without a person's
   * confirmation, another project's folder, a folder inside a project, one that holds a project, a repository another
   * project already owns, or one that overlaps a repository from elsewhere this project holds. Everything is judged in
   * the same serial step that writes, so two moves at once cannot both land on one folder.
   */
  async move(
    id: ProjectId,
    requested: string,
    options: MoveOptions = {},
  ): Promise<Result<ProjectInfo, ProjectRefusal>> {
    const parsed = ProjectPathSchema.safeParse(requested);
    if (!parsed.success) return err(failure(ProjectPathMustBeAbsoluteMessage));
    const { folders } = this.deps;
    const confirmedHome = options.confirmedHome === true;
    const named = resolve(parsed.data);
    const home = await folders.home();
    if (!confirmedHome && isHomeOrAbove(named, home)) return err(homeConfirmRefusal());
    let root: string;
    let git: ProjectInfo['git'] | undefined;
    try {
      if (!(await folders.isDirectory(named))) return err(failure('That folder does not exist.'));
      if (!(await folders.mayName(named))) return err(failure('That folder is one Ferretry keeps for itself.'));
      root = await folders.canonical(named);
      const commonDirectory = await folders.gitCommonDirectory(root);
      git = commonDirectory === undefined ? undefined : { commonDirectory };
    } catch (error) {
      return err(refusal(error));
    }
    if (!confirmedHome && isHomeOrAbove(root, home)) return err(homeConfirmRefusal());
    // A folder the project may not have at all is refused as that, before anyone is asked about its repository.
    let refused: ProjectRefusal | undefined;
    let answer: ProjectInfo | undefined;
    let wrote = false;
    let left = '';
    await this.deps.store.update(async current => {
      const project = current.projects.find(each => each.id === id);
      if (project === undefined) {
        refused = { code: 'not_found', message: `no project ${id}` };
        return current;
      }
      left = project.path;
      if (project.path === root) {
        answer = project;
        return current;
      }
      refused = moveClash(current.projects, project, root, git, home);
      if (refused !== undefined) return current;
      refused = await options.vet?.(project, root, git, home);
      if (refused !== undefined) return current;
      const { git: _before, ...rest } = project;
      const next: ProjectInfo = { ...rest, path: root, ...(git === undefined ? {} : { git }) };
      answer = next;
      wrote = true;
      return { ...current, projects: current.projects.map(each => (each.id === id ? next : each)) };
    });
    if (refused !== undefined) return err(refused);
    if (answer === undefined) return err({ code: 'not_found', message: `no project ${id}` });
    if (wrote) {
      this.deps.changed?.(id);
      await this.deps.moved?.(id, left, root);
    }
    return ok(answer);
  }

  /**
   * Replaces the git accounts a project uses (ids, in order; the first is the default). Repeats are dropped, the first
   * kept. An empty list takes the field away, so a project that never had accounts stays as it was written. The ids are
   * links only: nothing here asks whether an account exists, and a link outlives the account it names.
   */
  async setAccounts(
    id: ProjectId,
    accounts: readonly string[],
    was?: readonly string[],
  ): Promise<Result<ProjectInfo, ProjectRefusal>> {
    const unique = [...new Set(accounts)];
    let moved = false;
    let stale = false;
    const set = await this.change(id, project => {
      // `was` is the list the person was shown: compared here, in the update that writes, so two yeses in one second cannot both pass.
      if (was !== undefined && JSON.stringify(project.accounts ?? []) !== JSON.stringify(was)) {
        stale = true;
        return project;
      }
      const { accounts: _before, ...rest } = project;
      moved = JSON.stringify(project.accounts ?? []) !== JSON.stringify(unique);
      return unique.length === 0 ? rest : { ...rest, accounts: unique };
    });
    if (stale)
      return err({
        code: 'changed',
        message: 'the Git accounts of this project changed since they were shown, so nothing was linked',
      });
    if (set.ok && moved) this.deps.accountsChanged?.(id);
    return set;
  }

  /**
   * Keeps what a scan found. A repository found again keeps the account it was given (by path) while it is the SAME repository (see {@link sameRepository}). When the scan saw
   * everything (`complete`), one no longer found is dropped with it; when it did not (a bound, a refusal, a read that
   * failed), what it did not see is NOT known to be gone, so every stored repository it did not find stays as it was, with
   * its account link, and only what was found is added or refreshed. Nothing is written when nothing changed.
   *
   * `listChanged` is called when THIS record step changed the stored list. That is decided inside the serial store update,
   * against the list that step read, never against a snapshot taken before the scan: two scans that overlap each see the
   * other's write, so the one that persists a change is the one that says so.
   *
   * `scannedRoot` is the folder the scan read. It is compared with the project's folder INSIDE that serial update: a scan that
   * began before a move read the old folder, so its rows are dropped (nothing is written) and the record answers as it stands.
   */
  async recordRepos(
    id: ProjectId,
    found: readonly Omit<ProjectRepo, 'account'>[],
    complete: boolean,
    listChanged: () => void = () => undefined,
    scannedRoot?: string,
  ): Promise<Result<ProjectInfo, ProjectRefusal>> {
    let moved = false;
    const kept = await this.change(id, project => {
      if (scannedRoot !== undefined && project.path !== scannedRoot) return project;
      const before = project.repos ?? [];
      const seen = found.map(repo => {
        // A pin is the owner's choice for ONE repository: a different origin that now sits at the same path starts unpinned.
        const prior = before.find(known => known.path === repo.path);
        const account = prior !== undefined && sameRepository(prior, repo) ? prior.account : undefined;
        return account === undefined ? repo : { ...repo, account };
      });
      const unseen = complete ? [] : before.filter(known => !found.some(repo => repo.path === known.path));
      // On a scan that did not see everything, every SAVED path (found again or not) is admitted first and only then the new
      // ones, up to the cap: a partial scan that fills the cap must never evict a saved repository or its account link.
      const saved = (repo: { readonly path: string }): boolean => before.some(known => known.path === repo.path);
      const ordered = complete ? seen : [...seen.filter(saved), ...unseen, ...seen.filter(repo => !saved(repo))];
      const repos = ordered
        .slice(0, MAX_PROJECT_REPOS)
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      moved = JSON.stringify(repos) !== JSON.stringify(before);
      const { repos: _before, ...rest } = project;
      return repos.length === 0 ? rest : { ...rest, repos };
    });
    if (kept.ok && moved) listChanged();
    return kept;
  }

  /**
   * Adds a git repository from elsewhere to a project (owner Q1). The folder must be absolute, an existing checkout's top, and
   * OUTSIDE the project's folder (a repository inside is the scan's). A repository another project holds, as its folder, something
   * in it, one of its own repositories from elsewhere, or another checkout of the same repository (a linked work tree: one
   * Git common directory has one owner), is a clash: refused with a sentence naming that project. Adding one the
   * project already has answers the project unchanged.
   */
  async addExtraRepo(id: ProjectId, requested: string): Promise<Result<ProjectInfo, ProjectRefusal>> {
    const parsed = ExtraRepoRequestSchema.safeParse({ path: requested });
    if (!parsed.success) return err(failure(ExtraRepoMustBeAbsoluteMessage));
    const { folders } = this.deps;
    const named = resolve(parsed.data.path);
    const home = await folders.home();
    if (isHomeOrAbove(named, home)) return err(homeRefusal(named));
    let root: string;
    let common: string;
    let origin: Awaited<ReturnType<typeof describeRemoteVia>>;
    try {
      if (!(await folders.isDirectory(named))) return err(failure('That folder does not exist.'));
      if (!(await folders.mayName(named))) return err(failure('That folder is one Ferretry keeps for itself.'));
      root = await folders.canonical(named);
      const found = await folders.gitCommonDirectory(root);
      if (found === undefined || !(await folders.isCheckout(root, found)))
        return err(failure(`${basename(root) || root} is not the top of a git repository.`));
      common = found;
      // What the repository's origin names, read now so a push or a PR from it can be matched to the project later. An
      // unreadable remote is no reason to refuse the folder: it is just a repository no remote matches.
      const url = await folders.gitRemote(root).catch(() => undefined);
      origin =
        url === undefined ? undefined : await describeRemoteVia(url, onceEach(this.deps.hostOf ?? (async () => null)));
    } catch (error) {
      return err(refusal(error));
    }
    if (isHomeOrAbove(root, home)) return err(homeRefusal(root));
    let refused: ProjectRefusal | undefined;
    let answer: ProjectInfo | undefined;
    await this.deps.store.update(current => {
      const project = current.projects.find(each => each.id === id);
      if (project === undefined) {
        refused = { code: 'not_found', message: `no project ${id}` };
        return current;
      }
      const own = project.extraRepos ?? [];
      if (own.some(extra => extra.path === root)) {
        answer = project;
        return current;
      }
      const name = basename(root) || root;
      if (isAtOrUnder(root, project.path))
        refused = failure(`${name} is already inside ${project.name}'s folder, so the project finds it itself.`);
      else if (isAtOrUnder(project.path, root))
        refused = failure(
          `${project.name}'s folder is inside ${name}, so it cannot be added as a repository from elsewhere.`,
        );
      else if (own.some(extra => isAtOrUnder(root, extra.path) || isAtOrUnder(extra.path, root)))
        refused = failure(`${name} overlaps a repository this project already holds.`);
      else if (own.length >= MAX_EXTRA_REPOS)
        refused = failure(`A project holds at most ${MAX_EXTRA_REPOS} repositories from elsewhere.`);
      for (const other of current.projects) {
        if (refused !== undefined) break;
        if (other.id === project.id) continue;
        // The same repository through another checkout (a linked work tree) is the other project's too: the common directory says so.
        const holds =
          (!isHomeOrAbove(other.path, home) && overlaps(root, other.path)) ||
          (other.extraRepos ?? []).some(extra => overlaps(root, extra.path)) ||
          commonDirectoriesOf(other, home).includes(common);
        if (holds)
          refused = clashRefusal(`${name} already belongs to the project ${other.name}. Remove it there first.`, other);
      }
      if (refused !== undefined) return current;
      const next: ProjectInfo = {
        ...project,
        extraRepos: [...own, { path: root, commonDirectory: common, addedAt: this.deps.clock.now(), ...origin }].sort(
          (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
        ),
      };
      answer = next;
      return { ...current, projects: current.projects.map(each => (each.id === id ? next : each)) };
    });
    if (refused !== undefined) return err(refused);
    return answer === undefined ? err({ code: 'not_found', message: `no project ${id}` }) : ok(answer);
  }

  /** Takes a repository from elsewhere off a project (the folder is left alone). One that is not held answers the project as it is. */
  async removeExtraRepo(id: ProjectId, requested: string): Promise<Result<ProjectInfo, ProjectRefusal>> {
    const parsed = ExtraRepoRequestSchema.safeParse({ path: requested });
    if (!parsed.success) return err(failure(ExtraRepoMustBeAbsoluteMessage));
    const spelled = resolve(parsed.data.path);
    // The folder may be gone, so the stored spelling is matched as given first; a link is followed only when it can be.
    const real = await this.deps.folders.canonical(spelled).catch(() => spelled);
    return await this.change(id, project => {
      const { extraRepos, ...rest } = project;
      const kept = (extraRepos ?? []).filter(extra => extra.path !== spelled && extra.path !== real);
      return kept.length === 0 ? rest : { ...rest, extraRepos: kept };
    });
  }

  /** Pins one account on the repository row at `path` (the row a copy just made); nothing else of the record moves. */
  async pinRepoAccount(id: ProjectId, path: string, account: string): Promise<Result<ProjectInfo, ProjectRefusal>> {
    return await this.change(id, project => ({
      ...project,
      repos: (project.repos ?? []).map(repo => (repo.path === path ? { ...repo, account } : repo)),
    }));
  }

  /** One project record rewritten in the one serial store step; the write is skipped when the record is unchanged. */
  private async change(
    id: ProjectId,
    edit: (project: ProjectInfo, file: ProjectsFile) => ProjectInfo,
  ): Promise<Result<ProjectInfo, ProjectRefusal>> {
    let answer: ProjectInfo | undefined;
    let wrote = false;
    await this.deps.store.update(before => {
      // A record with no handle is given one first, so every edit sees a file where each project has its own.
      const current = withHandles(before);
      const at = current.projects.findIndex(project => project.id === id);
      const project = current.projects[at];
      if (project === undefined) return current;
      const next = edit(project, current);
      answer = next;
      if (JSON.stringify(next) === JSON.stringify(project)) return current;
      wrote = true;
      return { ...current, projects: current.projects.map((each, index) => (index === at ? next : each)) };
    });
    if (wrote) this.deps.changed?.(id);
    return answer === undefined ? err({ code: 'not_found', message: `no project ${id}` }) : ok(answer);
  }

  private async materialize(request: RegisterProjectRequest, progress?: ReportProgress): Promise<string> {
    // The contract schema owns the absolute-path decision; enforce that same schema here, before resolve(), so a
    // direct caller cannot bypass the trust boundary the route's parse forms. resolve() is total, so checking its
    // output would be a dead guard — a relative input would become absolute against this daemon's cwd.
    const parsed = ProjectPathSchema.safeParse(request.path);
    if (!parsed.success) throw new RegistrationRefused('project path must be absolute');
    const requested = resolve(parsed.data);
    const { folders } = this.deps;
    // The fence first: a new folder or a clone is made only where the owner may name a project at all.
    if (request.kind !== 'existing-folder' && !(await folders.mayName(requested)))
      throw new RegistrationRefused('project path is inside a folder Ferretry keeps for itself');
    if (request.kind === 'new-folder') {
      await folders.makeDirectory(requested);
      if (request.initializeGit) await folders.gitInit(requested);
    } else if (request.kind === 'clone') {
      // The same re-parse as the path, for the same reason: a direct caller skips the route's parse.
      const url = ProjectCloneUrlSchema.safeParse(request.url);
      if (!url.success) throw new RegistrationRefused(ProjectCloneUrlUnsupportedMessage);
      await folders.gitClone(url.data, requested, progress);
    }
    if (!(await folders.isDirectory(requested)))
      throw new RegistrationRefused('project path is not an existing directory');
    return await folders.canonical(requested);
  }
}

/** Said when a person chose to bring a board back and its tombstone is no longer there. */
const NO_TOMBSTONE_MESSAGE =
  'That deleted project is no longer remembered, so its board cannot come back. Start fresh instead.';

const refusal = (error: unknown): ProjectRefusal => ({
  code: 'registration_failed',
  message: error instanceof Error && error.message !== '' ? error.message : 'the project could not be registered',
});

/** A plain refusal with the daemon's own sentence. */
const failure = (message: string): ProjectRefusal => ({ code: 'registration_failed', message });

import { basename, resolve } from 'node:path';
import { isAtOrUnder, isHomeOrAbove } from '../features/folders/fence.ts';
import { err, ok, type Result } from '@ferretry/std';
import {
  INSIDE_PROJECT_CODE,
  MAX_CONTAINED_PROJECTS,
  MAX_PROJECT_REPOS,
  ProjectCloneUrlSchema,
  ProjectCloneUrlUnsupportedMessage,
  type ProjectId,
  type ProjectInfo,
  type ProjectRef,
  type ProjectRegistration,
  type ProjectRepo,
  ProjectPathSchema,
  type ProjectRefusal,
  type RegisterProjectRequest,
} from '../../contract/index.ts';
import type { ReportProgress } from '../features/jobs/index.ts';
import type { ProjectFolders, RegistryClock, RegistryStore } from './ports.ts';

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

const insideRefusal = (root: string, holder: ProjectInfo): ProjectRefusal => ({
  code: INSIDE_PROJECT_CODE,
  message: `${basename(root)} is inside ${holder.name}, which is already a project.`,
  project: { id: holder.id, name: holder.name },
});

const homeRefusal = (root: string): ProjectRefusal => ({
  code: 'registration_failed',
  message: `${basename(root) || root} is your home folder or a folder above it, so it cannot be a project. Pick a folder inside your home.`,
});

export interface RegistryDeps {
  readonly store: RegistryStore;
  readonly folders: ProjectFolders;
  readonly clock: RegistryClock;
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
}

/**
 * The daemon's authoritative project registry (today's `FileProjectCatalog`). This deliberately has no scan method: a
 * folder observed in a ferret is a discovery, not a project, until the caller explicitly confirms it through
 * `register`.
 */
export class ProjectRegistry {
  constructor(private readonly deps: RegistryDeps) {}

  async list(): Promise<readonly ProjectInfo[]> {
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
  ): Promise<Result<ProjectRegistration, ProjectRefusal>> {
    const insideAlready = await this.refuseInside(request);
    if (insideAlready !== undefined) return err(insideAlready);
    const home = await this.deps.folders.home();
    // The named folder is judged before anything is made, and the resolved one after (a link into the home is the home).
    const named = ProjectPathSchema.safeParse(request.path);
    if (named.success && isHomeOrAbove(resolve(named.data), home)) return err(homeRefusal(resolve(named.data)));
    let root: string;
    let git: ProjectInfo['git'] | undefined;
    try {
      root = await this.materialize(request, progress);
      const commonDirectory = await this.deps.folders.gitCommonDirectory(root);
      git = commonDirectory === undefined ? undefined : { commonDirectory };
      if (isHomeOrAbove(root, home)) return err(homeRefusal(root));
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
      const holder = projectHolding(current.projects, root, home);
      if (holder !== undefined) {
        refused = insideRefusal(root, holder);
        return current;
      }
      const record: ProjectInfo = {
        id: this.deps.newId() as ProjectId,
        name: request.name ?? basename(root),
        path: root,
        source: request.kind,
        createdAt: this.deps.clock.now(),
        ...(git === undefined ? {} : { git }),
      };
      created = record;
      answer = record;
      return { ...current, projects: [...current.projects, record] };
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
      return { ...current, projects: current.projects.filter(project => project.id !== id) };
    });
    if (gone === undefined) return err({ code: 'not_found', message: `no project ${id}` });
    await this.deps.removed(id);
    return ok(gone);
  }

  /**
   * Renames a project (B5-19 S11): the name, and nothing else. The id, the folder, the board and the history are the
   * project's and stay. A name that is the same is not a write.
   */
  async rename(id: ProjectId, name: string): Promise<Result<ProjectInfo, ProjectRefusal>> {
    return await this.change(id, project => ({ ...project, name }));
  }

  /**
   * Replaces the git accounts a project uses (ids, in order; the first is the default). Repeats are dropped, the first
   * kept. An empty list takes the field away, so a project that never had accounts stays as it was written. The ids are
   * links only: nothing here asks whether an account exists, and a link outlives the account it names.
   */
  async setAccounts(id: ProjectId, accounts: readonly string[]): Promise<Result<ProjectInfo, ProjectRefusal>> {
    const unique = [...new Set(accounts)];
    let moved = false;
    const set = await this.change(id, project => {
      const { accounts: _before, ...rest } = project;
      moved = JSON.stringify(project.accounts ?? []) !== JSON.stringify(unique);
      return unique.length === 0 ? rest : { ...rest, accounts: unique };
    });
    if (set.ok && moved) this.deps.accountsChanged?.(id);
    return set;
  }

  /**
   * Keeps what a scan found. A repository found again keeps the account it was given (by path). When the scan saw
   * everything (`complete`), one no longer found is dropped with it; when it did not (a bound, a refusal, a read that
   * failed), what it did not see is NOT known to be gone, so every stored repository it did not find stays as it was, with
   * its account link, and only what was found is added or refreshed. Nothing is written when nothing changed.
   *
   * `listChanged` is called when THIS record step changed the stored list. That is decided inside the serial store update,
   * against the list that step read, never against a snapshot taken before the scan: two scans that overlap each see the
   * other's write, so the one that persists a change is the one that says so.
   */
  async recordRepos(
    id: ProjectId,
    found: readonly Omit<ProjectRepo, 'account'>[],
    complete: boolean,
    listChanged: () => void = () => undefined,
  ): Promise<Result<ProjectInfo, ProjectRefusal>> {
    let moved = false;
    const kept = await this.change(id, project => {
      const before = project.repos ?? [];
      const seen = found.map(repo => {
        const account = before.find(known => known.path === repo.path)?.account;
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

  /** One project record rewritten in the one serial store step; the write is skipped when the record is unchanged. */
  private async change(
    id: ProjectId,
    edit: (project: ProjectInfo) => ProjectInfo,
  ): Promise<Result<ProjectInfo, ProjectRefusal>> {
    let answer: ProjectInfo | undefined;
    await this.deps.store.update(current => {
      const at = current.projects.findIndex(project => project.id === id);
      const project = current.projects[at];
      if (project === undefined) return current;
      const next = edit(project);
      answer = next;
      if (JSON.stringify(next) === JSON.stringify(project)) return current;
      return { ...current, projects: current.projects.map((each, index) => (index === at ? next : each)) };
    });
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

const refusal = (error: unknown): ProjectRefusal => ({
  code: 'registration_failed',
  message: error instanceof Error && error.message !== '' ? error.message : 'the project could not be registered',
});

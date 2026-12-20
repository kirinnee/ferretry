import {
  nixpkgsAttribute,
  nixpkgsRef,
  type PackageEntry,
  pinnedFlake,
  projectFlakes,
  type ProjectToolsFile,
  type ToolHeldAnswer,
  type ToolInstalls,
  type ToolMovedAnswer,
  type ToolPackage,
  type ToolPrevious,
  type ToolUndoRequest,
  type ToolUpdateRequest,
  type ToolUpdateRow,
  type ToolUpdatesAnswer,
} from '../../../contract/index.ts';
import type { ChangeProject, PreparedUpdate } from '../project-change.ts';
import {
  type FlakeFacts,
  type InstallFiles,
  type KnownProject,
  type PackageFiles,
  type ProjectDirectory,
  type ToolPrograms,
  ToolsRefused,
} from '../ports.ts';
import { knownProjects, resolveProject } from '../projects.ts';

export type ListedEntry = { readonly pin: string; readonly entry?: PackageEntry } | { readonly unavailable: string };

export interface ToolUpdatesDeps {
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly installs: Pick<InstallFiles, 'all' | 'etag' | 'held' | 'write'>;
  readonly projects: ProjectDirectory;
  /** The pinned Nix list's entry for one attribute. */
  readonly list: (attribute: string) => Promise<ListedEntry>;
  readonly facts: FlakeFacts;
  readonly programs: Pick<ToolPrograms, 'prepare' | 'state'>;
  /** The one way a project's tools are written (`ToolsService.change`). */
  readonly change: ChangeProject;
}

/** What an update would do, for a person or an ask: from the version run now to the one at a revision of the pinned list. */
export interface UpdateOffer {
  readonly rev: string;
  readonly version: string;
  readonly from?: string;
}

interface Installed {
  readonly pkg: ToolPackage;
  readonly attribute: string;
}

const named = (project: KnownProject) => ({ id: project.id, name: project.name });

/**
 * Update and undo (REG TL-5), per project. An update pins the project's copy of a tool to the nixpkgs revision the Nix list
 * stands for and remembers what it ran before; undo goes back to exactly that. Nothing here builds in a request and nothing
 * is switched by a job: the file says what the project wants, the build runs in the background, and `run-command` keeps the
 * version before running until the new one has built.
 */
export class ToolUpdates {
  constructor(private readonly deps: ToolUpdatesDeps) {}

  /** The tools of a project (or of every project) that can be updated or have been. */
  async rows(projectRef?: string, only?: string): Promise<ToolUpdatesAnswer> {
    const projects =
      projectRef === undefined
        ? await knownProjects(this.deps.projects)
        : [await resolveProject(this.deps.projects, projectRef)];
    let unavailable: string | undefined;
    const found = projects.flatMap(project =>
      Object.entries(this.deps.installs.all().get(project.id)?.tools ?? {})
        .filter(([tool]) => only === undefined || tool === only)
        .map(([tool, entry]) => ({ project, tool, entry })),
    );
    const rows = await Promise.all(
      found.map(async ({ project, tool, entry }): Promise<ToolUpdateRow | undefined> => {
        const installed = await this.#installed(tool);
        if (installed === undefined) return undefined;
        const version = await this.#version(installed.pkg, entry);
        const listed = await this.deps.list(installed.attribute);
        if ('unavailable' in listed) unavailable = listed.unavailable;
        const newer = 'unavailable' in listed ? undefined : listed.entry?.version;
        const build = this.#build(installed.pkg, entry);
        const before = entry.previous;
        const beforeVersion = before?.pin?.version ?? before?.version;
        return {
          project: named(project),
          tool,
          ...(version === undefined ? {} : { version }),
          ...('unavailable' in listed || newer === undefined || newer === version || listed.pin === entry.pin?.rev
            ? {}
            : { next: { version: newer, rev: listed.pin } }),
          ...(entry.pin === undefined ? {} : { pinned: entry.pin.rev }),
          ...(before === undefined ? {} : { undo: beforeVersion === undefined ? {} : { version: beforeVersion } }),
          ...(build === undefined ? {} : { build }),
        };
      }),
    );
    return {
      rows: rows
        .filter((row): row is ToolUpdateRow => row !== undefined)
        .toSorted((a, b) => a.tool.localeCompare(b.tool) || a.project.name.localeCompare(b.project.name)),
      ...(unavailable === undefined ? {} : { unavailable }),
    };
  }

  /** What an update of this project's tool would be now, or why there is none. Fetches the revision, so applying it is quick. */
  async offer(projectId: string, tool: string): Promise<UpdateOffer | { readonly refused: string }> {
    const installed = await this.#installed(tool);
    const entry = this.deps.installs.all().get(projectId)?.tools[tool];
    if (installed === undefined || entry === undefined) return { refused: this.#notUpdatable(tool) };
    const listed = await this.deps.list(installed.attribute);
    if ('unavailable' in listed) return { refused: listed.unavailable };
    const from = await this.#version(installed.pkg, entry);
    if (listed.entry?.version === undefined)
      return { refused: `the Nix list names no version of ${installed.attribute}` };
    if (listed.entry.version === from)
      return { refused: `${tool} is already at ${from}, the newest the Nix list holds` };
    const target = await this.#target(installed.attribute, listed.pin);
    if ('refused' in target) return target;
    return { rev: listed.pin, version: target.version, ...(from === undefined ? {} : { from }) };
  }

  /** A person's update: the revision they were shown, which must still be the list's. */
  async update(request: ToolUpdateRequest): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    const project = await this.#holder(request.tool, request.project);
    const installed = await this.#installed(request.tool);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(request.tool));
    // Asking again for the revision already pinned starts its build again, even once the list has moved on.
    if (this.deps.installs.all().get(project.id)?.tools[request.tool]?.pin?.rev !== request.to) {
      const listed = await this.deps.list(installed.attribute);
      if ('unavailable' in listed) throw new ToolsRefused(503, listed.unavailable);
      if (listed.pin !== request.to)
        throw new ToolsRefused(409, 'the Nix list has moved since you looked: look at the update again');
    }
    return await this.move(project, request.tool, request.to);
  }

  /** Pins the project's tool to a revision of nixpkgs. The caller has decided that this revision was approved. */
  async move(project: KnownProject, tool: string, rev: string): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    const step = await this.prepare(tool, rev);
    return await this.deps.change(project.id, async tx => await tx.update(step));
  }

  /** The slow half of an update, done BEFORE the project's lock: fetches the revision and reads the version there. */
  async prepare(tool: string, rev: string): Promise<PreparedUpdate> {
    const installed = await this.#installed(tool);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(tool));
    const target = await this.#target(installed.attribute, rev);
    if ('refused' in target) throw new ToolsRefused(503, target.refused);
    return { tool, pin: { rev, lock: target.lock, version: target.version } };
  }

  /** The write half of an update; only `ToolsService.change` calls it, inside the project's lock. */
  async apply(project: KnownProject, { tool, pin }: PreparedUpdate): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    const installed = await this.#installed(tool);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(tool));
    const { rev } = pin;
    const { file, entry, etag } = await this.#read(project, tool);
    const current = pinnedFlake(installed.pkg, entry.pin);
    const version = await this.#version(installed.pkg, entry);
    if (entry.pin?.rev === rev && entry.pin.lock === pin.lock) {
      this.deps.programs.prepare(current);
      return this.#moved(project, tool, pin.version, entry.previous?.pin?.version ?? entry.previous?.version);
    }
    if (version === pin.version) throw new ToolsRefused(409, `${tool} is already at ${version}`);
    // An update on top of one that never built keeps the last version that did run as the one to fall back to.
    const before: ToolPrevious =
      entry.previous !== undefined && this.deps.programs.state(current).state !== 'ready'
        ? entry.previous
        : {
            ...(entry.pin === undefined ? {} : { pin: entry.pin }),
            ...(version === undefined ? {} : { version }),
          };
    const written = await this.#write(project, file, tool, { ...entry, pin, previous: before }, etag);
    if (written !== undefined) return written;
    this.deps.programs.prepare(pinnedFlake(installed.pkg, pin));
    this.deps.programs.prepare(pinnedFlake(installed.pkg, before.pin));
    return this.#moved(project, tool, pin.version, before.pin?.version ?? before.version);
  }

  /** Back to exactly what the project ran before its last update, whether or not that update ever built. */
  async undo(request: ToolUndoRequest): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    const project = await this.#holder(request.tool, request.project);
    return await this.deps.change(project.id, async tx => await tx.undo(request.tool));
  }

  /** The write half of an undo; only `ToolsService.change` calls it, inside the project's lock. */
  async back(project: KnownProject, tool: string): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    const { file, entry, etag } = await this.#read(project, tool);
    const before = entry.previous;
    if (before === undefined) throw new ToolsRefused(409, `${tool} has no update to undo in ${project.name}`);
    const { pin, previous: _previous, ...rest } = entry;
    const next = before.pin === undefined ? rest : { ...rest, pin: before.pin };
    const written = await this.#write(project, file, tool, next, etag);
    if (written !== undefined) return written;
    const installed = await this.#installed(tool);
    if (installed !== undefined) this.deps.programs.prepare(pinnedFlake(installed.pkg, before.pin));
    return this.#moved(project, tool, before.pin?.version ?? before.version, pin?.version);
  }

  // ─── private ───────────────────────────────────────────────────────────────────────────────────────────────────────

  #moved(project: KnownProject, tool: string, version?: string, from?: string): ToolMovedAnswer {
    return {
      project: named(project),
      tool,
      ...(version === undefined ? {} : { version }),
      ...(from === undefined ? {} : { from }),
    };
  }

  #notUpdatable(tool: string): string {
    return `${tool} cannot be updated here: update is only for a tool built from one package of nixpkgs`;
  }

  async #installed(tool: string): Promise<Installed | undefined> {
    const pkg = (await this.deps.packages.read(tool))?.package;
    const attribute = pkg === undefined ? undefined : nixpkgsAttribute(pkg.flake.ref);
    return pkg === undefined || attribute === undefined ? undefined : { pkg, attribute };
  }

  async #version(pkg: ToolPackage, entry: ToolInstalls): Promise<string | undefined> {
    return entry.pin?.version ?? (await this.deps.facts.version(pkg.flake));
  }

  /** The lock and version of one attribute at a revision. */
  async #target(
    attribute: string,
    rev: string,
  ): Promise<{ readonly lock: string; readonly version: string } | { readonly refused: string }> {
    const locked = await this.deps.facts.lock(nixpkgsRef(rev));
    if ('refused' in locked) return locked;
    const version = await this.deps.facts.version({ ref: nixpkgsRef(rev, attribute), lock: locked.lock });
    return version === undefined
      ? { refused: `Nix found no version of ${attribute} at that revision of nixpkgs, so nothing changes` }
      : { lock: locked.lock, version };
  }

  /** Where the build of the project's pin stands, when it has one that is not ready; asks for it if nothing has. */
  #build(pkg: ToolPackage, entry: ToolInstalls): ToolUpdateRow['build'] {
    if (entry.pin === undefined) return undefined;
    const { current } = projectFlakes(pkg, entry);
    const found = this.deps.programs.state(current);
    if (found.state === 'ready') return undefined;
    if (found.state === 'failed') return { state: 'failed', sentence: found.sentence };
    if (found.state === 'unknown') this.deps.programs.prepare(current);
    return { state: 'building' };
  }

  async #read(project: KnownProject, tool: string) {
    // The etag is read BEFORE the file, with nothing awaited between, so a write that lands meanwhile refuses this one.
    const etag = await this.deps.installs.etag(project.id);
    if (this.deps.installs.held(project.id))
      throw new ToolsRefused(
        409,
        `an earlier change to the tools of ${project.name} waits for the owner; confirm or discard it first`,
      );
    const file = this.deps.installs.all().get(project.id);
    const entry = file?.tools[tool];
    if (file === undefined || entry === undefined)
      throw new ToolsRefused(404, `${tool} is not installed in ${project.name}`);
    return { file, entry, etag };
  }

  /** Writes one tool's entry; answers only when the writer held it for the owner. */
  async #write(
    project: KnownProject,
    file: ProjectToolsFile,
    tool: string,
    entry: ToolInstalls,
    etag: string,
  ): Promise<ToolHeldAnswer | undefined> {
    const written = await this.deps.installs.write(project.id, { tools: { ...file.tools, [tool]: entry } }, etag);
    return written.kind === 'held' ? { held: true, sentence: written.sentence } : undefined;
  }

  /** The one project that has the tool: the named one, or the only one. */
  async #holder(tool: string, projectRef: string | undefined): Promise<KnownProject> {
    const has = (id: string): boolean => this.deps.installs.all().get(id)?.tools[tool] !== undefined;
    if (projectRef !== undefined) {
      const project = await resolveProject(this.deps.projects, projectRef);
      if (!has(project.id)) throw new ToolsRefused(404, `${tool} is not installed in ${project.name}`);
      return project;
    }
    const holders = (await knownProjects(this.deps.projects)).filter(project => has(project.id));
    if (holders.length === 1) return holders[0] as KnownProject;
    if (holders.length === 0) throw new ToolsRefused(404, `${tool} is not installed in any project`);
    throw new ToolsRefused(
      409,
      `${tool} is in ${holders.map(project => project.name).join(', ')}; name one with --project`,
    );
  }
}

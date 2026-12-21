import {
  binOf,
  CHANGED_SINCE,
  nixpkgsAttribute,
  nixpkgsRef,
  type PackageEntry,
  revisionOf,
  sameBuild,
  type ToolApproval,
  type ToolBuild,
  pinnedFlake,
  projectFlakes,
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
import type { ChangeProject, Moved, PreparedUpdate } from '../project-change.ts';
import {
  type FlakeFacts,
  type InstallFiles,
  type KnownProject,
  type PackageFiles,
  type ProjectDirectory,
  type ToolFlake,
  type ToolPrograms,
  ToolsRefused,
} from '../ports.ts';
import { knownProjects, resolveProject } from '../projects.ts';

export type ListedEntry = { readonly pin: string; readonly entry?: PackageEntry } | { readonly unavailable: string };

export interface ToolUpdatesDeps {
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly projects: ProjectDirectory;
  /** The pinned Nix list's entry for one attribute. */
  readonly list: (attribute: string) => Promise<ListedEntry>;
  readonly facts: FlakeFacts;
  readonly programs: Pick<ToolPrograms, 'prepare' | 'state'>;
  /** The kept programs, read back before anything here answers. */
  readonly kept: { readonly ready: Promise<unknown>; version(flake: ToolFlake): string | undefined };
  /** The one way a project's tools are written (`ToolsService.change`). */
  readonly change: ChangeProject;
}

/** An install of a tool is told apart by when it was added: removed and added again, it is another. */
const installId = (project: string, tool: string, entry: ToolInstalls): string =>
  `${project}/${tool}/${
    Object.values(entry.installs)
      .map(install => install.addedAt)
      .toSorted()[0] ?? ''
  }${entry.packageRevision === undefined ? '' : `/${entry.packageRevision}`}`;

const build = (flake: ToolFlake, version: string | undefined): ToolBuild => ({
  ref: flake.ref,
  lock: flake.lock,
  ...(version === undefined ? {} : { version }),
});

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
    await this.deps.kept.ready;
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
        const installed = await this.#installed(tool, entry.packageRevision);
        if (installed === undefined) return undefined;
        const version = await this.#version(installed.pkg, entry);
        const listed = await this.deps.list(installed.attribute);
        if ('unavailable' in listed) unavailable = listed.unavailable;
        const newer = 'unavailable' in listed ? undefined : listed.entry?.version;
        const pending = this.#build(installed.pkg, entry);
        const before = entry.previous;
        const beforeVersion = before?.pin?.version ?? before?.version;
        const fallback = projectFlakes(installed.pkg, entry).before;
        const runs =
          pending !== undefined && fallback !== undefined && this.deps.programs.state(fallback).state === 'ready'
            ? { ...(beforeVersion === undefined ? {} : { version: beforeVersion }) }
            : undefined;
        return {
          project: named(project),
          tool,
          install: installId(project.id, tool, entry),
          current: build(pinnedFlake(installed.pkg, entry.pin), version),
          ...(version === undefined ? {} : { version }),
          ...('unavailable' in listed || newer === undefined || newer === version || listed.pin === entry.pin?.rev
            ? {}
            : { next: { version: newer, rev: listed.pin } }),
          ...(before === undefined ? {} : { undo: beforeVersion === undefined ? {} : { version: beforeVersion } }),
          ...(pending === undefined ? {} : { build: pending }),
          ...(runs === undefined ? {} : { runs }),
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

  /**
   * What an update of this project's tool would be now, resolved to the exact program BEFORE anyone is asked, or why there is
   * none. Fetches the revision, so applying it is quick.
   */
  async offer(projectId: string, tool: string): Promise<ToolApproval | { readonly refused: string }> {
    await this.deps.kept.ready;
    const entry = this.deps.installs.all().get(projectId)?.tools[tool];
    const installed = await this.#installed(tool, entry?.packageRevision);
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
    return {
      install: installId(projectId, tool, entry),
      from: build(pinnedFlake(installed.pkg, entry.pin), from),
      to: build({ ref: nixpkgsRef(listed.pin, installed.attribute), lock: target.lock }, target.version),
    };
  }

  /** The same offer for a person, who names the project or has the tool in one. */
  async offered(tool: string, projectRef?: string): Promise<ToolApproval> {
    const project = await this.#holder(tool, projectRef);
    const offer = await this.offer(project.id, tool);
    if ('refused' in offer) throw new ToolsRefused(409, offer.refused);
    return offer;
  }

  /** A person's update: exactly what they were shown, whose revision must still be the list's. */
  async update(request: ToolUpdateRequest): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    await this.deps.kept.ready;
    const project = await this.#holder(request.tool, request.project);
    const entry = this.deps.installs.all().get(project.id)?.tools[request.tool];
    const installed = await this.#installed(request.tool, entry?.packageRevision);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(request.tool));
    const { from, to } = request.approve;
    // "Try again": what is asked for is what the project already asks for, so only its build starts again.
    if (entry !== undefined && sameBuild(from, to) && sameBuild(to, pinnedFlake(installed.pkg, entry.pin))) {
      this.deps.programs.prepare(pinnedFlake(installed.pkg, entry.pin), binOf(installed.pkg));
      return this.#moved(project, request.tool, await this.#version(installed.pkg, entry));
    }
    const rev = revisionOf(to.ref);
    // A repeat of an update already made goes on even once the list has moved.
    if (rev !== undefined && entry?.pin?.rev !== rev) {
      const listed = await this.deps.list(installed.attribute);
      if ('unavailable' in listed) throw new ToolsRefused(503, listed.unavailable);
      if (listed.pin !== rev) throw new ToolsRefused(409, `${CHANGED_SINCE}: the Nix list has moved`);
    }
    return await this.move(project, request.tool, request.approve);
  }

  /** Applies an approval to the project's tool. The caller has decided that it was approved; this checks it still holds. */
  async move(project: KnownProject, tool: string, approval: ToolApproval): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    await this.deps.kept.ready;
    const revision = this.deps.installs.all().get(project.id)?.tools[tool]?.packageRevision;
    const installed = await this.#installed(tool, revision);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(tool));
    const rev = revisionOf(approval.to.ref);
    if (rev === undefined || nixpkgsRef(rev, installed.attribute) !== approval.to.ref)
      throw new ToolsRefused(409, `${CHANGED_SINCE}: that is not a newer version of this tool`);
    const step = await this.prepare(tool, rev, revision);
    if (step.pin.lock !== approval.to.lock) throw new ToolsRefused(409, `${CHANGED_SINCE}: the new program is another`);
    return await this.deps.change(project.id, async tx => await tx.update({ ...step, approval }));
  }

  /** The slow half of an update, done BEFORE the project's lock: fetches the revision and reads the version there. */
  async prepare(tool: string, rev: string, revision?: string): Promise<PreparedUpdate> {
    const installed = await this.#installed(tool, revision);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(tool));
    const target = await this.#target(installed.attribute, rev);
    if ('refused' in target) throw new ToolsRefused(503, target.refused);
    // Read now, so nothing inside the change waits on Nix for it.
    await this.deps.facts.version(installed.pkg.flake);
    return { tool, pin: { rev, lock: target.lock, version: target.version } };
  }

  /** An update's move of a tool's entry, inside a change (`ToolsService.change`). Writes nothing. */
  async apply(project: KnownProject, entry: ToolInstalls, { tool, pin, approval }: PreparedUpdate): Promise<Moved> {
    const installed = await this.#installed(tool, entry.packageRevision);
    if (installed === undefined) throw new ToolsRefused(409, this.#notUpdatable(tool));
    const current = pinnedFlake(installed.pkg, entry.pin);
    const version = await this.#version(installed.pkg, entry);
    if (entry.pin?.rev === pin.rev && entry.pin.lock === pin.lock)
      return {
        entry,
        answer: this.#moved(project, tool, pin.version, entry.previous?.pin?.version ?? entry.previous?.version),
        written: () => this.deps.programs.prepare(current, binOf(installed.pkg)),
      };
    // Compared here, inside the change and right before its write: what was approved is what is being changed.
    if (
      approval !== undefined &&
      (approval.install !== installId(project.id, tool, entry) || !sameBuild(approval.from, current))
    )
      throw new ToolsRefused(409, CHANGED_SINCE);
    if (version === pin.version) throw new ToolsRefused(409, `${tool} is already at ${version}`);
    // An update on top of one that never built keeps the last version that did run as the one to fall back to.
    const before: ToolPrevious =
      entry.previous !== undefined && this.deps.programs.state(current).state !== 'ready'
        ? entry.previous
        : {
            ...(entry.pin === undefined ? {} : { pin: entry.pin }),
            ...(version === undefined ? {} : { version }),
          };
    return {
      entry: { ...entry, pin, previous: before },
      answer: this.#moved(project, tool, pin.version, before.pin?.version ?? before.version),
      written: () => {
        this.deps.programs.prepare(pinnedFlake(installed.pkg, pin), binOf(installed.pkg));
        this.deps.programs.prepare(pinnedFlake(installed.pkg, before.pin), binOf(installed.pkg));
      },
    };
  }

  /** Back to exactly what the project ran before its last update, whether or not that update ever built. */
  async undo(request: ToolUndoRequest): Promise<ToolMovedAnswer | ToolHeldAnswer> {
    const project = await this.#holder(request.tool, request.project);
    return await this.deps.change(project.id, async tx => await tx.undo(request.tool));
  }

  /** An undo's move of a tool's entry, inside a change. Writes nothing. */
  async back(project: KnownProject, tool: string, entry: ToolInstalls): Promise<Moved> {
    const before = entry.previous;
    if (before === undefined) throw new ToolsRefused(409, `${tool} has no update to undo in ${project.name}`);
    const { pin, previous: _previous, ...rest } = entry;
    const installed = await this.#installed(tool, entry.packageRevision);
    return {
      entry: before.pin === undefined ? rest : { ...rest, pin: before.pin },
      answer: this.#moved(project, tool, before.pin?.version ?? before.version, pin?.version),
      written: () => {
        if (installed !== undefined)
          this.deps.programs.prepare(pinnedFlake(installed.pkg, before.pin), binOf(installed.pkg));
      },
    };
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

  async #installed(tool: string, revision?: string): Promise<Installed | undefined> {
    const pkg = (await this.deps.packages.read(tool, revision))?.package;
    const attribute = pkg === undefined ? undefined : nixpkgsAttribute(pkg.flake.ref);
    return pkg === undefined || attribute === undefined ? undefined : { pkg, attribute };
  }

  async #version(pkg: ToolPackage, entry: ToolInstalls): Promise<string | undefined> {
    return entry.pin?.version ?? this.deps.kept.version(pkg.flake) ?? (await this.deps.facts.version(pkg.flake));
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
    if (found.state === 'unknown') this.deps.programs.prepare(current, binOf(pkg));
    return { state: 'building' };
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

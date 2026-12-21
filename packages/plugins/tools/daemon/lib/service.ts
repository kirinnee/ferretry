import { isDeepStrictEqual } from 'node:util';
import type { Instant } from '@ferretry/std';
import {
  CHANGED_SINCE,
  defaultSecretName,
  pinnedFlake,
  installLabel,
  type ProjectToolsFile,
  secretReferenceTo,
  type SkillFile,
  skillRefusal,
  type ToolAddAnswer,
  type ToolAddRequest,
  type ToolHeldAnswer,
  type ToolInstall,
  type ToolInstallRow,
  type ToolListAnswer,
  type ToolMovedAnswer,
  type ToolPackage,
  type ToolPackageSummary,
  type ToolRemoveAnswer,
  type ToolShowAnswer,
  type ToolSignInRow,
  type ToolUseAnswer,
  type ToolUseRequest,
} from '../../contract/index.ts';
import {
  type InstallFiles,
  type KnownProject,
  type PackageFiles,
  type ProjectDirectory,
  ToolsRefused,
} from './ports.ts';
import { installApproval } from './need-install.ts';
import { KeyedLock } from './keyed-lock.ts';
import type { AddOptions, Moved, ToolMoves, ToolsChange } from './project-change.ts';
import { knownProjects, projectOfFolder, resolveProject } from './projects.ts';
import { type ToolWrapper, wrappersFor } from './shims.ts';
import type { TimeLeftWatch } from './time-left.ts';

const held = (sentence: string): ToolHeldAnswer => ({ held: true, sentence });

export interface ToolsServiceDeps {
  readonly packages: PackageFiles;
  readonly installs: InstallFiles;
  readonly projects: ProjectDirectory;
  readonly now: () => Instant;
  /** Update and undo inside a {@link ToolsService.change}. */
  readonly moves?: ToolMoves;
  /** The time-left runner's readings, late-bound: it runs tools, and so is built after this service. */
  readonly watch: () => Pick<TimeLeftWatch, 'installs' | 'timeLeft'>;
  /** Protect kept programs throughout a pending project transaction. */
  readonly lease?: () => Promise<() => void>;
}

/** The one copy of a project's tools that a change works on, and what it must do once it is written, or is not. */
interface Draft {
  readonly project: KnownProject;
  readonly before: ProjectToolsFile | undefined;
  readonly replacements: Map<string, { package: ToolPackage; skill: readonly SkillFile[]; revision?: string }>;
  readonly tools: Record<string, ProjectToolsFile['tools'][string]>;
  /** The packages this change names and has not written yet: held against sweeping and replacing. */
  readonly staged: string[];
  /** The packages this change stored that were not stored before. */
  readonly brought: Set<string>;
  readonly written: (() => void)[];
}

/**
 * Tools as a store (REG-W4a): packages once, installs per project. Nothing here runs a tool or reads a secret: an install
 * holds pointers into the secret store; running one is `run-command.ts` (4b) and watching expiry is `time-left.ts` (4c).
 */
export class ToolsService {
  /** One act at a time per tool: an add or a removal checks, awaits and then writes, and two on one tool would both pass the check. */
  readonly #locks = new KeyedLock();
  /** One change at a time per project. Taken BEFORE a tool's lock, never while one is held. */
  readonly #projects = new KeyedLock();
  /** How many changes under way name each package without having written it. */
  readonly #staged = new Map<string, number>();
  readonly #replacing = new Map<string, string>();
  readonly #stagedProjects = new Map<string, Map<string, number>>();

  constructor(private readonly deps: ToolsServiceDeps) {}

  // ─── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  async list(projectRef?: string): Promise<ToolListAnswer> {
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    await this.#sweep();
    const packages = await this.#packages(project?.id);
    const rows = await this.#rows(packages, project?.id);
    const waiting = await this.#anyHeld();
    const counts = new Map<string, number>();
    for (const file of this.deps.installs.all().values())
      for (const [tool, entry] of Object.entries(file.tools))
        counts.set(tool, (counts.get(tool) ?? 0) + Object.keys(entry.installs).length);
    return {
      packages: [...packages.values()].map(found =>
        summary(
          found.package,
          found.skillFiles,
          counts.get(found.package.name) ?? 0,
          this.#unconfirmed(found.package.name, waiting),
        ),
      ),
      installs: rows,
    };
  }

  async show(tool: string, projectRef?: string): Promise<ToolShowAnswer> {
    await this.#sweep();
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    const found = await this.deps.packages.read(
      tool,
      project === undefined ? undefined : this.deps.installs.all().get(project.id)?.tools[tool]?.packageRevision,
    );
    if (found === undefined) throw new ToolsRefused(404, `no tool ${tool}; \`fy tool ls\` lists the tools added`);
    const rows = (await this.#rows(new Map([[tool, found]]), project?.id)).filter(row => row.tool === tool);
    let installs = 0;
    for (const file of this.deps.installs.all().values())
      installs += Object.keys(file.tools[tool]?.installs ?? {}).length;
    const unconfirmed = this.#unconfirmed(tool, await this.#anyHeld());
    return { package: summary(found.package, found.skillFiles, installs, unconfirmed), installs: rows };
  }

  /** One row per install for the sign-in list, with what is left of each (the time-left runner's readings, REG-W4c). */
  async signInRows(): Promise<readonly ToolSignInRow[]> {
    const watch = this.deps.watch();
    const projects = new Map((await knownProjects(this.deps.projects)).map(project => [project.id, project]));
    return (await watch.installs()).map(entry => {
      const project = projects.get(entry.project) ?? { id: entry.project, name: entry.project };
      return {
        kind: 'tool' as const,
        id: entry.id,
        name: entry.label,
        project: { id: project.id, name: project.name },
        state: entry.record.signIn,
        expiry: entry.pkg.expiry,
        renewable: entry.pkg.selfMaintaining,
        timeLeft: watch.timeLeft(entry),
      };
    });
  }

  /** The tools a ferret working in `folder` starts with: those its project has at least one install of. */
  async toolsForFolder(folder: string): Promise<readonly string[]> {
    const project = await projectOfFolder(this.deps.projects, folder);
    if (project === undefined) return [];
    const file = this.deps.installs.all().get(project.id);
    return file === undefined
      ? []
      : Object.entries(file.tools)
          .filter(([, entry]) => Object.keys(entry.installs).length > 0)
          .map(([tool]) => tool)
          .toSorted();
  }

  /** The wrappers a ferret working in `folder` gets on its path: its project, and one per tool that project has installed. */
  async wrappersForFolder(
    folder: string,
  ): Promise<{ readonly project: string; readonly wrappers: readonly ToolWrapper[] } | undefined> {
    const project = await projectOfFolder(this.deps.projects, folder);
    if (project === undefined) return undefined;
    const found: ToolPackage[] = [];
    for (const tool of await this.toolsForFolder(folder)) {
      const read = await this.deps.packages.read(
        tool,
        this.deps.installs.all().get(project.id)?.tools[tool]?.packageRevision,
      );
      if (read !== undefined) found.push(read.package);
    }
    return { project: project.id, wrappers: wrappersFor(found) };
  }

  async skillTree(tool: string, folder: string) {
    const project = await projectOfFolder(this.deps.projects, folder);
    if (project === undefined) return undefined;
    const entry = this.deps.installs.all().get(project.id)?.tools[tool];
    return entry === undefined ? undefined : await this.deps.packages.tree(tool, entry.packageRevision);
  }

  /** Portable source bytes only: no project installs, secret references or machine storage paths. */
  async packageFiles(tool: string, projectRef?: string) {
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    const entry = project === undefined ? undefined : this.deps.installs.all().get(project.id)?.tools[tool];
    if (project !== undefined && entry === undefined)
      throw new ToolsRefused(404, `${tool} is not installed in ${project.name}`);
    const found = await this.deps.packages.read(tool, entry?.packageRevision);
    if (found === undefined) throw new ToolsRefused(404, `no tool ${tool}; \`fy tool ls\` lists the tools added`);
    const skill = await this.deps.packages.skill(tool, entry?.packageRevision);
    const unchanged =
      project === undefined
        ? isDeepStrictEqual(found.package, (await this.deps.packages.read(tool))?.package)
        : isDeepStrictEqual(entry, this.deps.installs.all().get(project.id)?.tools[tool]);
    if (!unchanged) throw new ToolsRefused(409, CHANGED_SINCE);
    return {
      manifest: { ...found.package, flake: pinnedFlake(found.package, entry?.pin) },
      skill: [...skill],
    };
  }

  // ─── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * THE way a project's tools are changed, all or nothing: `work` runs holding that project's lock, each call of `tx`
   * working on one copy of the project's tools file (and seeing the calls before it). When `work` returns, the file is
   * written ONCE, with the caller's authority. A throw writes nothing. A write HELD for the owner holds the whole change,
   * and the answer is that instead of `work`'s. Never call the single-tool acts below from inside `work`: they take the
   * same lock.
   */
  async change<T>(projectRef: string, work: (tx: ToolsChange) => Promise<T>): Promise<T | ToolHeldAnswer> {
    const project = await resolveProject(this.deps.projects, projectRef);
    return await this.#draft(project, async draft => {
      let open = true;
      const within = async <A>(act: () => Promise<A>): Promise<A> => {
        if (!open) throw new Error('this change to the project’s tools has ended');
        return await act();
      };
      try {
        return await work({
          add: async (request, options) =>
            await within(async () => await this.#add(project, draft, { ...request, project: project.id }, options)),
          update: async step =>
            await within(
              async () =>
                await this.#move(project, draft, step.tool, (moves, entry) => moves.apply(project, entry, step)),
            ),
          undo: async tool =>
            await within(
              async () => await this.#move(project, draft, tool, (moves, entry) => moves.back(project, tool, entry)),
            ),
          use: async (tool, install) => await within(async () => this.#use(project, draft, tool, install)),
          remove: async (tool, install) => await within(async () => await this.#remove(project, draft, tool, install)),
        });
      } finally {
        open = false;
      }
    });
  }

  async #draft<T>(project: KnownProject, work: (draft: Draft) => Promise<T>): Promise<T | ToolHeldAnswer> {
    const release = await this.deps.lease?.();
    try {
      return await this.#projects.run(project.id, async () => {
        // The etag is read BEFORE the file, with nothing awaited between, so a write that lands meanwhile refuses this one.
        const etag = await this.deps.installs.etag(project.id);
        this.#refuseIfHeld(project);
        const before = this.deps.installs.all().get(project.id);
        for (const name of Object.keys(before?.tools ?? {})) await this.deps.packages.settleReplacement?.(name);
        const draft: Draft = {
          project,
          before,
          tools: { ...before?.tools },
          staged: [],
          brought: new Set(),
          written: [],
          replacements: new Map(),
        };
        let outcome: 'written' | 'held' | 'nothing' = 'nothing';
        try {
          const result = await work(draft);
          const after = Object.keys(draft.tools).length === 0 ? undefined : { tools: draft.tools };
          if (!isDeepStrictEqual(before, after)) {
            this.#refuseIfHeld(project);
            const write = await this.deps.installs.write(project.id, after, etag);
            if (write.kind === 'held') {
              outcome = 'held';
              return held(write.sentence);
            }
          }
          outcome = 'written';
          for (const then of draft.written) then();
          return result;
        } finally {
          for (const name of draft.replacements.keys()) {
            if (outcome !== 'held') await this.deps.packages.settleReplacement?.(name).catch(() => undefined);
            this.#replacing.delete(name);
          }
          for (const name of draft.staged) this.#release(name, project.id);
          // A held write keeps its packages: once the owner confirms it, its installs must find their tools. Otherwise only
          // what the file no longer names, or never came to name, goes.
          const gone =
            outcome === 'held'
              ? []
              : outcome === 'nothing'
                ? [...draft.brought]
                : [...Object.keys(before?.tools ?? {}), ...draft.brought].filter(
                    name => draft.tools[name] === undefined,
                  );
          for (const name of new Set(gone)) await this.#drop(name).catch(() => undefined);
        }
      });
    } finally {
      release?.();
    }
  }

  async add(request: ToolAddRequest, options: AddOptions = {}): Promise<ToolAddAnswer | ToolHeldAnswer> {
    await this.#sweep();
    return await this.change(request.project, async tx => await tx.add(request, options));
  }

  async #add(
    project: KnownProject,
    draft: Draft,
    request: ToolAddRequest,
    options: AddOptions = {},
  ): Promise<ToolAddAnswer> {
    const name = request.package?.manifest.name ?? (request.tool as string);
    return await this.#locks.run(name, async () => {
      const replacing = this.#replacing.get(name);
      if (replacing !== undefined && replacing !== project.id) {
        const other = (await knownProjects(this.deps.projects)).find(item => item.id === replacing);
        throw new ToolsRefused(
          409,
          `${name} waits for project ${other?.name ?? replacing}'s package change; try again when it ends`,
        );
      }
      if (!draft.replacements.has(name)) await this.deps.packages.settleReplacement?.(name);
      const pendingProject = await this.deps.packages.replacementProject?.(name);
      if (pendingProject !== undefined && !draft.replacements.has(name)) {
        const pending = (await knownProjects(this.deps.projects)).find(item => item.id === pendingProject);
        throw new ToolsRefused(
          409,
          `${name} waits for the owner to confirm its package change in project ${pending?.name ?? pendingProject}`,
        );
      }
      const given = request.package;
      const staged = draft.replacements.get(name);
      const originalRevision = draft.tools[name]?.packageRevision ?? draft.before?.tools[name]?.packageRevision;
      const existing = staged ?? (await this.deps.packages.read(name, originalRevision));
      if (given === undefined && existing === undefined)
        throw new ToolsRefused(
          404,
          `no tool ${name} has been added yet; give its package folder (\`fy tool add <folder> --as …\`)`,
        );
      // A package only a held edit names is stored for that edit's sake alone: nothing is added from it by name until the
      // owner has confirmed the edit, or the edit is discarded and the package goes.
      if (given === undefined && (await this.#pending(name)))
        throw new ToolsRefused(
          409,
          `tool ${name} waits for the owner to confirm its first add; add it again by name once that is confirmed, or give its package folder`,
        );
      if (
        options.approve !== undefined &&
        (existing === undefined ||
          given !== undefined ||
          draft.tools[name]?.pin !== undefined ||
          draft.tools[name]?.previous !== undefined ||
          options.approve.packageHash !==
            installApproval(existing.package, staged?.skill ?? (await this.deps.packages.skill(name, originalRevision)))
              .packageHash)
      )
        throw new ToolsRefused(409, CHANGED_SINCE);
      const pkg = given?.manifest ?? (existing as { package: ToolPackage }).package;
      if (given !== undefined) {
        const refusal = skillRefusal(given.skill);
        if (refusal !== undefined) throw new ToolsRefused(400, refusal);
      }
      // The package is shared by every project's installs, so an add never swaps one that is in use: a package folder for a
      // tool already added must be the package stored (changing it is a later, owner-only act), and only a tool nothing
      // installs and no held edit or change under way waits on may be given a different one.
      const differs =
        given !== undefined &&
        existing !== undefined &&
        !(await this.#samePackage(existing.package, given, staged?.skill, originalRevision));
      let revision = staged?.revision ?? originalRevision;
      if (differs && ((await this.#anyHeld()) || this.#inUse(pkg.name))) {
        if (
          options.replace === undefined ||
          draft.tools[name] !== undefined ||
          this.deps.installs.all().get(project.id)?.tools[name] === undefined
        )
          throw new ToolsRefused(
            409,
            `tool ${pkg.name} is already added with a different package; remove its installs first`,
          );
        const others = [...this.deps.installs.all()].find(
          ([id, file]) => id !== project.id && Object.keys(file.tools[name]?.installs ?? {}).length > 0,
        );
        if (others !== undefined) {
          const other = (await knownProjects(this.deps.projects)).find(item => item.id === others[0]);
          throw new ToolsRefused(
            409,
            `${options.replace} wants a newer ${name}, but project ${other?.name ?? others[0]} uses ${name} too. Remove it there first, or keep this version.`,
          );
        }
        if (await this.#anyHeld()) {
          const known = await knownProjects(this.deps.projects);
          const held = [...new Set([...known.map(item => item.id), ...this.deps.installs.all().keys()])].find(id =>
            this.deps.installs.held(id),
          );
          const holder = known.find(item => item.id === held)?.name ?? held ?? 'unknown';
          throw new ToolsRefused(
            409,
            `${options.replace} wants a newer ${name}, but project ${holder} has a held edit. Confirm or discard it first, or keep this version.`,
          );
        }
        const waiting = [...(this.#stagedProjects.get(name)?.keys() ?? [])].find(id => id !== project.id);
        if (waiting !== undefined) {
          const other = (await knownProjects(this.deps.projects)).find(item => item.id === waiting);
          throw new ToolsRefused(
            409,
            `${options.replace} wants a newer ${name}, but project ${other?.name ?? waiting} has a change waiting on ${name}. Try again when it ends, or keep this version.`,
          );
        }
        if (this.deps.packages.stageReplacement === undefined)
          throw new ToolsRefused(409, 'This package store cannot replace a bundle atomically');
        const replacement = { package: pkg, skill: given!.skill, revision: undefined as string | undefined };
        draft.replacements.set(name, replacement);
        this.#replacing.set(name, project.id);
        revision = replacement.revision = await this.deps.packages.stageReplacement(project.id, pkg, given!.skill);
      }
      const install = this.#install(pkg, request, options);
      const entry: NonNullable<ProjectToolsFile['tools'][string]> = draft.tools[pkg.name] ?? { installs: {} };
      if (entry.installs[request.as] !== undefined)
        throw new ToolsRefused(
          409,
          `${installLabel(pkg.name, request.as)} is already installed in ${project.name}; remove it first or choose another name`,
        );
      // The package lands first (its manifest last); the file that names it is written when the change ends.
      const store = given !== undefined && (existing === undefined || differs);
      if (store && revision === undefined) await this.deps.packages.put(pkg, given.skill);
      if (store && existing === undefined) draft.brought.add(pkg.name);
      this.#hold(draft, pkg.name);
      draft.tools[pkg.name] = {
        ...entry,
        ...(revision === undefined ? {} : { packageRevision: revision }),
        default: entry.default ?? request.as,
        installs: { ...entry.installs, [request.as]: install },
      };
      const row = this.#row(project, pkg, request.as, install, (entry.default ?? request.as) === request.as);
      return { install: row, packageStored: store };
    });
  }

  async remove(tool: string, install: string, projectRef?: string): Promise<ToolRemoveAnswer | ToolHeldAnswer> {
    const project = await this.#holder(tool, install, projectRef);
    return await this.change(project.id, async tx => await tx.remove(tool, install));
  }

  async #remove(project: KnownProject, draft: Draft, tool: string, install: string): Promise<ToolRemoveAnswer> {
    const entry = draft.tools[tool];
    // Read again inside the lock: an earlier change may have taken it.
    if (entry?.installs[install] === undefined)
      throw new ToolsRefused(404, `${installLabel(tool, install)} is not installed in ${project.name}`);
    const { [install]: _gone, ...left } = entry.installs;
    const remaining = Object.keys(left);
    const defaultNow = entry.default === install ? (remaining.length === 1 ? remaining[0] : undefined) : entry.default;
    const { default: _default, ...kept } = entry;
    if (remaining.length === 0) delete draft.tools[tool];
    else draft.tools[tool] = { ...kept, ...(defaultNow === undefined ? {} : { default: defaultNow }), installs: left };
    // Whether the package goes too, once this is written. A held edit may name it (the kernel never shows its text), so
    // while any waits it stays.
    const elsewhere = [...this.deps.installs.all()].some(
      ([id, file]) => id !== project.id && file.tools[tool] !== undefined,
    );
    return {
      project: { id: project.id, name: project.name },
      tool,
      install,
      ...(defaultNow === undefined ? {} : { defaultNow }),
      packageRemoved: draft.tools[tool] === undefined && !elsewhere && !(await this.#anyHeld()),
    };
  }

  /** Update and undo: the tool's entry, moved by the part that knows how. */
  async #move(
    project: KnownProject,
    draft: Draft,
    tool: string,
    move: (moves: ToolMoves, entry: NonNullable<ProjectToolsFile['tools'][string]>) => Promise<Moved>,
  ): Promise<ToolMovedAnswer> {
    if (this.deps.moves === undefined) throw new ToolsRefused(503, 'tools cannot be updated here');
    const entry = draft.tools[tool];
    if (entry === undefined) throw new ToolsRefused(404, `${tool} is not installed in ${project.name}`);
    const moved = await move(this.deps.moves, entry);
    draft.tools[tool] = moved.entry;
    if (moved.written !== undefined) draft.written.push(moved.written);
    return moved.answer;
  }

  async use(request: ToolUseRequest): Promise<ToolUseAnswer | ToolHeldAnswer> {
    const project = await this.#holder(request.tool, request.install, request.project);
    return await this.change(project.id, async tx => {
      await tx.use(request.tool, request.install);
      return { project: { id: project.id, name: project.name }, tool: request.tool, install: request.install };
    });
  }

  #use(project: KnownProject, draft: Draft, tool: string, install: string | undefined): void {
    const entry = draft.tools[tool];
    if (entry === undefined || (install !== undefined && entry.installs[install] === undefined))
      throw new ToolsRefused(404, `${tool} · ${install ?? 'default'} is not installed in ${project.name}`);
    const { default: _default, ...rest } = entry;
    draft.tools[tool] = { ...rest, ...(install === undefined ? {} : { default: install }) };
  }

  // ─── private ───────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A project's tools file with an edit held is not written again until the owner has confirmed or discarded that edit. The
   * writer would make this change to BOTH versions with the whole `tools` key, and the held edit's tool would be dropped without
   * a word; a file the kernel can only patch at a top-level key cannot carry two people's changes to it at once.
   */
  #refuseIfHeld(project: KnownProject): void {
    if (this.deps.installs.held(project.id))
      throw new ToolsRefused(
        409,
        `an earlier change to the tools of ${project.name} waits for the owner; confirm or discard it first`,
      );
  }

  /** Whether `tool` is named by nothing in effect yet: a held edit, or a change under way, brought it. */
  #unconfirmed(tool: string, anyHeld: boolean): boolean {
    return !this.#installed(tool) && (anyHeld || this.#staged.has(tool));
  }

  /** Whether `tool`'s package is stored only for a held edit: nothing has it installed, and some edit waits for the owner. */
  async #pending(tool: string): Promise<boolean> {
    return (await this.#anyHeld()) && !this.#installed(tool);
  }

  /**
   * Takes out the packages nothing installs and no held edit waits on: what a held add left behind and the owner then
   * discarded. Each is re-checked under its own tool's lock, so a package an add has just stored and not yet installed is never
   * taken. With the Projects plugin off a held edit of a project with no file cannot be seen, so nothing is taken.
   */
  async #sweep(): Promise<void> {
    if ((await this.deps.projects()) === undefined || (await this.#anyHeld())) return;
    for (const name of await this.deps.packages.list()) {
      await this.#locks.run(name, async () => {
        if (!this.#staged.has(name) && !this.#replacing.has(name) && !(await this.#anyHeld()))
          await this.deps.packages.sweepRevisions?.(name);
      });
      await this.#drop(name);
    }
  }

  /** Takes the package out, unless something in effect, held or under way names it. Checked under the tool's own lock. */
  async #drop(name: string): Promise<void> {
    await this.#locks.run(name, async () => {
      if (!(await this.#anyHeld()) && !this.#inUse(name)) await this.deps.packages.remove(name);
    });
  }

  #hold(draft: Draft, name: string): void {
    draft.staged.push(name);
    this.#staged.set(name, (this.#staged.get(name) ?? 0) + 1);
    const projects = this.#stagedProjects.get(name) ?? new Map<string, number>();
    projects.set(draft.project.id, (projects.get(draft.project.id) ?? 0) + 1);
    this.#stagedProjects.set(name, projects);
  }

  #release(name: string, project: string): void {
    const projects = this.#stagedProjects.get(name)!;
    const remaining = projects.get(project)! - 1;
    if (remaining === 0) projects.delete(project);
    else projects.set(project, remaining);
    if (projects.size === 0) this.#stagedProjects.delete(name);
    const left = (this.#staged.get(name) ?? 0) - 1;
    if (left > 0) this.#staged.set(name, left);
    else this.#staged.delete(name);
  }

  #inUse(tool: string): boolean {
    return this.#installed(tool) || this.#staged.has(tool);
  }

  /** Whether any project has an install of `tool` in effect. */
  #installed(tool: string): boolean {
    return [...this.deps.installs.all().values()].some(file => file.tools[tool] !== undefined);
  }

  /** Whether any project's tools file has an edit held for the owner. */
  async #anyHeld(): Promise<boolean> {
    const ids = new Set([
      ...this.deps.installs.all().keys(),
      ...(await knownProjects(this.deps.projects)).map(project => project.id),
    ]);
    return [...ids].some(id => this.deps.installs.held(id));
  }

  /** Whether the package a caller gave is the one stored: the same manifest and the same skill files. */
  async #samePackage(
    stored: ToolPackage,
    given: { readonly manifest: ToolPackage; readonly skill: readonly SkillFile[] },
    currentSkill?: readonly SkillFile[],
    revision?: string,
  ): Promise<boolean> {
    const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
    if (!isDeepStrictEqual(plain(stored), plain(given.manifest))) return false;
    const byPath = (files: readonly SkillFile[]) =>
      files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return isDeepStrictEqual(
      byPath(currentSkill ?? (await this.deps.packages.skill(stored.name, revision))),
      byPath(given.skill),
    );
  }

  /** The one project that holds `tool`/`install`: the named one, or the only one that has it. */
  async #holder(tool: string, install: string, projectRef: string | undefined): Promise<KnownProject> {
    const projects = await knownProjects(this.deps.projects);
    if (projectRef !== undefined) {
      const project = await resolveProject(this.deps.projects, projectRef);
      if (this.deps.installs.all().get(project.id)?.tools[tool]?.installs[install] === undefined)
        throw new ToolsRefused(404, `${installLabel(tool, install)} is not installed in ${project.name}`);
      return project;
    }
    const holders = projects.filter(
      project => this.deps.installs.all().get(project.id)?.tools[tool]?.installs[install] !== undefined,
    );
    if (holders.length === 1) return holders[0] as KnownProject;
    if (holders.length === 0)
      throw new ToolsRefused(404, `${installLabel(tool, install)} is not installed in any project`);
    throw new ToolsRefused(
      409,
      `${installLabel(tool, install)} is in ${holders.map(project => project.name).join(', ')}; name one with --project`,
    );
  }

  /** The install an add makes: every slot of the package pointed at a secret name (the given one, or the install's own). */
  #install(pkg: ToolPackage, request: ToolAddRequest, options: AddOptions): ToolInstall {
    const slots = new Set(pkg.secrets.map(secret => secret.name));
    for (const slot of Object.keys(request.secrets ?? {}))
      if (!slots.has(slot)) throw new ToolsRefused(400, `${pkg.name} declares no secret ${slot}`);
    const secrets: Record<string, string> = {};
    for (const secret of pkg.secrets) {
      const given = request.secrets?.[secret.name];
      if (given === undefined && options.exactSecrets === true) {
        if (secret.required)
          throw new ToolsRefused(400, `${pkg.name} needs a secret for ${secret.name}, and none was named`);
        continue;
      }
      const name = given ?? defaultSecretName(pkg.name, request.as, secret.name);
      if (name === undefined)
        throw new ToolsRefused(
          400,
          `the secret name for ${secret.name} would be too long; name one with --secret ${secret.name}=NAME`,
        );
      secrets[secret.name] = secretReferenceTo(name);
    }
    const { keep } = options;
    if (keep !== undefined) {
      const { signIn, addedAt, signedInAt } = keep;
      return {
        secrets,
        signIn,
        addedAt,
        ...(signedInAt === undefined ? {} : { signedInAt }),
        ...((options.registry ?? keep.registry) === undefined ? {} : { registry: options.registry ?? keep.registry }),
      };
    }
    const signIn = pkg.setup.kind === 'none' ? 'ok' : request.skipSignIn === true ? 'skipped' : 'needed';
    return {
      secrets,
      signIn,
      ...(options.registry === undefined ? {} : { registry: options.registry }),
      addedAt: this.deps.now(),
      ...(signIn === 'ok' ? { signedInAt: this.deps.now() } : {}),
    };
  }

  async #packages(
    projectId?: string,
  ): Promise<ReadonlyMap<string, { readonly package: ToolPackage; readonly skillFiles: number }>> {
    const found = new Map<string, { readonly package: ToolPackage; readonly skillFiles: number }>();
    for (const name of await this.deps.packages.list()) {
      const revision =
        projectId === undefined ? undefined : this.deps.installs.all().get(projectId)?.tools[name]?.packageRevision;
      const read = await this.deps.packages.read(name, revision);
      if (read !== undefined) found.set(name, read);
    }
    return found;
  }

  async #rows(
    packages: ReadonlyMap<string, { readonly package: ToolPackage }>,
    projectId: string | undefined,
  ): Promise<ToolInstallRow[]> {
    const projects = new Map((await knownProjects(this.deps.projects)).map(project => [project.id, project]));
    const rows: ToolInstallRow[] = [];
    for (const [id, file] of [...this.deps.installs.all()].toSorted(([a], [b]) => a.localeCompare(b))) {
      if (projectId !== undefined && id !== projectId) continue;
      const project = projects.get(id) ?? { id, name: id, path: '' };
      for (const [tool, entry] of Object.entries(file.tools).toSorted(([a], [b]) => a.localeCompare(b))) {
        if (!packages.has(tool)) continue;
        const pkg =
          entry.packageRevision === undefined
            ? packages.get(tool)?.package
            : (await this.deps.packages.read(tool, entry.packageRevision))?.package;
        if (pkg === undefined) continue;
        for (const [name, install] of Object.entries(entry.installs).toSorted(([a], [b]) => a.localeCompare(b)))
          rows.push(this.#row(project, pkg, name, install, entry.default === name));
      }
    }
    return rows;
  }

  #row(
    project: KnownProject,
    pkg: ToolPackage,
    name: string,
    install: ToolInstall,
    isDefault: boolean,
  ): ToolInstallRow {
    return {
      project: { id: project.id, name: project.name },
      tool: pkg.name,
      install: name,
      label: installLabel(pkg.name, name),
      default: isDefault,
      signIn: install.signIn,
      addedAt: install.addedAt,
      ...(install.signedInAt === undefined ? {} : { signedInAt: install.signedInAt }),
      setup: pkg.setup.kind,
      expiry: pkg.expiry,
      selfMaintaining: pkg.selfMaintaining,
      secrets: Object.entries(install.secrets).map(([slot, reference]) => ({
        slot,
        reference,
        required: pkg.secrets.find(secret => secret.name === slot)?.required ?? false,
      })),
    };
  }
}

function summary(pkg: ToolPackage, skillFiles: number, installs: number, pending: boolean): ToolPackageSummary {
  return {
    name: pkg.name,
    ...(pkg.title === undefined ? {} : { title: pkg.title }),
    ...(pkg.describe === undefined ? {} : { describe: pkg.describe }),
    flake: pkg.flake,
    setup: pkg.setup,
    secrets: pkg.secrets,
    expiry: pkg.expiry,
    ...(pkg.timeLeft === undefined ? {} : { timeLeft: pkg.timeLeft }),
    selfMaintaining: pkg.selfMaintaining,
    skillFiles,
    installs,
    pending,
  };
}

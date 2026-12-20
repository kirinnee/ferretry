import { isDeepStrictEqual } from 'node:util';
import type { Instant } from '@ferretry/std';
import {
  defaultSecretName,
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
import { KeyedLock } from './keyed-lock.ts';
import type { AddOptions, ToolMoves, ToolsChange, ToolsSnapshot } from './project-change.ts';
import { knownProjects, projectOfFolder, resolveProject } from './projects.ts';
import { type ToolWrapper, wrappersFor } from './shims.ts';

const held = (sentence: string): ToolHeldAnswer => ({ held: true, sentence });

export interface ToolsServiceDeps {
  readonly packages: PackageFiles;
  readonly installs: InstallFiles;
  readonly projects: ProjectDirectory;
  readonly now: () => Instant;
  /** Update and undo inside a {@link ToolsService.change}. */
  readonly moves?: ToolMoves;
}

/**
 * Tools as a store (REG-W4a): packages once, installs per project. Nothing here runs a tool or reads a secret: an install
 * holds pointers into the secret store; running one is `run-command.ts` (4b) and watching expiry is 4c.
 */
export class ToolsService {
  /** One act at a time per tool: an add or a removal checks, awaits and then writes, and two on one tool would both pass the check. */
  readonly #locks = new KeyedLock();
  /** One change at a time per project. Taken BEFORE a tool's lock, never while one is held. */
  readonly #projects = new KeyedLock();

  constructor(private readonly deps: ToolsServiceDeps) {}

  // ─── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  async list(projectRef?: string): Promise<ToolListAnswer> {
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    await this.#sweep();
    const packages = await this.#packages();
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
          waiting && !this.#installed(found.package.name),
        ),
      ),
      installs: rows,
    };
  }

  async show(tool: string, projectRef?: string): Promise<ToolShowAnswer> {
    await this.#sweep();
    const found = await this.deps.packages.read(tool);
    if (found === undefined) throw new ToolsRefused(404, `no tool ${tool}; \`fy tool ls\` lists the tools added`);
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    const rows = (await this.#rows(new Map([[tool, found]]), project?.id)).filter(row => row.tool === tool);
    let installs = 0;
    for (const file of this.deps.installs.all().values())
      installs += Object.keys(file.tools[tool]?.installs ?? {}).length;
    return { package: summary(found.package, found.skillFiles, installs, await this.#pending(tool)), installs: rows };
  }

  async signInRows(): Promise<readonly ToolSignInRow[]> {
    const rows = await this.#rows(await this.#packages(), undefined);
    return rows.map(row => ({
      kind: 'tool' as const,
      id: `${row.project.id}/${row.tool}/${row.install}`,
      name: row.label,
      project: row.project,
      state: row.signIn,
      expiry: row.expiry,
      renewable: row.selfMaintaining,
    }));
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
      const read = await this.deps.packages.read(tool);
      if (read !== undefined) found.push(read.package);
    }
    return { project: project.id, wrappers: wrappersFor(found) };
  }

  // ─── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * THE way a project's tools are changed: `work` runs holding that project's lock. Every single-tool act below is one step
   * of it. Never call those from inside `work`: they take the same lock. Use `tx`.
   */
  async change<T>(projectRef: string, work: (tx: ToolsChange) => Promise<T>): Promise<T> {
    const project = await resolveProject(this.deps.projects, projectRef);
    return await this.#projects.run(project.id, async () => {
      let open = true;
      const within = async <A>(act: () => Promise<A>): Promise<A> => {
        if (!open) throw new Error('this change to the project’s tools has ended');
        return await act();
      };
      const moves = (): ToolMoves => {
        if (this.deps.moves === undefined) throw new ToolsRefused(503, 'tools cannot be updated here');
        return this.deps.moves;
      };
      try {
        return await work({
          add: async (request, options) =>
            await within(async () => {
              const name = request.package?.manifest.name ?? (request.tool as string);
              await this.#sweep();
              const whole = { ...request, project: project.id };
              return await this.#locks.run(name, async () => await this.#add(project, name, whole, options));
            }),
          update: async step => await within(async () => await moves().apply(project, step)),
          undo: async tool => await within(async () => await moves().back(project, tool)),
          remove: async (tool, install) =>
            await within(
              async () => await this.#locks.run(tool, async () => await this.#remove(project, tool, install)),
            ),
          snapshot: async names => await within(async () => await this.#snapshot(project, names)),
          restore: async snapshot => await within(async () => await this.#restore(project, snapshot)),
        });
      } finally {
        open = false;
      }
    });
  }

  async add(request: ToolAddRequest): Promise<ToolAddAnswer | ToolHeldAnswer> {
    return await this.change(request.project, async tx => await tx.add(request));
  }

  async #add(
    project: KnownProject,
    name: string,
    request: ToolAddRequest,
    options: AddOptions = {},
  ): Promise<ToolAddAnswer | ToolHeldAnswer> {
    const given = request.package;
    const existing = await this.deps.packages.read(name);
    if (given === undefined && existing === undefined)
      throw new ToolsRefused(
        404,
        `no tool ${name} has been added yet; give its package folder (\`fy tool add <folder> --as …\`)`,
      );
    // A package only a held edit names is stored for that edit's sake alone: nothing is added from it by name until the owner
    // has confirmed the edit, or the edit is discarded and the package goes.
    if (given === undefined && (await this.#pending(name)))
      throw new ToolsRefused(
        409,
        `tool ${name} waits for the owner to confirm its first add; add it again by name once that is confirmed, or give its package folder`,
      );
    const pkg = given?.manifest ?? (existing as { package: ToolPackage }).package;
    if (given !== undefined) {
      const refusal = skillRefusal(given.skill);
      if (refusal !== undefined) throw new ToolsRefused(400, refusal);
    }
    // The package is shared by every project's installs, so an add never swaps one that is in use: a package folder for a tool
    // already added must be the package stored (changing it is a later, owner-only act), and only a tool nothing installs
    // and no held edit waits on may be given a different one.
    const differs =
      given !== undefined && existing !== undefined && !(await this.#samePackage(existing.package, given));
    if (differs && ((await this.#anyHeld()) || this.#installed(pkg.name)))
      throw new ToolsRefused(
        409,
        `tool ${pkg.name} is already added with a different package; remove its installs first`,
      );
    const install = this.#install(pkg, request, options);
    // The package lands first (its manifest last), the install file second. A REFUSED add takes a package this add brought
    // back out, so a failed add leaves nothing of itself behind; a HELD one keeps it, because the kernel keeps the held edit and
    // on confirm the install must find its tool.
    const store = given !== undefined && (existing === undefined || differs);
    if (store) await this.deps.packages.put(pkg, given.skill);
    try {
      // The etag is read BEFORE the file, with nothing awaited between, so a write that lands meanwhile moves the etag and
      // this one is refused as changed, never applied over the newer file.
      const etag = await this.deps.installs.etag(project.id);
      this.#refuseIfHeld(project);
      const file = this.deps.installs.all().get(project.id) ?? { tools: {} };
      const entry: NonNullable<ProjectToolsFile['tools'][string]> = file.tools[pkg.name] ?? { installs: {} };
      if (entry.installs[request.as] !== undefined)
        throw new ToolsRefused(
          409,
          `${installLabel(pkg.name, request.as)} is already installed in ${project.name}; remove it first or choose another name`,
        );
      const written = await this.deps.installs.write(
        project.id,
        {
          tools: {
            ...file.tools,
            [pkg.name]: {
              ...entry,
              default: entry.default ?? request.as,
              installs: { ...entry.installs, [request.as]: install },
            },
          },
        },
        etag,
      );
      if (written.kind === 'held') return held(written.sentence);
      const row = this.#row(project, pkg, request.as, install, (entry.default ?? request.as) === request.as);
      return { install: row, packageStored: store };
    } catch (error) {
      if (store && existing === undefined) await this.deps.packages.remove(pkg.name).catch(() => undefined);
      throw error;
    }
  }

  async remove(tool: string, install: string, projectRef?: string): Promise<ToolRemoveAnswer | ToolHeldAnswer> {
    const project = await this.#holder(tool, install, projectRef);
    return await this.change(project.id, async tx => await tx.remove(tool, install));
  }

  async #remove(project: KnownProject, tool: string, install: string): Promise<ToolRemoveAnswer | ToolHeldAnswer> {
    const etag = await this.deps.installs.etag(project.id);
    this.#refuseIfHeld(project);
    const file = this.deps.installs.all().get(project.id) as ProjectToolsFile;
    const entry = file?.tools[tool];
    // Read again inside the lock: an earlier change may have taken it.
    if (entry?.installs[install] === undefined)
      throw new ToolsRefused(404, `${installLabel(tool, install)} is not installed in ${project.name}`);
    const { [install]: _gone, ...left } = entry.installs;
    const remaining = Object.keys(left);
    const defaultNow = entry.default === install ? (remaining.length === 1 ? remaining[0] : undefined) : entry.default;
    const { [tool]: _tool, ...otherTools } = file.tools;
    const { default: _default, ...kept } = entry;
    const tools =
      remaining.length === 0
        ? otherTools
        : {
            ...otherTools,
            [tool]: { ...kept, ...(defaultNow === undefined ? {} : { default: defaultNow }), installs: left },
          };
    const written = await this.deps.installs.write(
      project.id,
      Object.keys(tools).length === 0 ? undefined : { tools },
      etag,
    );
    if (written.kind === 'held') return held(written.sentence);
    // A held edit may name this tool (the kernel never shows its text), so while any waits the package stays.
    let packageRemoved = false;
    if (!(await this.#anyHeld()) && !this.#installed(tool)) {
      await this.deps.packages.remove(tool);
      packageRemoved = true;
    }
    return {
      project: { id: project.id, name: project.name },
      tool,
      install,
      ...(defaultNow === undefined ? {} : { defaultNow }),
      packageRemoved,
    };
  }

  async use(request: ToolUseRequest): Promise<ToolUseAnswer | ToolHeldAnswer> {
    const project = await this.#holder(request.tool, request.install, request.project);
    return await this.#projects.run(project.id, async () => {
      const etag = await this.deps.installs.etag(project.id);
      this.#refuseIfHeld(project);
      const file = this.deps.installs.all().get(project.id) as ProjectToolsFile;
      const entry = file?.tools[request.tool];
      if (entry?.installs[request.install] === undefined)
        throw new ToolsRefused(
          404,
          `${installLabel(request.tool, request.install)} is not installed in ${project.name}`,
        );
      if (entry.default !== request.install) {
        const written = await this.deps.installs.write(
          project.id,
          { tools: { ...file.tools, [request.tool]: { ...entry, default: request.install } } },
          etag,
        );
        if (written.kind === 'held') return held(written.sentence);
      }
      return { project: { id: project.id, name: project.name }, tool: request.tool, install: request.install };
    });
  }

  // ─── private ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async #snapshot(project: KnownProject, names: readonly string[]): Promise<ToolsSnapshot> {
    const file = this.deps.installs.all().get(project.id);
    const packages: Record<string, ToolsSnapshot['packages'][string]> = {};
    for (const name of names) {
      const found = await this.deps.packages.read(name);
      packages[name] =
        found === undefined ? null : { manifest: found.package, skill: await this.deps.packages.skill(name) };
    }
    return { project: file === undefined ? null : structuredClone(file), packages };
  }

  async #restore(project: KnownProject, snapshot: ToolsSnapshot): Promise<void> {
    const elsewhere = (tool: string): boolean =>
      [...this.deps.installs.all()].some(([id, file]) => id !== project.id && file.tools[tool] !== undefined);
    // The packages land first, so the file never names one that is not there.
    for (const [name, was] of Object.entries(snapshot.packages)) {
      if (was === null) continue;
      await this.#locks.run(name, async () => {
        const stored = await this.deps.packages.read(name);
        // A package another project has installed since is theirs to keep as it is.
        if (stored === undefined || (!elsewhere(name) && !(await this.#samePackage(stored.package, was))))
          await this.deps.packages.put(was.manifest, was.skill);
      });
    }
    const etag = await this.deps.installs.etag(project.id);
    this.#refuseIfHeld(project);
    const before = snapshot.project ?? undefined;
    if (!isDeepStrictEqual(this.deps.installs.all().get(project.id), before)) {
      const written = await this.deps.installs.write(project.id, before, etag);
      if (written.kind === 'held') throw new ToolsRefused(409, written.sentence);
    }
    for (const [name, was] of Object.entries(snapshot.packages)) {
      if (was !== null) continue;
      await this.#locks.run(name, async () => {
        if (!(await this.#anyHeld()) && !this.#installed(name)) await this.deps.packages.remove(name);
      });
    }
  }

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
    for (const name of await this.deps.packages.list())
      await this.#locks.run(name, async () => {
        if (!(await this.#anyHeld()) && !this.#installed(name)) await this.deps.packages.remove(name);
      });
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
  ): Promise<boolean> {
    const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
    if (!isDeepStrictEqual(plain(stored), plain(given.manifest))) return false;
    const byPath = (files: readonly SkillFile[]) =>
      files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return isDeepStrictEqual(byPath(await this.deps.packages.skill(stored.name)), byPath(given.skill));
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
    const signIn = pkg.setup.kind === 'none' ? 'ok' : request.skipSignIn === true ? 'skipped' : 'needed';
    return { secrets, signIn, addedAt: this.deps.now(), ...(signIn === 'ok' ? { signedInAt: this.deps.now() } : {}) };
  }

  async #packages(): Promise<ReadonlyMap<string, { readonly package: ToolPackage; readonly skillFiles: number }>> {
    const found = new Map<string, { readonly package: ToolPackage; readonly skillFiles: number }>();
    for (const name of await this.deps.packages.list()) {
      const read = await this.deps.packages.read(name);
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
        const pkg = packages.get(tool)?.package;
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

import type { Instant } from '@ferretry/std';
import {
  defaultSecretName,
  installLabel,
  type ProjectToolsFile,
  secretReferenceTo,
  skillRefusal,
  type ToolAddAnswer,
  type ToolAddRequest,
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
import { knownProjects, projectOfFolder, resolveProject } from './projects.ts';

export interface ToolsServiceDeps {
  readonly packages: PackageFiles;
  readonly installs: InstallFiles;
  readonly projects: ProjectDirectory;
  readonly now: () => Instant;
}

/**
 * Tools as a store (REG-W4a): packages once, installs per project. Nothing here runs a tool or reads a secret: an install
 * holds pointers into the secret store, and running and expiry watching are 4b and 4c.
 */
export class ToolsService {
  constructor(private readonly deps: ToolsServiceDeps) {}

  // ─── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  async list(projectRef?: string): Promise<ToolListAnswer> {
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    const packages = await this.#packages();
    const rows = await this.#rows(packages, project?.id);
    const counts = new Map<string, number>();
    for (const file of this.deps.installs.all().values())
      for (const [tool, entry] of Object.entries(file.tools))
        counts.set(tool, (counts.get(tool) ?? 0) + Object.keys(entry.installs).length);
    return {
      packages: [...packages.values()].map(found =>
        summary(found.package, found.skillFiles, counts.get(found.package.name) ?? 0),
      ),
      installs: rows,
    };
  }

  async show(tool: string, projectRef?: string): Promise<ToolShowAnswer> {
    const found = await this.deps.packages.read(tool);
    if (found === undefined) throw new ToolsRefused(404, `no tool ${tool}; \`fy tool ls\` lists the tools added`);
    const project = projectRef === undefined ? undefined : await resolveProject(this.deps.projects, projectRef);
    const rows = (await this.#rows(new Map([[tool, found]]), project?.id)).filter(row => row.tool === tool);
    let installs = 0;
    for (const file of this.deps.installs.all().values())
      installs += Object.keys(file.tools[tool]?.installs ?? {}).length;
    return { package: summary(found.package, found.skillFiles, installs), installs: rows };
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

  // ─── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────

  async add(request: ToolAddRequest): Promise<ToolAddAnswer> {
    const project = await resolveProject(this.deps.projects, request.project);
    const existing = request.package === undefined ? await this.deps.packages.read(request.tool as string) : undefined;
    if (request.package === undefined && existing === undefined)
      throw new ToolsRefused(
        404,
        `no tool ${String(request.tool)} has been added yet; give its package folder (\`fy tool add <folder> --as …\`)`,
      );
    const pkg = request.package?.manifest ?? (existing as { package: ToolPackage }).package;
    if (request.package !== undefined) {
      const refusal = skillRefusal(request.package.skill);
      if (refusal !== undefined) throw new ToolsRefused(400, refusal);
    }
    const install = this.#install(pkg, request);
    const file = this.deps.installs.all().get(project.id) ?? { tools: {} };
    const entry = file.tools[pkg.name] ?? { installs: {} };
    if (entry.installs[request.as] !== undefined)
      throw new ToolsRefused(
        409,
        `${installLabel(pkg.name, request.as)} is already installed in ${project.name}; remove it first or choose another name`,
      );
    const etag = await this.deps.installs.etag(project.id);
    // The package lands first (its manifest last), the install file second; a refused install file takes a NEW package
    // back out, so a failed add leaves nothing of itself behind.
    const wasNew = existing === undefined && (await this.deps.packages.read(pkg.name)) === undefined;
    if (request.package !== undefined) await this.deps.packages.put(pkg, request.package.skill);
    try {
      await this.deps.installs.write(
        project.id,
        {
          tools: {
            ...file.tools,
            [pkg.name]: {
              default: entry.default ?? request.as,
              installs: { ...entry.installs, [request.as]: install },
            },
          },
        },
        etag,
      );
    } catch (error) {
      if (wasNew) await this.deps.packages.remove(pkg.name).catch(() => undefined);
      throw error;
    }
    const row = this.#row(project, pkg, request.as, install, (entry.default ?? request.as) === request.as);
    return { install: row, packageStored: request.package !== undefined };
  }

  async remove(tool: string, install: string, projectRef?: string): Promise<ToolRemoveAnswer> {
    const project = await this.#holder(tool, install, projectRef);
    const file = this.deps.installs.all().get(project.id) as ProjectToolsFile;
    const entry = file.tools[tool] as NonNullable<ProjectToolsFile['tools'][string]>;
    const { [install]: _gone, ...left } = entry.installs;
    const remaining = Object.keys(left);
    const defaultNow = entry.default === install ? (remaining.length === 1 ? remaining[0] : undefined) : entry.default;
    const { [tool]: _tool, ...otherTools } = file.tools;
    const tools =
      remaining.length === 0
        ? otherTools
        : { ...otherTools, [tool]: { ...(defaultNow === undefined ? {} : { default: defaultNow }), installs: left } };
    await this.deps.installs.write(
      project.id,
      Object.keys(tools).length === 0 ? undefined : { tools },
      await this.deps.installs.etag(project.id),
    );
    let packageRemoved = false;
    if (![...this.deps.installs.all().values()].some(other => other.tools[tool] !== undefined)) {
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

  async use(request: ToolUseRequest): Promise<ToolUseAnswer> {
    const project = await this.#holder(request.tool, request.install, request.project);
    const file = this.deps.installs.all().get(project.id) as ProjectToolsFile;
    const entry = file.tools[request.tool] as NonNullable<ProjectToolsFile['tools'][string]>;
    if (entry.default !== request.install)
      await this.deps.installs.write(
        project.id,
        { tools: { ...file.tools, [request.tool]: { ...entry, default: request.install } } },
        await this.deps.installs.etag(project.id),
      );
    return { project: { id: project.id, name: project.name }, tool: request.tool, install: request.install };
  }

  // ─── private ───────────────────────────────────────────────────────────────────────────────────────────────────────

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
  #install(pkg: ToolPackage, request: ToolAddRequest): ToolInstall {
    const slots = new Set(pkg.secrets.map(secret => secret.name));
    for (const slot of Object.keys(request.secrets ?? {}))
      if (!slots.has(slot)) throw new ToolsRefused(400, `${pkg.name} declares no secret ${slot}`);
    const secrets: Record<string, string> = {};
    for (const secret of pkg.secrets) {
      const name = request.secrets?.[secret.name] ?? defaultSecretName(pkg.name, request.as, secret.name);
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

function summary(pkg: ToolPackage, skillFiles: number, installs: number): ToolPackageSummary {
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
  };
}

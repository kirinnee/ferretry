import type { RootsPort, SharedTree, StatePort } from '@ferretry/kernel/contract';
import {
  type SkillFile,
  type ToolPackage,
  ToolPackageSchema,
  ToolNameSchema,
  TOOLS_PACKAGES_STATE,
  TOOLS_SKILLS_STATE,
} from '../../contract/index.ts';
import type { InstallFiles, PackageFiles } from '../lib/ports.ts';
import { PackageRevisions } from './package-revisions.ts';

const MANIFEST = 'package.json';
const INDEX = 'files.json';
// A tool name cannot contain an underscore. Archives are siblings, never discoverable below a linked tool skill.
const skillLocation = (at: string): string =>
  at.includes('/versions/') ? `_revisions/${at.replace('/versions/', '/')}` : at;

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : undefined;

/**
 * The packages as plugin state: `packages/<tool>/package.json` (the manifest) and `packages/<tool>/files.json` (the paths its
 * skill holds), and the skill folder itself at `skills/<tool>/`. Two trees because the skill folder is what a launch shares:
 * a manifest inside it would be handed to every ferret. An unused legacy folder lands its manifest last. Bundle
 * replacements stage complete immutable revisions and let the atomic project write select which complete tree is read.
 * One replaced skill tree stays for running ferrets. GAP: a ferret living through two updates can lose its older link.
 */
export class StatePackageFiles implements PackageFiles {
  readonly #revisions: PackageRevisions;
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write' | 'remove' | 'list' | 'stat' | 'removeEmptyDirectory'>,
    private readonly roots: Pick<RootsPort, 'share'>,
    installs?: Pick<InstallFiles, 'all' | 'held'>,
  ) {
    this.#revisions = new PackageRevisions({
      state,
      installs,
      read: async (name, revision) => await this.read(name, revision),
      skill: async (name, revision) => await this.skill(name, revision),
      put: async (at, pkg, files) => await this.#putAt(at, pkg, files),
      drop: async (tool, revision) => await this.#removeVersion(tool, revision),
    });
  }

  async stageReplacement(project: string, pkg: ToolPackage, skill: readonly SkillFile[]): Promise<string> {
    return await this.#revisions.stage(project, pkg, skill);
  }
  async settleReplacement(tool: string): Promise<void> {
    await this.#revisions.settle(tool);
  }
  async replacementProject(tool: string): Promise<string | undefined> {
    return await this.#revisions.project(tool);
  }

  async #removeVersion(tool: string, revision: string): Promise<void> {
    const at = `${tool}/versions/${revision}`;
    await this.#dropSkill(at, await this.#paths(at));
    await this.state.remove(TOOLS_PACKAGES_STATE, `${at}/${MANIFEST}`);
    await this.state.remove(TOOLS_PACKAGES_STATE, `${at}/${INDEX}`);
    if ((await this.state.stat(TOOLS_PACKAGES_STATE, at)) !== undefined)
      await this.state.removeEmptyDirectory(TOOLS_PACKAGES_STATE, at);
  }

  async sweepRevisions(tool: string): Promise<void> {
    if (!ToolNameSchema.safeParse(tool).success) return;
    await this.#revisions.settle(tool);
    await this.#revisions.collect(tool);
    const kept = await this.#revisions.kept(tool);
    if (kept !== undefined && !kept.pending && !kept.stored) {
      await this.#dropSkill(tool, await this.#paths(tool));
      await this.state.remove(TOOLS_PACKAGES_STATE, `${tool}/${MANIFEST}`);
      await this.state.remove(TOOLS_PACKAGES_STATE, `${tool}/${INDEX}`);
    }
  }

  async #json(name: string): Promise<unknown> {
    const read = await this.state.read(TOOLS_PACKAGES_STATE, name).catch(() => undefined);
    const text = read === undefined || !read.ok ? undefined : textOf(read.value);
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  async #paths(tool: string): Promise<readonly string[]> {
    const listed = await this.#json(`${tool}/${INDEX}`);
    return Array.isArray(listed) ? listed.filter((path): path is string => typeof path === 'string') : [];
  }

  async read(
    tool: string,
    revision?: string,
  ): Promise<{ readonly package: ToolPackage; readonly skillFiles: number } | undefined> {
    if (!ToolNameSchema.safeParse(tool).success) return undefined;
    const at = await this.#revisions.location(tool, revision);
    const parsed = ToolPackageSchema.safeParse(await this.#json(`${at}/${MANIFEST}`));
    if (!parsed.success || parsed.data.name !== tool) return undefined;
    return { package: parsed.data, skillFiles: (await this.#paths(at)).length };
  }

  async skill(tool: string, revision?: string): Promise<readonly SkillFile[]> {
    if (!ToolNameSchema.safeParse(tool).success) return [];
    const at = await this.#revisions.location(tool, revision);
    const files: SkillFile[] = [];
    for (const path of await this.#paths(at)) {
      const read = await this.state.read(TOOLS_SKILLS_STATE, `${skillLocation(at)}/${path}`).catch(() => undefined);
      const content = read === undefined || !read.ok ? undefined : textOf(read.value);
      if (content !== undefined) files.push({ path, content });
    }
    return files;
  }

  async list(): Promise<readonly string[]> {
    return (await this.state.list(TOOLS_PACKAGES_STATE))
      .filter(name => ToolNameSchema.safeParse(name).success)
      .toSorted();
  }

  async put(pkg: ToolPackage, skill: readonly SkillFile[]): Promise<void> {
    if (!(await this.#revisions.put(pkg, skill))) await this.#putAt(pkg.name, pkg, skill);
  }

  async #putAt(at: string, pkg: ToolPackage, skill: readonly SkillFile[]): Promise<void> {
    const incoming = new Set(skill.map(file => file.path));
    await this.#dropSkill(
      at,
      (await this.#paths(at)).filter(path => !incoming.has(path)),
    );
    const paths = JSON.stringify(skill.map(file => file.path));
    // An interrupted immutable archive remains discoverable and lists every file the existing sweep must release.
    if (at !== pkg.name) await this.state.write(TOOLS_PACKAGES_STATE, paths, `${at}/${INDEX}`);
    for (const file of skill)
      await this.state.write(TOOLS_SKILLS_STATE, file.content, `${skillLocation(at)}/${file.path}`);
    if (at === pkg.name) await this.state.write(TOOLS_PACKAGES_STATE, paths, `${at}/${INDEX}`);
    await this.state.write(TOOLS_PACKAGES_STATE, JSON.stringify(pkg), `${at}/${MANIFEST}`);
  }

  async remove(tool: string): Promise<void> {
    if (!ToolNameSchema.safeParse(tool).success) return;
    await this.#revisions.remove(tool);
    await this.state.removeEmptyDirectory(TOOLS_PACKAGES_STATE, `${tool}/versions`).catch(() => undefined);
    await this.state.removeEmptyDirectory(TOOLS_SKILLS_STATE, `_revisions/${tool}`).catch(() => undefined);
    await this.#dropSkill(tool, await this.#paths(tool));
    await this.state.remove(TOOLS_PACKAGES_STATE, `${tool}/${MANIFEST}`);
    await this.state.remove(TOOLS_PACKAGES_STATE, `${tool}/${INDEX}`);
    await this.state.removeEmptyDirectory(TOOLS_PACKAGES_STATE, tool).catch(() => undefined);
  }

  /** Removes exactly these files of a tool's skill, then the folders they leave empty, deepest first. */
  async #dropSkill(tool: string, paths: readonly string[]): Promise<void> {
    const at = skillLocation(tool);
    const folders = new Set<string>([at]);
    for (const path of paths) {
      await this.state.remove(TOOLS_SKILLS_STATE, `${at}/${path}`);
      const parts = path.split('/').slice(0, -1);
      for (let depth = 1; depth <= parts.length; depth += 1) folders.add(`${at}/${parts.slice(0, depth).join('/')}`);
    }
    for (const folder of [...folders].toSorted((left, right) => right.length - left.length))
      await this.state.removeEmptyDirectory(TOOLS_SKILLS_STATE, folder).catch(() => undefined);
  }

  async tree(tool: string, revision?: string): Promise<SharedTree | undefined> {
    if (!ToolNameSchema.safeParse(tool).success) return undefined;
    const at = await this.#revisions.location(tool, revision);
    const skill = skillLocation(at);
    if ((await this.state.stat(TOOLS_SKILLS_STATE, skill))?.kind !== 'directory') return undefined;
    return await this.roots.share({ state: TOOLS_SKILLS_STATE, name: skill });
  }
}

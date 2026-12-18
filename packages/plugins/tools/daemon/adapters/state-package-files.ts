import type { RootsPort, SharedTree, StatePort } from '@ferretry/kernel/contract';
import {
  type SkillFile,
  type ToolPackage,
  ToolPackageSchema,
  ToolNameSchema,
  TOOLS_PACKAGES_STATE,
  TOOLS_SKILLS_STATE,
} from '../../contract/index.ts';
import type { PackageFiles } from '../lib/ports.ts';

const MANIFEST = 'package.json';
const INDEX = 'files.json';

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : undefined;

/**
 * The packages as plugin state: `packages/<tool>/package.json` (the manifest) and `packages/<tool>/files.json` (the paths its
 * skill holds), and the skill folder itself at `skills/<tool>/`. Two trees because the skill folder is what a launch shares:
 * a manifest inside it would be handed to every ferret. DECLARED GAP: a folder is not swapped atomically, so a ferret that
 * launches while a package is replaced finds a skill partly written.
 */
export class StatePackageFiles implements PackageFiles {
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write' | 'remove' | 'list' | 'stat' | 'removeEmptyDirectory'>,
    private readonly roots: Pick<RootsPort, 'share'>,
  ) {}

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

  async read(tool: string): Promise<{ readonly package: ToolPackage; readonly skillFiles: number } | undefined> {
    if (!ToolNameSchema.safeParse(tool).success) return undefined;
    const parsed = ToolPackageSchema.safeParse(await this.#json(`${tool}/${MANIFEST}`));
    if (!parsed.success || parsed.data.name !== tool) return undefined;
    return { package: parsed.data, skillFiles: (await this.#paths(tool)).length };
  }

  async skill(tool: string): Promise<readonly SkillFile[]> {
    if (!ToolNameSchema.safeParse(tool).success) return [];
    const files: SkillFile[] = [];
    for (const path of await this.#paths(tool)) {
      const read = await this.state.read(TOOLS_SKILLS_STATE, `${tool}/${path}`).catch(() => undefined);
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
    const incoming = new Set(skill.map(file => file.path));
    await this.#dropSkill(
      pkg.name,
      (await this.#paths(pkg.name)).filter(path => !incoming.has(path)),
    );
    for (const file of skill) await this.state.write(TOOLS_SKILLS_STATE, file.content, `${pkg.name}/${file.path}`);
    await this.state.write(TOOLS_PACKAGES_STATE, JSON.stringify(skill.map(file => file.path)), `${pkg.name}/${INDEX}`);
    await this.state.write(TOOLS_PACKAGES_STATE, JSON.stringify(pkg), `${pkg.name}/${MANIFEST}`);
  }

  async remove(tool: string): Promise<void> {
    if (!ToolNameSchema.safeParse(tool).success) return;
    await this.#dropSkill(tool, await this.#paths(tool));
    await this.state.remove(TOOLS_PACKAGES_STATE, `${tool}/${MANIFEST}`);
    await this.state.remove(TOOLS_PACKAGES_STATE, `${tool}/${INDEX}`);
    await this.state.removeEmptyDirectory(TOOLS_PACKAGES_STATE, tool).catch(() => undefined);
  }

  /** Removes exactly these files of a tool's skill, then the folders they leave empty, deepest first. */
  async #dropSkill(tool: string, paths: readonly string[]): Promise<void> {
    const folders = new Set<string>([tool]);
    for (const path of paths) {
      await this.state.remove(TOOLS_SKILLS_STATE, `${tool}/${path}`);
      const parts = path.split('/').slice(0, -1);
      for (let depth = 1; depth <= parts.length; depth += 1) folders.add(`${tool}/${parts.slice(0, depth).join('/')}`);
    }
    for (const folder of [...folders].toSorted((left, right) => right.length - left.length))
      await this.state.removeEmptyDirectory(TOOLS_SKILLS_STATE, folder).catch(() => undefined);
  }

  async tree(tool: string): Promise<SharedTree | undefined> {
    if (!ToolNameSchema.safeParse(tool).success) return undefined;
    if ((await this.state.stat(TOOLS_SKILLS_STATE, tool))?.kind !== 'directory') return undefined;
    return await this.roots.share({ state: TOOLS_SKILLS_STATE, name: tool });
  }
}

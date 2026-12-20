import type { StatePort } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { TOOLS_PACKAGES_STATE, type SkillFile, type ToolPackage } from '../../contract/index.ts';
import { installApproval } from '../lib/need-install.ts';
import type { InstallFiles } from '../lib/ports.ts';

const Digest = z.string().regex(/^[0-9a-f]{64}$/u);
const Head = z.strictObject({
  current: z.union([z.literal('stored'), Digest]),
  pending: z.strictObject({ project: z.string().uuid(), before: Digest, after: Digest }).optional(),
  garbage: z.array(Digest).max(4).default([]),
});
type PackageHead = z.infer<typeof Head>;

/** A bounded intent names every archive before copying; the atomic project write chooses complete old or new bytes. */
export class PackageRevisions {
  constructor(
    private readonly deps: {
      state: Pick<StatePort, 'read' | 'write' | 'remove' | 'stat'>;
      installs?: Pick<InstallFiles, 'all' | 'held'>;
      read: (name: string, revision?: string) => Promise<{ package: ToolPackage } | undefined>;
      skill: (name: string, revision?: string) => Promise<readonly SkillFile[]>;
      put: (at: string, pkg: ToolPackage, skill: readonly SkillFile[]) => Promise<void>;
      drop: (tool: string, revision: string) => Promise<void>;
    },
  ) {}

  async #head(tool: string): Promise<PackageHead | undefined> {
    if ((await this.deps.state.stat(TOOLS_PACKAGES_STATE, `${tool}/head.json`)) === undefined) return undefined;
    const result = await this.deps.state.read(TOOLS_PACKAGES_STATE, `${tool}/head.json`);
    if (!result.ok || result.value === undefined)
      throw new Error(`The stored package head of ${tool} could not be read`);
    const value = result.value instanceof Uint8Array ? new TextDecoder().decode(result.value) : result.value;
    if (typeof value !== 'string') throw new Error(`The stored package head of ${tool} is invalid`);
    const head = Head.parse(JSON.parse(value));
    if (head.pending !== undefined && this.deps.installs === undefined)
      throw new Error('Package recovery needs project installs');
    return head;
  }

  #selected(tool: string, head: PackageHead): string {
    return head.pending !== undefined &&
      this.deps.installs!.all().get(head.pending.project)?.tools[tool]?.packageRevision === head.pending.after
      ? head.pending.after
      : head.current;
  }

  async location(tool: string, revision?: string): Promise<string> {
    if (revision !== undefined) return `${tool}/versions/${Digest.parse(revision)}`;
    const head = await this.#head(tool);
    const selected = head === undefined ? 'stored' : this.#selected(tool, head);
    return selected === 'stored' ? tool : `${tool}/versions/${selected}`;
  }

  async #write(tool: string, head: PackageHead): Promise<void> {
    await this.deps.state.write(TOOLS_PACKAGES_STATE, JSON.stringify(head), `${tool}/head.json`);
  }

  async stage(project: string, pkg: ToolPackage, skill: readonly SkillFile[]): Promise<string> {
    if (this.deps.installs === undefined) throw new Error('Package replacement needs project installs');
    await this.collect(pkg.name);
    const head = await this.#head(pkg.name);
    if (head?.pending !== undefined) throw new Error(`The package ${pkg.name} still has a pending replacement`);
    const previous = this.deps.installs.all().get(project)?.tools[pkg.name]?.packageRevision;
    const before = await this.deps.read(pkg.name, previous);
    if (before === undefined) throw new Error(`The package ${pkg.name} disappeared before replacement`);
    const files = await this.deps.skill(pkg.name, previous);
    const current = installApproval(before.package, files).packageHash;
    const after = installApproval(pkg, skill).packageHash;
    const original = head?.current ?? 'stored';
    await this.#write(pkg.name, {
      current: original,
      garbage: [...new Set([current, after, ...(head?.garbage ?? [])])].filter(hash => hash !== original),
    });
    await this.deps.put(`${pkg.name}/versions/${current}`, before.package, files);
    await this.deps.put(`${pkg.name}/versions/${after}`, pkg, skill);
    await this.#write(pkg.name, {
      current: original,
      pending: { project, before: current, after },
      garbage: head?.garbage.filter(hash => hash !== current && hash !== after) ?? [],
    });
    return after;
  }

  async put(pkg: ToolPackage, skill: readonly SkillFile[]): Promise<boolean> {
    await this.collect(pkg.name);
    const head = await this.#head(pkg.name);
    if (head === undefined) return false;
    const after = installApproval(pkg, skill).packageHash;
    await this.#write(pkg.name, { current: head.current, garbage: after === head.current ? [] : [after] });
    await this.deps.put(`${pkg.name}/versions/${after}`, pkg, skill);
    await this.#write(pkg.name, {
      current: after,
      garbage: head.current === 'stored' || head.current === after ? [] : [head.current],
    });
    return true;
  }

  async project(tool: string): Promise<string | undefined> {
    return (await this.#head(tool))?.pending?.project;
  }

  async kept(tool: string): Promise<{ revisions: readonly string[]; pending: boolean; stored: boolean } | undefined> {
    const head = await this.#head(tool);
    return head === undefined
      ? undefined
      : {
          revisions: [
            head.current,
            ...(head.pending === undefined ? [] : [head.pending.before, head.pending.after]),
          ].filter(hash => hash !== 'stored'),
          pending: head.pending !== undefined,
          stored: head.current === 'stored',
        };
  }

  async settle(tool: string): Promise<void> {
    const head = await this.#head(tool);
    if (head?.pending === undefined) return;
    const selected = this.#selected(tool, head);
    if (selected !== head.pending.after && this.deps.installs!.held(head.pending.project)) return;
    await this.#write(tool, {
      current: selected,
      garbage: [...new Set([head.current, head.pending.before, head.pending.after, ...head.garbage])].filter(
        hash => hash !== selected && hash !== 'stored',
      ),
    });
  }

  /** At most four named archives: cleanup never walks a folder that grows with version history. */
  async collect(tool: string): Promise<void> {
    const head = await this.#head(tool);
    if (head === undefined || head.garbage.length === 0) return;
    const protectedRevisions = new Set([
      head.current,
      head.pending?.before,
      head.pending?.after,
      ...[...(this.deps.installs?.all().values() ?? [])].flatMap(file => {
        const entry = file.tools[tool];
        return entry !== undefined && Object.keys(entry.installs).length > 0 && entry.packageRevision !== undefined
          ? [entry.packageRevision]
          : [];
      }),
    ]);
    for (const hash of head.garbage) if (!protectedRevisions.has(hash)) await this.deps.drop(tool, hash);
    await this.#write(tool, { ...head, garbage: head.garbage.filter(hash => protectedRevisions.has(hash)) });
  }

  async remove(tool: string): Promise<void> {
    const head = await this.#head(tool);
    if (head !== undefined)
      for (const hash of new Set([head.current, head.pending?.before, head.pending?.after, ...head.garbage]))
        if (hash !== undefined && hash !== 'stored') await this.deps.drop(tool, hash);
    await this.deps.state.remove(TOOLS_PACKAGES_STATE, `${tool}/head.json`);
  }
}

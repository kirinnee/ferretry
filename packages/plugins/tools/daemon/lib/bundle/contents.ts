import { RegistryItemRefusal } from '@ferretry/plugin-registry/contract';
import { z } from 'zod';
import {
  ProjectToolsFileSchema,
  ToolPackageSchema,
  SkillFileSchema,
  secretReferenceTo,
  pinnedFlake,
} from '../../../contract/index.ts';
import type { InstallFiles, PackageFiles } from '../ports.ts';
import { bundleFingerprint, type ToolBundle } from './package.ts';

/** Read witnesses and same-request rollback data. Never a boot journal or a second project writer. */
export const BundleContentsSchema = z.strictObject({
  project: ProjectToolsFileSchema.nullable(),
  packages: z.record(
    z.string(),
    z.strictObject({ manifest: ToolPackageSchema, skill: z.array(SkillFileSchema) }).nullable(),
  ),
});
export type BundleContents = z.infer<typeof BundleContentsSchema>;
export type BundleMember = ToolBundle['tools'][number];

export async function bundleContents(
  packages: Pick<PackageFiles, 'read' | 'skill'>,
  installs: Pick<InstallFiles, 'all'>,
  project: string,
  names: readonly string[],
): Promise<BundleContents> {
  const found: BundleContents['packages'] = {};
  const file = structuredClone(installs.all().get(project) ?? null);
  for (const name of names) {
    const revision = file?.tools[name]?.packageRevision;
    const stored = await packages.read(name, revision);
    found[name] =
      stored === undefined ? null : { manifest: stored.package, skill: [...(await packages.skill(name, revision))] };
  }
  return { project: file, packages: found };
}

const packagePrint = (manifest: BundleMember['manifest'], skill: BundleMember['skill']): string =>
  bundleFingerprint({ manifest, skill: skill.toSorted((a, b) => a.path.localeCompare(b.path)) });

export function memberPresent(
  contents: BundleContents,
  member: BundleMember,
  secrets?: Readonly<Record<string, string>>,
): boolean {
  const entry = contents.project?.tools[member.manifest.name];
  const install = entry?.installs[member.as];
  const pkg = contents.packages[member.manifest.name];
  if (entry !== undefined && pkg != null) {
    const effective = pinnedFlake(pkg.manifest, entry.pin);
    if (bundleFingerprint(effective) !== bundleFingerprint(member.manifest.flake))
      throw new RegistryItemRefusal(
        'registry_install_conflict',
        install?.registry === undefined || entry.pin === undefined
          ? `Tool ${member.manifest.name} runs ${effective.ref} (${effective.lock}); this bundle asks for ${member.manifest.flake.ref} (${member.manifest.flake.lock})`
          : `${member.manifest.name} was updated on its own. Undo that update in Settings > Tools, then update the bundle.`,
      );
  }
  if (install === undefined) return false;
  if (pkg == null || packagePrint(pkg.manifest, pkg.skill) !== packagePrint(member.manifest, member.skill))
    throw new RegistryItemRefusal(
      'registry_install_conflict',
      `Tool ${member.manifest.name} differs from the reviewed bundle; nothing was changed`,
    );
  if (
    secrets !== undefined &&
    bundleFingerprint(install.secrets) !==
      bundleFingerprint(
        Object.fromEntries(Object.entries(secrets).map(([slot, name]) => [slot, secretReferenceTo(name)])),
      )
  )
    throw new RegistryItemRefusal(
      'registry_install_conflict',
      `Tool ${member.manifest.name} has different secret names; nothing was changed`,
    );
  return true;
}

/** Sign-in state and timestamps can change legitimately. The executable and secret bindings cannot. */
export function sameInstalledMember(now: BundleContents, before: BundleContents, member: BundleMember): boolean {
  const currentMark = now.project?.tools[member.manifest.name]?.installs[member.as]?.registry;
  const oldMark = before.project?.tools[member.manifest.name]?.installs[member.as]?.registry;
  if (oldMark === undefined || bundleFingerprint(currentMark ?? null) !== bundleFingerprint(oldMark)) return false;
  if (!memberPresent(now, member)) return false;
  const current = now.project!.tools[member.manifest.name]!.installs[member.as]!;
  const earlier = before.project?.tools[member.manifest.name]?.installs[member.as];
  if (earlier === undefined || bundleFingerprint(current.secrets) !== bundleFingerprint(earlier.secrets))
    throw new RegistryItemRefusal(
      'registry_install_conflict',
      `Tool ${member.manifest.name} was edited here; nothing was changed`,
    );
  return true;
}

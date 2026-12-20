import { RegistryItemRefusal } from '@ferretry/plugin-registry/contract';
import { z } from 'zod';
import type { RegistryPartProvider, RegistryPreparedPart } from '@ferretry/plugin-registry/contract';
import { SECRET_REFERENCE } from '../../../contract/index.ts';
import type { InstallFiles, PackageFiles, ProjectDirectory } from '../ports.ts';
import type { ChangeProject } from '../project-change.ts';
import {
  BundleContentsSchema,
  bundleContents,
  memberPresent,
  sameInstalledMember,
  type BundleContents,
  type BundleMember,
} from './contents.ts';
import { ToolBundleSchema, bundleFingerprint, bundlePlaceholders, bundleReview, type ToolBundle } from './package.ts';

const Receipt = z.strictObject({ projectId: z.string(), owner: z.string(), contents: BundleContentsSchema });
const parseBundle = (payload: unknown): ToolBundle => {
  const parsed = ToolBundleSchema.safeParse(payload);
  if (!parsed.success)
    throw new RegistryItemRefusal('registry_item_invalid', 'This tool bundle has an invalid manifest or skill file');
  return parsed.data;
};
const namesOf = (bundle: ToolBundle): string[] => bundle.tools.map(tool => tool.manifest.name);
const mapping = (member: BundleMember, contents: BundleContents): Record<string, string> =>
  Object.fromEntries(
    Object.entries(contents.project!.tools[member.manifest.name]!.installs[member.as]!.secrets).map(
      ([slot, reference]) => [slot, SECRET_REFERENCE.exec(reference)![1]!],
    ),
  );

export interface ToolBundleProviderDeps {
  readonly change: ChangeProject;
  readonly projects: ProjectDirectory;
  readonly packages: Pick<PackageFiles, 'read' | 'skill'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly build: (bundle: ToolBundle) => Promise<void>;
}

function mappedSecrets(
  bundle: ToolBundle,
  bindings: Parameters<RegistryPreparedPart['apply']>[0]['bindings'],
): Map<string, Record<string, string>> {
  const mapped = new Map<string, Record<string, string>>();
  for (const tool of bundle.tools) {
    const secrets: Record<string, string> = {};
    for (const slot of tool.manifest.secrets) {
      const name = bindings[slot.name];
      if (name === undefined || (name === null && slot.required))
        throw new RegistryItemRefusal(
          'registry_install_conflict',
          `Choose a secret name for ${slot.name} before installing this tool bundle`,
        );
      if (name !== null) secrets[slot.name] = name;
    }
    mapped.set(tool.manifest.name, secrets);
  }
  return mapped;
}

/** One common staged project change for tools, skills and bindings; exact retries finish an interrupted registry record. */
export function toolBundleProvider(deps: ToolBundleProviderDeps): RegistryPartProvider {
  const contents = async (project: string, names: readonly string[]) =>
    await bundleContents(deps.packages, deps.installs, project, names);
  const projectFor = async (target: Parameters<RegistryPartProvider['prepare']>[0]['target']) => {
    if (target.scope !== 'project')
      throw new RegistryItemRefusal(
        'registry_install_conflict',
        'Tools install per project; choose a registered project',
      );
    const project = (await deps.projects())?.find(item => item.path === target.projectRoot);
    if (project === undefined)
      throw new RegistryItemRefusal(
        'registry_install_conflict',
        'Register this project before installing a tool bundle',
      );
    return project;
  };
  const rollback = async (
    project: string,
    changed: readonly BundleMember[],
    removed: readonly BundleMember[],
    before: BundleContents,
    after: BundleContents,
  ) => {
    if (changed.length === 0 && removed.length === 0) return;
    const names = [...new Set([...changed, ...removed].map(member => member.manifest.name))];
    try {
      const answer = await deps.change(project, async tx => {
        const current = await contents(project, names);
        for (const member of changed)
          if (sameInstalledMember(current, after, member)) await tx.remove(member.manifest.name, member.as);
        for (const member of removed) {
          const replaced = changed.some(item => item.manifest.name === member.manifest.name && item.as === member.as);
          if (!replaced && memberPresent(current, member))
            throw new RegistryItemRefusal('registry_install_conflict', 'A tool changed before rollback');
          const install = before.project!.tools[member.manifest.name]!.installs[member.as]!;
          await tx.add(
            {
              as: member.as,
              package: { manifest: member.manifest, skill: member.skill },
              secrets: mapping(member, before),
              skipSignIn: install.signIn === 'skipped',
            },
            {
              exactSecrets: true,
              keep: {
                signIn: install.signIn,
                addedAt: install.addedAt,
                ...(install.signedInAt === undefined ? {} : { signedInAt: install.signedInAt }),
              },
            },
          );
        }
      });
      if (answer !== undefined && 'held' in answer)
        throw new RegistryItemRefusal('registry_install_conflict', answer.sentence);
    } catch {
      throw new RegistryItemRefusal(
        'registry_install_conflict',
        `The bundle rollback needs the owner; check the tools left in this project: ${names.join(', ')}`,
      );
    }
  };
  return {
    kind: 'tool',
    async prepare({ part, target, previous }) {
      if (part.kind !== 'tool')
        throw new RegistryItemRefusal('registry_install_conflict', 'This registry part is not a tool bundle');
      const bundle = parseBundle(part.payload);
      const project = await projectFor(target);
      const owner = bundleFingerprint({ part, target });
      const prior = previous === undefined ? undefined : Receipt.parse(previous.state);
      const oldBundle = previous === undefined ? undefined : parseBundle(previous.part.payload);
      if (
        prior !== undefined &&
        (prior.projectId !== project.id ||
          prior.owner !== bundleFingerprint({ part: previous!.part, target: previous!.target }))
      )
        throw new RegistryItemRefusal('registry_install_conflict', 'This receipt belongs to another tool bundle');
      const names = [
        ...new Set([...namesOf(bundle), ...(oldBundle === undefined ? [] : namesOf(oldBundle))]),
      ].toSorted();
      const before = await contents(project.id, names);
      let added: BundleMember[] = [];
      let removed: BundleMember[] = [];
      let after: BundleContents = before;
      return {
        view: {
          destination: `tools:${project.id}`,
          fingerprint: bundleFingerprint(before),
          review: bundleReview(bundle),
          warnings: [],
          placeholders: bundlePlaceholders(bundle),
        },
        async apply({ bindings }) {
          const secrets = mappedSecrets(bundle, bindings);
          await deps.build(bundle);
          const nextAdded: BundleMember[] = [];
          const nextRemoved: BundleMember[] = [];
          const answer = await deps.change(project.id, async tx => {
            const current = await contents(project.id, names);
            if (bundleFingerprint(current) !== bundleFingerprint(before))
              throw new RegistryItemRefusal(
                'registry_install_conflict',
                'The project tools changed after review; preview the bundle again',
              );
            // First try the desired state: a previous request may have committed the tools file before it crashed.
            let already = false;
            try {
              already = bundle.tools.every(member => memberPresent(current, member, secrets.get(member.manifest.name)));
            } catch {
              /* An earlier version may still be in place. */
            }
            if (
              already &&
              (oldBundle === undefined ||
                oldBundle.tools.every(
                  old =>
                    bundle.tools.some(member => member.manifest.name === old.manifest.name && member.as === old.as) ||
                    !memberPresent(current, old),
                ))
            )
              return;
            if (oldBundle !== undefined && prior !== undefined)
              for (const old of oldBundle.tools) {
                const wanted = bundle.tools.find(
                  member => member.manifest.name === old.manifest.name && member.as === old.as,
                );
                if (wanted !== undefined) {
                  try {
                    if (memberPresent(current, wanted, secrets.get(wanted.manifest.name))) continue;
                  } catch {
                    /* Compare the old approved version below. */
                  }
                }
                if (sameInstalledMember(current, prior.contents, old)) {
                  await tx.remove(old.manifest.name, old.as);
                  nextRemoved.push(old);
                }
              }
            for (const member of bundle.tools) {
              const replaced = nextRemoved.some(
                old => old.manifest.name === member.manifest.name && old.as === member.as,
              );
              if (!replaced && memberPresent(current, member, secrets.get(member.manifest.name))) continue;
              await tx.add(
                {
                  as: member.as,
                  package: { manifest: member.manifest, skill: member.skill },
                  secrets: secrets.get(member.manifest.name),
                },
                { exactSecrets: true },
              );
              nextAdded.push(member);
            }
          });
          if (answer !== undefined && 'held' in answer)
            throw new RegistryItemRefusal('registry_install_conflict', answer.sentence);
          added = nextAdded;
          removed = nextRemoved;
          after = await contents(project.id, names);
          return Receipt.parse({ projectId: project.id, owner, contents: after });
        },
        async rollback() {
          await rollback(project.id, added, removed, before, after);
          added = [];
          removed = [];
        },
      };
    },
    async prepareRemove(receipt) {
      if (receipt.part.kind !== 'tool')
        throw new RegistryItemRefusal('registry_install_conflict', 'This registry receipt does not own a tool bundle');
      const bundle = parseBundle(receipt.part.payload);
      const recorded = Receipt.parse(receipt.state);
      const project = await projectFor(receipt.target);
      if (
        recorded.projectId !== project.id ||
        recorded.owner !== bundleFingerprint({ part: receipt.part, target: receipt.target })
      )
        throw new RegistryItemRefusal('registry_install_conflict', 'This receipt belongs to another tool bundle');
      const names = namesOf(bundle);
      const before = await contents(project.id, names);
      for (const member of bundle.tools) sameInstalledMember(before, recorded.contents, member);
      let removed: BundleMember[] = [];
      let after = before;
      return {
        async apply() {
          const nextRemoved: BundleMember[] = [];
          const answer = await deps.change(project.id, async tx => {
            const current = await contents(project.id, names);
            for (const member of bundle.tools)
              if (sameInstalledMember(current, recorded.contents, member)) {
                await tx.remove(member.manifest.name, member.as);
                nextRemoved.push(member);
              }
          });
          if (answer !== undefined && 'held' in answer)
            throw new RegistryItemRefusal('registry_install_conflict', answer.sentence);
          removed = nextRemoved;
          after = await contents(project.id, names);
        },
        async rollback() {
          await rollback(project.id, [], removed, before, after);
          removed = [];
        },
      };
    },
  };
}

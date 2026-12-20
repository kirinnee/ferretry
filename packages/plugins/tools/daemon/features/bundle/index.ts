import { RegistryItemRefusal } from '@ferretry/plugin-registry/contract';
import { toolBundleProvider, type ToolBundleProviderDeps } from '../../lib/bundle/provider.ts';
import { ToolsRefused, type ToolPrograms } from '../../lib/ports.ts';

/** Wires the registry part to the SAME installer and pinned builds as individual project tools. */
export function createToolBundleProvider(
  input: Omit<ToolBundleProviderDeps, 'build'> & { readonly programs: ToolPrograms },
) {
  return toolBundleProvider({
    ...input,
    change: async (project, work) => {
      try {
        return await input.change(project, work);
      } catch (error) {
        if (error instanceof ToolsRefused) throw new RegistryItemRefusal('registry_install_conflict', error.message);
        throw error;
      }
    },
    async build(bundle) {
      // Start every build first. A request never waits minutes: while any is building the entire install is refused.
      for (const member of bundle.tools)
        input.programs.prepare(member.manifest.flake, member.manifest.bin ?? member.manifest.name);
      for (const member of bundle.tools) {
        const found = input.programs.locate(member.manifest.flake, member.manifest.bin ?? member.manifest.name);
        if (!found.ok)
          throw new RegistryItemRefusal(
            'registry_install_conflict',
            found.state === 'building'
              ? 'The bundle tools are building. No tools were installed; apply the reviewed bundle again when all builds finish'
              : 'A pinned bundle tool failed to build. No tools were installed',
          );
      }
    },
  });
}

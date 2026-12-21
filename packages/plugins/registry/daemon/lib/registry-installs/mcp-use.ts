/** The enabled destinations are part of the review of a public/download MCP replacement. Unknown fails closed. */
import {
  RegistryMcpUseSchema,
  type RegistryMcpUse,
  type RegistryInstallTarget,
  type RegistryReviewItem,
} from '../boundary.ts';
import type { ItemRuntime } from '../item-runtime.ts';
import { RegistryInstallRefusalError } from './ports.ts';
export async function reviewMcpUse(
  fleet: Pick<ItemRuntime, 'mcpUse'>,
  item: RegistryReviewItem,
  target: RegistryInstallTarget,
  replacing: boolean,
  publicDoor: boolean,
): Promise<RegistryMcpUse | undefined> {
  if (!publicDoor || item.kind !== 'mcp' || target.scope !== 'machine') return undefined;
  if (!replacing) return { everywhere: false, profiles: [] };
  if (fleet.mcpUse === undefined)
    throw new RegistryInstallRefusalError(
      'registry_not_installable',
      'This machine cannot tell who has this server on. Update Ferretry before replacing it.',
    );
  return RegistryMcpUseSchema.parse(await fleet.mcpUse(item.name));
}
export async function checkMcpUse(
  fleet: Pick<ItemRuntime, 'mcpUse'>,
  name: string,
  expected: RegistryMcpUse | undefined,
  replacing: boolean,
): Promise<void> {
  if (expected === undefined || !replacing) return;
  if (fleet.mcpUse === undefined)
    throw new RegistryInstallRefusalError(
      'registry_not_installable',
      'This machine cannot tell who has this server on. Update Ferretry before replacing it.',
    );
  const actual = RegistryMcpUseSchema.parse(await fleet.mcpUse(name));
  if (
    actual.everywhere !== expected.everywhere ||
    [...actual.profiles].sort().join('\n') !== [...expected.profiles].sort().join('\n')
  )
    throw new RegistryInstallRefusalError(
      'registry_install_conflict',
      'Who has this server on changed since the review. Read it again before confirming.',
    );
}
const mcpUseWords = (use: RegistryMcpUse): string =>
  use.everywhere || use.profiles.length
    ? `This server is on for ${use.everywhere ? 'every ferret' : use.profiles.join(', ')}. New ferrets use this version.`
    : 'Installed, switched off. Turn it on for a runtime in Settings › MCP.';
export const runtimeInstallNotes = (
  target: Extract<RegistryInstallTarget, { scope: 'runtime' | 'machine' }>,
  use: RegistryMcpUse | undefined,
  replacing: boolean,
): string[] => [
  target.scope === 'runtime'
    ? `It is a layer of profile ${target.profile}, so ${target.runtime} gets it the next time it starts.`
    : use === undefined
      ? replacing
        ? 'Updated. Your runtime choices for this server are unchanged.'
        : mcpUseWords({ everywhere: false, profiles: [] })
      : mcpUseWords(use),
];

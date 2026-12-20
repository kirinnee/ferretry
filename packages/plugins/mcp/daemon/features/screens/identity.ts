import type { McpItem } from '../../../contract/index.ts';
import type { McpScreenBinding } from '../../../contract/screens.ts';
import { definitionDigest } from '../../lib/catalog/digest.ts';

/** A logical catalog entry, independent of its definition, wrappers and short-lived credentials. */
export const screenServerId = (origin: string, name: string): string => definitionDigest({ origin, name });
export const machineScreenBinding = (name: string, item: McpItem): McpScreenBinding => ({
  serverId: screenServerId('machine', name),
  definition: definitionDigest(item),
});
export const repoScreenBinding = (repositoryKey: string, name: string, definition: string): McpScreenBinding => ({
  serverId: screenServerId(`repo:${repositoryKey}`, name),
  definition,
});

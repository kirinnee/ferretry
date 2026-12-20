/** Where a stored server came from, as one line. A server added here says nothing. */
import type { McpItem } from '../../../contract/index.ts';

export function originLine(installedFrom: McpItem['installedFrom']): string | undefined {
  return installedFrom?.registryName.slice(0, 512);
}

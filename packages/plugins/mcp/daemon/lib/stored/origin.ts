/** Where a stored server came from, as one line. A server added here says nothing. */
import type { McpItem } from '../../../contract/index.ts';

export function originLine(installedFrom: McpItem['installedFrom']): string | undefined {
  if (installedFrom?.source === 'public') return `From ${new URL(installedFrom.url).hostname}, not signed by a person`;
  return installedFrom?.registryName.slice(0, 512);
}

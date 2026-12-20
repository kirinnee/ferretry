/** Where a stored server came from, as one line. A server added here says nothing. */
import type { McpItem } from '../../../contract/index.ts';

export function originLine(installedFrom: McpItem['installedFrom']): string | undefined {
  if (installedFrom?.source === 'public') return `From ${new URL(installedFrom.url).hostname}, not signed by a person`;
  if (installedFrom?.source === 'link')
    return `From a link, signed by ${installedFrom.publisherName.slice(0, 512)} (${installedFrom.publisher.replace(/^fy_daemon_/u, '').slice(0, 10)})`;
  return installedFrom?.registryName.slice(0, 512);
}

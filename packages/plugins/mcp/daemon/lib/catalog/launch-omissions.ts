import type { McpScreenBinding } from '../../../contract/screens.ts';
import type { ResolvedMcpServer } from '../inventory/service.ts';

/** Match final alias names back to the exact original definition, never by a suffix or a repository's display name. */
export async function withLaunchOmissions(
  rows: readonly ResolvedMcpServer[],
  names: ReadonlySet<string>,
  binding: (name: string) => Promise<McpScreenBinding | undefined>,
): Promise<readonly ResolvedMcpServer[]> {
  const omitted = await Promise.all([...names].map(binding));
  return rows.map(row => {
    if (
      row.catalog === undefined ||
      row.screenIdentity === undefined ||
      !omitted.some(
        identity =>
          identity !== undefined &&
          identity.serverId === row.screenIdentity?.serverId &&
          identity.definition === row.screenIdentity.definition,
      )
    )
      return row;
    return {
      ...row,
      catalog: { ...row.catalog, enabled: false, hidden: 'left out of this launch: settings now own its wrapper name' },
    };
  });
}

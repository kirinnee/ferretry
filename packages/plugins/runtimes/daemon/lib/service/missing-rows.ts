/**
 * What a publish that nobody's edit asked for may do (`FleetCatalogService.publishMissing`): a tool came, so a login saved before it
 * has a runtime now, or runs another tool than its row says. It publishes for that alone, and never takes a runtime's models away:
 * a row whose catalog the new plan does not know would send Claude Code to that company asking for a model of Claude's.
 *
 * Pure.
 */
import type { FleetManifest, FleetManifestAccount } from '../manifest.ts';

type Rows = Pick<FleetManifest, 'runtimes' | 'accounts'>;

const byName = ({ runtimes, accounts }: Rows): ReadonlyMap<string, FleetManifestAccount> => {
  const ofId = new Map(accounts.map(account => [account.id as string, account]));
  return new Map(
    runtimes.flatMap(row => {
      const account = ofId.get(row.id as string);
      return account === undefined ? [] : [[row.name as string, account] as const];
    }),
  );
};

/** `complete`: every planned runtime has its row, for the tool it runs. `loses-models`: publishing would leave a runtime with none. */
export function missingRows(published: Rows | undefined, planned: Rows): 'complete' | 'loses-models' | 'missing' {
  const rows = byName(published ?? { runtimes: [], accounts: [] });
  const next = [...byName(planned)];
  if (next.every(([name, account]) => rows.get(name)?.kind === account.kind)) return 'complete';
  return next.some(
    ([name, account]) => rows.get(name)?.modelCatalog !== undefined && account.modelCatalog === undefined,
  )
    ? 'loses-models'
    : 'missing';
}

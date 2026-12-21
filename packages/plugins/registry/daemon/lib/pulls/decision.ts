/**
 * The two decisions an install and a withdrawal report must AGREE on, so they live here and nowhere else:
 *
 * - the revision FLOOR of a registry: the newest signed list this machine has taken, whether an install came from it or a
 *   withdrawal report did. A list older than the floor changes nothing and installs nothing. The floor is kept in two
 *   records that both outlive an uninstall (`installs.json` revisions, `pulls.json` revisions); this reads both.
 * - whether an item is CURRENTLY withdrawn for a given list: only a strictly newer verified list that carries the item
 *   again lifts a withdrawal this machine already knows.
 */
import type { RegistryProvenance } from '../boundary.ts';
import type { RegistryInstallState } from '../registry-installs/store.ts';
import type { RegistryPullsState } from './state.ts';

/** The newest signed list taken for this registry, by either record. `undefined` when none was. */
export function revisionFloor(
  installs: Pick<RegistryInstallState, 'revisions'>,
  pulls: Pick<RegistryPullsState, 'revisions'>,
  registryId: string,
): number | undefined {
  const seen = [installs.revisions[registryId], pulls.revisions[registryId]].filter(
    (revision): revision is number => revision !== undefined,
  );
  return seen.length === 0 ? undefined : Math.max(...seen);
}

/** The install record with every registry's revision raised to the floor, for the ordinary "not an older list" check. */
export function withFloor(installs: RegistryInstallState, pulls: RegistryPullsState): RegistryInstallState {
  const revisions = { ...installs.revisions };
  for (const [registryId, revision] of Object.entries(pulls.revisions))
    revisions[registryId] = Math.max(revisions[registryId] ?? 0, revision);
  return { ...installs, revisions };
}

/** Whether this machine already knows `provenance`'s item as withdrawn, as of a list at `revision`. */
export function knownWithdrawal(pulls: RegistryPullsState, provenance: RegistryProvenance, revision: number): boolean {
  if (provenance.source !== 'registry') return false;
  const taken = pulls.revisions[provenance.registryId];
  if (taken !== undefined && revision > taken) return false;
  return pulls.withdrawn.some(
    line =>
      line.publisher === provenance.publisher &&
      line.registryId === provenance.registryId &&
      line.itemId === provenance.itemId,
  );
}

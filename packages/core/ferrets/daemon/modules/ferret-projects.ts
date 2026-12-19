import type { FerretProjects } from '@ferretry/core-vault/contract';
import type { FerretId } from '../../contract/index.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';

/**
 * Ferrets' half of `secrets.ferret-projects` (key `ferrets`): the project a ferret was STARTED in, read from its record.
 *
 * The record's `projectId` is stamped once, when the ferret is born, from who started it (a helper carries its lead's,
 * through the Board's rule), and no later launch, move or folder change rewrites it. So the Vault resolves project
 * secrets from this one fact and never from a folder a ferret chose. A ferret the registry does not hold answers
 * nothing (an archived one's record has left memory): the Vault then reaches the machine's secrets only.
 */
export function ferretProjects(registry: FerretRegistry): FerretProjects {
  return { projectOf: async ferret => registry.get(ferret as FerretId)?.projectId };
}

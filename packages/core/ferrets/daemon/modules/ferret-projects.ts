import type { FerretProjects } from '@ferretry/core-vault/contract';
import type { FerretId, FerretRecord } from '../../contract/index.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';

/**
 * Ferrets' half of `secrets.ferret-projects` (key `ferrets`): the project a ferret was STARTED in, read from its record.
 *
 * The record's `projectId` is stamped once, when the ferret is born, and no later launch, move or folder change rewrites
 * it. A LEAD answers its own stamp. A HELPER answers its ROOT lead's: the helper's stamp is worked out from the folder
 * the request named, which a lead can point into another project's checkout, so it is never taken on its own. The chain
 * is walked to the root; the helper's own stamp must equal the root's, and a chain that cannot be read (a lead that has
 * left memory, archived or missing, or a loop) answers nothing. Nothing answered is the machine's secrets only, never
 * another project's.
 */
export function ferretProjects(registry: FerretRegistry): FerretProjects {
  return { projectOf: async ferret => projectOf(registry, ferret as FerretId) };
}

/** Longer than any real lineage; a chain this deep is a loop. */
const MAX_DEPTH = 64;

function rootOf(registry: FerretRegistry, start: FerretRecord): FerretRecord | undefined {
  let at = start;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (at.parent === undefined) return at;
    const next = registry.get(at.parent);
    if (next === undefined) return undefined;
    at = next;
  }
  return undefined;
}

function projectOf(registry: FerretRegistry, ferret: FerretId): string | undefined {
  const record = registry.get(ferret);
  if (record === undefined) return undefined;
  const root = rootOf(registry, record);
  if (root === undefined) return undefined;
  return record.projectId === root.projectId ? root.projectId : undefined;
}

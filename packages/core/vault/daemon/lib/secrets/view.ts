/**
 * What a management surface is told: what exists, whether the store can be trusted, and which
 * configured references would fail if something used them right now.
 *
 * DAMAGED IS ITS OWN ANSWER. A store that will not open reports `damaged` with a diagnosis, never an
 * empty list — a person shown "no secrets" over a vault that is merely unreadable will recreate all
 * of them on top of a file that is still there. The list is also what the screen renders, so this is
 * where the honest sentence about what the store can and cannot promise has to be true.
 */

import {
  keyOfRow,
  SECRET_SCHEMA_VERSION,
  type SecretList,
  type SecretReferenceView,
  type SecretScope,
  type SecretSummary,
} from '../../../contract/index.ts';
import { NO_LIMITS, type SecretLimitsSource } from './limits.ts';
import type { SecretCaller } from './resolve.ts';
import { SecretStoreError, type SecretReferenceSource } from './types.ts';
import type { SecretDirectory } from './vault.ts';

/** A store with no configured references reports none, which is a fact rather than an absence. */
export const NO_REFERENCES: SecretReferenceSource = { references: async () => [] };

/**
 * Several places that name secrets, as one source.
 *
 * A daemon has more than one now — the operator's `secretEnvironment` recipes, and the fleet accounts
 * whose profiles authenticate them — and the listing must show all of them. Sources are read in order
 * and their answers concatenated, NOT deduplicated: one secret named by a recipe and by two accounts
 * is three facts, and collapsing them would hide that deleting it breaks all three.
 *
 * A source that raises takes the read down with it, which is the point. A reference list that quietly
 * dropped the half it could not read would show a person a complete-looking screen with their account
 * missing from it, and they would go and delete a secret nothing appears to want.
 */
export function combinedReferences(...sources: readonly SecretReferenceSource[]): SecretReferenceSource {
  return {
    references: async () => {
      const collected: { readonly name: string; readonly origin: string }[] = [];
      for (const source of sources) collected.push(...(await source.references()));
      return collected;
    },
  };
}

/**
 * Each row says which wider values it hides, so the screen can say "Project value hides the machine value". A ferret
 * row hides its project's value only when the ferret's project (asked of Ferrets) holds one of that name.
 */
async function withHides(
  rows: readonly SecretSummary[],
  projectOf: (ferret: string) => Promise<string | undefined>,
): Promise<readonly SecretSummary[]> {
  const has = (scope: SecretScope | undefined, id: string | undefined, name: string): boolean =>
    rows.some(row => row.name === name && row.scope === scope && row.scopeId === id);
  return await Promise.all(
    rows.map(async row => {
      if (row.scope === undefined) return row;
      const project =
        row.scope === 'ferret' && row.scopeId !== undefined
          ? await projectOf(row.scopeId).catch(() => undefined)
          : undefined;
      const hides: SecretScope[] = [
        ...(has(undefined, undefined, row.name) ? (['machine'] as const) : []),
        ...(row.scope === 'ferret' && project !== undefined && has('project', project, row.name)
          ? (['project'] as const)
          : []),
      ];
      return hides.length === 0 ? row : { ...row, hides };
    }),
  );
}

/** Whether `viewer` (absent: the owner, who sees all) reaches this row: the same reach the resolver gives that caller. */
function reaches(viewer: SecretCaller | undefined, row: SecretSummary): boolean {
  if (viewer === undefined || row.scope === undefined) return true;
  return row.scope === 'project' ? row.scopeId === viewer.project : row.scopeId === viewer.ferret;
}

/** Why the store cannot answer, in terms an operator can act on. */
function diagnose(error: SecretStoreError): string {
  switch (error.failure) {
    case 'key_missing':
      return 'this daemon holds sealed secrets and the key that opens them is gone; restore the key file or delete the vault and set the secrets again';
    case 'undecipherable':
      return 'the vault key does not open the stored secrets; it was replaced, or the vault was written by another daemon';
    case 'full':
      return 'the vault is full';
    default:
      return 'the vault document could not be read as this daemon writes it';
  }
}

/**
 * Assembles the whole management view.
 *
 * The references are read even when the store is damaged: knowing WHICH secrets the configuration
 * expects is exactly what a person needs while deciding whether to restore a key or start over, and
 * a damaged store simply resolves none of them.
 */
export async function secretListView(
  directory: SecretDirectory,
  references: SecretReferenceSource,
  projectOf: (ferret: string) => Promise<string | undefined> = async () => undefined,
  limits: SecretLimitsSource = NO_LIMITS,
  viewer?: SecretCaller,
): Promise<SecretList> {
  const configured = await references.references();
  try {
    // A FERRET is shown only what it can reach (the machine's, its own project's, its own ferret's: the resolver's reach);
    // the owner and devices (no viewer) see every scope. The "hides" notes are worked out over everything, then trimmed.
    const secrets = (await withHides(await directory.listAll(), projectOf)).filter(row => reaches(viewer, row));
    // A configured reference resolves against the machine's secrets: configuration has no ferret or project.
    const held = new Set(secrets.filter(secret => secret.scope === undefined).map(secret => secret.name));
    return {
      v: SECRET_SCHEMA_VERSION,
      health: 'ready',
      secrets,
      limits: limits.view(secrets.map(keyOfRow)),
      references: configured.map(
        (reference): SecretReferenceView => ({ ...reference, resolved: held.has(reference.name) }),
      ),
    };
  } catch (error) {
    if (!(error instanceof SecretStoreError)) throw error;
    return {
      v: SECRET_SCHEMA_VERSION,
      health: 'damaged',
      diagnosis: diagnose(error),
      secrets: [],
      references: configured.map((reference): SecretReferenceView => ({ ...reference, resolved: false })),
    };
  }
}

import type { ImportEdge } from '../gen/lib/imports.ts';

/** The two named synthetic-IdP journeys drive the real browser and Vault; no additional exemption. */
export function identityJourneyExemption(edge: ImportEdge): boolean {
  const journey = /tests\/integration\/daemon\/identity-(edges|recovery)-chrome\.test\.ts$/u; // Real Browsers and Vault delivery/masking.
  const reaches =
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-accounts' &&
    ['@ferretry/plugin-browsers', '@ferretry/core-vault'].includes(edge.toPkg?.name ?? '');
  return reaches && journey.test(edge.from) && (edge.toArea === 'daemon' || edge.toArea === 'tests');
}

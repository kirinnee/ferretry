import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * The files that drive the real browser and Vault: the synthetic-IdP journeys, the world two of them share, the page-limits proof, and the
 * world where one press goes the whole way through the three real halves over a made-up page (no Chrome).
 */
const JOURNEYS: readonly string[] = [
  'tests/integration/daemon/identity-edges-chrome.test.ts',
  'tests/integration/daemon/password-limits-chrome.test.ts',
  'tests/support/daemon/identity-recovery-world.ts',
  'tests/support/daemon/whole-way-world.ts',
];

/** Real Browsers and Vault delivery and masking, from the named files only; no additional exemption. */
export function identityJourneyExemption(edge: ImportEdge): boolean {
  const reaches =
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-accounts' &&
    ['@ferretry/plugin-browsers', '@ferretry/core-vault'].includes(edge.toPkg?.name ?? '');
  return (
    reaches &&
    JOURNEYS.some(file => edge.from === `${edge.fromPkg.dir}/${file}`) &&
    (edge.toArea === 'daemon' || edge.toArea === 'tests')
  );
}

import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: secure copy's page-host proof (W2-4a2). That a paste goes only to the host the copy
 * was read on is decided by the Vault's real input service from the origin the real Chrome page reports, so a stand-in
 * for either half would prove the limit against its own idea of the other. Only that named Browsers test may import
 * exactly the Vault's own input-service test world and its grant fixtures.
 */
const TEST = 'tests/integration/worker/secure-copy-origin-chrome.test.ts';
const ALLOWED: readonly string[] = ['tests/unit/daemon/inputs/grant-fixtures.ts', 'tests/unit/daemon/inputs/world.ts'];

export function secureCopyOriginExemption(edge: ImportEdge): boolean {
  const { toPkg } = edge;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-browsers' ||
    edge.from !== resolve(edge.fromPkg.dir, TEST) ||
    toPkg?.name !== '@ferretry/core-vault'
  )
    return false;
  const target = resolve(dirname(edge.from), edge.specifier);
  return ALLOWED.some(file => target === resolve(toPkg.dir, file));
}

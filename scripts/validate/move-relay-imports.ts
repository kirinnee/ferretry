/** Move's real relay acceptance crosses these exact private fixtures, without granting any product half an edge. */
import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

const fixtures: Readonly<Record<string, readonly string[]>> = {
  'tests/support/relay-machine.ts': [
    'app/carriers/router.ts',
    'app/adapters/browser-relay-dial.ts',
    'tests/support/browser-network.ts',
    'tests/support/kernel-session.ts',
    'tests/support/rendezvous-bridge.ts',
  ],
  'tests/integration/relay/resume.test.ts': ['tests/support/rendezvous-bridge.ts'],
};

export function isMoveRelayFixtureImport(edge: ImportEdge): boolean {
  const target = edge.toPkg;
  if (
    edge.fromArea !== 'tests' ||
    edge.fromPkg.name !== '@ferretry/plugin-relocate' ||
    target?.name !== '@ferretry/plugin-connections'
  )
    return false;
  return (
    fixtures[edge.from.slice(edge.fromPkg.dir.length + 1)]?.some(
      file => resolve(dirname(edge.from), edge.specifier) === resolve(target.dir, file),
    ) === true
  );
}

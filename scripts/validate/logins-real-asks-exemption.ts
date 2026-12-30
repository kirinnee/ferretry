import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: Logins' one integration file raises its two items (the line about automatic moves and the Request about
 * sign-ins that end soon) through the REAL Asks store, because only the real store writes who raised an item (`raisedBy`) and the raise key the
 * page decides its ways by, and a contract fake would write whatever the test told it to. It may reach the daemon half of Asks and nothing else.
 */
export function loginsRealAsksExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/plugin-logins' &&
    edge.from.endsWith('packages/plugins/logins/tests/integration/notice-ways-facts.test.ts') &&
    edge.toPkg?.name === '@ferretry/core-asks' &&
    edge.toArea === 'daemon'
  );
}

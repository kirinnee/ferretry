import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: Kiro's one launch SIT adds its login through Logins' own CLI verb, as a person does, before
 * the real Ferrets start, so a runtime made from that login is proven to start. Only that SIT may import the CLI gateway and
 * the `login add` verb.
 */
export function kiroLoginExemption(edge: ImportEdge): boolean {
  return (
    edge.fromArea === 'tests' &&
    edge.from.endsWith('/kernel/tests/sit/kiro-launch.sit.test.ts') &&
    /\/logins\/cli\/lib\/(gateway|commands)\.ts$/u.test(edge.specifier)
  );
}

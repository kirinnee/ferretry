import type { ImportEdge } from '../gen/lib/imports.ts';
import { builtinFirstRunExemption } from './builtin-first-run-exemption.ts';

/**
 * Exemption of `context-imports`: Kiro's one launch SIT adds its login through Logins' own CLI verb, as a person does, before
 * the real Ferrets start, so a runtime made from that login is proven to start. Only that SIT may import the CLI gateway and
 * the `login add` verb.
 *
 * It is also where the launch SITs' exemptions meet `context-imports` (that file may not grow): Onboarding's built-in-only first-run SIT
 * adds its one fixture import through `builtinFirstRunExemption`, named in its own file.
 */
export function kiroLoginExemption(edge: ImportEdge): boolean {
  return (
    builtinFirstRunExemption(edge) ||
    (edge.fromArea === 'tests' &&
      edge.from.endsWith('/kernel/tests/sit/kiro-launch.sit.test.ts') &&
      /\/logins\/cli\/lib\/(gateway|commands)\.ts$/u.test(edge.specifier))
  );
}
